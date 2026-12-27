import {
  LIMITS,
  type HubStatus,
  type ReactionCounts,
  LOBBY_ID,
  parseClientMessage,
  WS_CLOSE,
  type ServerMessage,
  type TimelineEntry,
  type WsQuery,
} from '@krikbuzz/contracts';
import { Histogram } from '@krikbuzz/core';
import type { MatchConfig } from '@krikbuzz/engine';
import { MatchFeed } from './feed.js';
import { REACTION_BALLS, Reactions } from './reactions.js';

/** What the hub needs from a WebSocket, so the delivery rules do not depend on the socket library. */
export interface Client {
  send(message: string): void;
  bufferedBytes(): number;
  subscribe(topic: string): void;
  close(code: number, reason: string): void;
}

export interface HubOptions {
  matches: MatchConfig[];
  /** Sends to every client subscribed to `topic`. */
  publish: (topic: string, message: string) => void;
  now?: () => number;
  ringSize?: number;
}

interface Session {
  client: Client;
  matchId: string;
  /** Set while catching up: the next `seq` to send directly. Unset once subscribed to the live topic. */
  cursor?: number;
  /** The last ping answered and ball acked, so one fan cannot flood the latency figures. */
  ponged?: number;
  acked?: number;
  /** The newest ball when the fan joined: anything up to it was replayed, so its paint time is not live. */
  joinedAt?: number;
  /** When this socket's last reaction counted. */
  reactedAt?: number;
}

export const SLOW_CONSUMER_BYTES = 1024 * 1024;
/** Catch-up pauses above this much unsent data and resumes on drain. */
export const BACKLOG_PAUSE_BYTES = 256 * 1024;
const BACKLOG_BATCH = 100;
const MAX_WAIT_MS = 1000;
/** One reaction per socket in this long (decision 72). */
export const REACTION_GAP_MS = 1000;

export const matchTopic = (matchId: string): string => `m:${matchId}`;

export class Hub {
  private readonly feeds = new Map<string, MatchFeed>();
  private readonly sessions = new Map<Client, Session>();
  private readonly reactions = new Reactions();
  private readonly now: () => number;
  private readonly startedAt: number;
  private pingedAt: number | undefined;
  private ballsPublished = 0;
  private slowConsumersClosed = 0;
  readonly latency = { tick: new Histogram(), network: new Histogram(), paint: new Histogram() };

  constructor(private readonly options: HubOptions) {
    this.now = options.now ?? Date.now;
    this.startedAt = this.now();
    const ringSize = options.ringSize ?? LIMITS.wsBacklogMax;
    for (const config of options.matches) {
      this.feeds.set(config.id, new MatchFeed(config, this.now(), ringSize));
    }
  }

  /** Matches with at least one fan on their own socket; the lobby does not count. */
  watchedMatches(): Set<string> {
    const watched = new Set<string>();
    for (const { matchId } of this.sessions.values()) if (matchId !== LOBBY_ID) watched.add(matchId);
    return watched;
  }

  get connections(): number {
    return this.sessions.size;
  }

  /** `query` is null when the upgrade's query string did not parse. */
  open(client: Client, query: WsQuery | null): void {
    // A tick walks every socket, so a reconnect storm only pays for one when a ball is actually due.
    const now = this.now();
    if ([...this.feeds.values()].some((feed) => feed.engine.seqAt(now) > feed.head)) this.tick();
    if (query?.matchId === LOBBY_ID) {
      this.sessions.set(client, { client, matchId: LOBBY_ID });
      client.send(this.lobby());
      client.subscribe(LOBBY_ID);
      return;
    }
    const feed = query ? this.feeds.get(query.matchId) : undefined;
    if (!query || !feed) {
      client.close(WS_CLOSE.badRequest, 'unknown match or bad query');
      return;
    }

    const { head } = feed;
    send(client, {
      type: 'snapshot',
      epochId: feed.engine.config.epochId,
      state: feed.engine.stateAt(head),
    });

    let cursor: number;
    if (query.since === undefined) {
      cursor = Math.max(0, head - LIMITS.snapshotRecentBalls + 1);
    } else {
      // A `since` well ahead of us belongs to an earlier seeding; waiting for it would mean silence.
      cursor = query.since > head + 2 ? head + 1 : query.since + 1;
      const oldest = head - LIMITS.wsBacklogMax + 1;
      if (cursor < oldest) {
        send(client, { type: 'backlog_truncated', fromSeq: cursor, toSeq: oldest - 1 });
        cursor = oldest;
      }
    }
    const session: Session = { client, matchId: query.matchId, cursor, joinedAt: head };
    this.sessions.set(client, session);
    this.pump(session, feed);
  }

