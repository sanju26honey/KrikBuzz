import {
  LIMITS,
  LOBBY_ID,
  WS_CLOSE,
  type ServerMessage,
  type TimelineEntry,
  type WsQuery,
} from '@krikbuzz/contracts';
import type { MatchConfig } from '@krikbuzz/engine';
import { MatchFeed } from './feed.js';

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
}

export const SLOW_CONSUMER_BYTES = 1024 * 1024;
/** Catch-up pauses above this much unsent data and resumes on drain. */
export const BACKLOG_PAUSE_BYTES = 256 * 1024;
const BACKLOG_BATCH = 100;
const MAX_WAIT_MS = 1000;

export const matchTopic = (matchId: string): string => `m:${matchId}`;

export class Hub {
  private readonly feeds = new Map<string, MatchFeed>();
  private readonly sessions = new Map<Client, Session>();
  private readonly now: () => number;

  constructor(private readonly options: HubOptions) {
    this.now = options.now ?? Date.now;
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
    this.tick();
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
    const session: Session = { client, matchId: query.matchId, cursor };
    this.sessions.set(client, session);
    this.pump(session, feed);
  }

  /** The client's send buffer has room again. */
  drain(client: Client): void {
    const session = this.sessions.get(client);
    const feed = session && this.feeds.get(session.matchId);
    if (session && feed) this.pump(session, feed);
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
      for (const json of fresh) this.options.publish(matchTopic(matchId), json);
      // Catching-up clients are not subscribed yet, so this cannot send them a ball twice.
      for (const session of this.sessions.values()) {
        if (session.matchId !== matchId) continue;
        if (session.cursor !== undefined) this.pump(session, feed);
        else if (session.client.bufferedBytes() > SLOW_CONSUMER_BYTES) {
          this.sessions.delete(session.client);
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
    const message: ServerMessage = { type: 'ping', ts: this.now() };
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