  /** The client's send buffer has room again. */
  drain(client: Client): void {
    const session = this.sessions.get(client);
    const feed = session && this.feeds.get(session.matchId);
    if (session && feed) this.pump(session, feed);
  }

  /** A frame from a fan: a latency report or a reaction. */
  message(client: Client, raw: string): void {
    const session = this.sessions.get(client);
    const message = session && parseClientMessage(raw);
    if (!message) return;
    if (message.type === 'pong') {
      if (message.ts !== this.pingedAt || session.ponged === message.ts) return;
      session.ponged = message.ts;
      this.latency.network.record((this.now() - message.ts) / 2);
    } else if (message.type === 'ack') {
      const head = this.feeds.get(session.matchId)?.head;
      if (head === undefined || message.seq > head || message.seq % LIMITS.ackEvery !== 0) return;
      // Only a ball just bowled: otherwise one socket could report thousands of old ones at once.
      const oldest = Math.max(session.joinedAt ?? head, head - 2 * LIMITS.ackEvery);
      if (message.seq <= oldest || message.seq <= (session.acked ?? -1)) return;
      session.acked = message.seq;
      this.latency.paint.record(message.paintMs);
    } else {
      const head = this.feeds.get(session.matchId)?.head;
      if (head === undefined || message.seq > head || message.seq <= head - REACTION_BALLS) return;
      const now = this.now();
      if (session.reactedAt !== undefined && now - session.reactedAt < REACTION_GAP_MS) return;
      session.reactedAt = now;
      this.reactions.add(session.matchId, message.seq, message.emoji);
    }
  }

  /** Tells each match's fans the totals that changed. */
  flushReactions(): void {
    for (const [matchId, feed] of this.feeds) {
      this.reactions.prune(matchId, feed.head);
      for (const { seq, counts } of this.reactions.totals(matchId)) {
        const message: ServerMessage = { type: 'reactions', seq, counts };
        this.options.publish(matchTopic(matchId), JSON.stringify(message));
      }
    }
  }

  /** This hub's new taps, to pass to the other hubs. */
  reactionChanges(): ReturnType<Reactions['changes']> {
    return this.reactions.changes();
  }

  /** Another hub's counts. */
  mergeReactions(
    matchId: string,
    hubId: string,
    balls: readonly { seq: number; counts: ReactionCounts }[],
  ): void {
    if (this.feeds.has(matchId)) this.reactions.merge(matchId, hubId, balls);
  }

  /** The figures behind `/status` and `/metrics`; the server adds what only it knows. */
  status(): Omit<HubStatus, 'hubId' | 'refusedByIpCap' | 'events'> {
    const viewers = new Map<string, number>();
    for (const { matchId } of this.sessions.values()) viewers.set(matchId, (viewers.get(matchId) ?? 0) + 1);
    return {
      uptimeSeconds: Math.floor((this.now() - this.startedAt) / 1000),
      connections: this.sessions.size,
      matches: [...this.feeds].map(([id, feed]) => ({ id, seq: feed.head, viewers: viewers.get(id) ?? 0 })),
      ballsPublished: this.ballsPublished,
      slowConsumersClosed: this.slowConsumersClosed,
      latency: {
        tick: this.latency.tick.summary(),
        network: this.latency.network.summary(),
        paint: this.latency.paint.summary(),
      },
    };
  }

  close(client: Client): void {
    this.sessions.delete(client);
  }

  /** Applies the admin overrides of a match; unknown matches are ignored. */
  setTimeline(matchId: string, entries: readonly TimelineEntry[]): void {
    this.feeds.get(matchId)?.setTimeline(entries, this.now());
  }

  /** Passes a message from the API on to the match's live fans. */
  forward(matchId: string, message: string): void {
    if (this.feeds.has(matchId)) this.options.publish(matchTopic(matchId), message);
  }

  /** Releases whatever is due. Safe to call at any time. */
  tick(): void {
    const now = this.now();
    const watched = new Set<string>();
    for (const session of this.sessions.values()) watched.add(session.matchId);
    const lobbyWatched = watched.has(LOBBY_ID);
    let moved = false;

    for (const [matchId, feed] of this.feeds) {
      if (!watched.has(matchId)) {
        if (feed.skip(now)) moved = true;
        continue;
      }
      const fresh = feed.advance(now);
      if (fresh.length === 0) continue;
      moved = true;
      for (const [i, json] of fresh.entries()) {
        this.options.publish(matchTopic(matchId), json);
        const due = feed.engine.timeOf(feed.head - fresh.length + 1 + i);
        this.latency.tick.record(this.now() - due);
        this.ballsPublished += 1;
      }
      // Catching-up clients are not subscribed yet, so this cannot send them a ball twice.
      for (const session of this.sessions.values()) {
        if (session.matchId !== matchId) continue;
        if (session.cursor !== undefined) this.pump(session, feed);
        else if (session.client.bufferedBytes() > SLOW_CONSUMER_BYTES) {
          this.sessions.delete(session.client);
          this.slowConsumersClosed += 1;
          session.client.close(WS_CLOSE.slowConsumer, 'slow consumer');
        }
      }
    }

    if (moved && lobbyWatched) this.options.publish(LOBBY_ID, this.lobby());
  }

  /** Milliseconds until the next delivery of any match is due. */
  msToNextTick(): number {
    const now = this.now();
    const waits = [...this.feeds.values()].map((f) => f.engine.timeOf(f.head + 1) - now);
    // Capped so a paused match, or a timeline that just sped up, is noticed.
    return Math.max(1, Math.min(MAX_WAIT_MS, ...waits));
  }

  ping(): void {
    this.pingedAt = this.now();
    const message: ServerMessage = { type: 'ping', ts: this.pingedAt };
    for (const { client } of this.sessions.values()) send(client, message);
  }

  private pump(session: Session, feed: MatchFeed): void {
    let { cursor } = session;
    if (cursor === undefined) return;
    while (cursor <= feed.head) {
      if (session.client.bufferedBytes() > BACKLOG_PAUSE_BYTES) {
        session.cursor = cursor;
        return;
      }
      const batch = feed.range(cursor, Math.min(feed.head, cursor + BACKLOG_BATCH - 1));
      for (const json of batch) session.client.send(json);
      cursor += batch.length;
    }
    if (cursor === feed.head + 1) {
      delete session.cursor;
      session.client.subscribe(matchTopic(session.matchId));
    } else {
      // The client is a ball ahead of our clock; stay unsubscribed until we pass it.
      session.cursor = cursor;
    }
  }

  private lobby(): string {
    const matches = [...this.feeds.values()].map((feed) => {
      const { matchId, score, innings, status } = feed.engine.stateAt(feed.head);
      const overs = `${Math.floor(score.legalBalls / 6)}.${score.legalBalls % 6}`;
      return { id: matchId, score, innings, overs, status };
    });
    return JSON.stringify({ type: 'lobby', matches } satisfies ServerMessage);
  }
}

function send(client: Client, message: ServerMessage): void {
  client.send(JSON.stringify(message));
}
