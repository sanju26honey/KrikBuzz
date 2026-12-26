/**
 * Web Push (decisions 30, 66-68). The API is the only sender. A match is followed while someone subscribes to
 * it, watched or not; each endpoint buzzes at most once every 3 minutes, and what happened in between is
 * folded into the next notification. Subscriptions lapse after an hour.
 */
import { createECDH } from 'node:crypto';
import type { PushPayload, PushSubscribeRequest } from '@krikbuzz/contracts';
import { ApiError } from '../errors.js';
import type { MatchService } from '../match-service.js';
import type { PushSubscriptionRecord, Store } from '../store.js';
import { compose, eventsOf, type MatchEvent } from './events.js';

export const SUBSCRIPTION_MS = 60 * 60 * 1000;
export const BUZZ_GAP_MS = 3 * 60 * 1000;
/** A lapsed subscription that could not be told within this time is just dropped. */
const LAPSED_KEPT_MS = 10 * 60 * 1000;
/** After a stall only the newest deliveries are looked at. */
const MAX_CATCH_UP = 100;
const MAX_SUBSCRIPTIONS = 2000;
/** Many fans can share one mobile address; matches the WebSocket cap per IP (decision 61). */
export const MAX_PER_ADDRESS = 50;

/**
 * The browsers' push services. Anything else is refused: the endpoint is a URL this server will post to,
 * so an open one would let a stranger aim it anywhere.
 */
const PUSH_HOSTS = [
  'fcm.googleapis.com',
  'push.services.mozilla.com',
  'push.apple.com',
  'notify.windows.com',
];

export function isPushEndpoint(endpoint: string): boolean {
  const url = URL.parse(endpoint);
  if (!url || url.protocol !== 'https:' || url.port !== '' || url.username !== '') return false;
  return PUSH_HOSTS.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
}

/** Whether a message can be encrypted for this key: a P-256 point, not just the right length. */
function isPublicKey(p256dh: string): boolean {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  try {
    ecdh.computeSecret(Buffer.from(p256dh, 'base64url'));
    return true;
  } catch {
    return false;
  }
}

export type Send = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: PushPayload,
) => Promise<void>;

interface Sub extends Omit<PushSubscriptionRecord, 'expiresAt' | 'lastSentAt' | 'createdAt'> {
  expiresAt: number;
  lastSentAt: number | undefined;
  /** Events up to this moment have been told, or happened before the fan asked. */
  seenAt: number;
  /** Who asked, for the per-address cap; not stored, so unknown after a restart. */
  address?: string | undefined;
}

export interface PushServiceOptions {
  matches: MatchService;
  store: Store;
  send: Send;
  publicKey: string;
  now?: () => number;
}

const keyOf = (endpoint: string, matchId: string): string => `${endpoint} ${matchId}`;

export class PushService {
  readonly publicKey: string;
  private readonly subs = new Map<string, Sub>();
  /** The last delivery looked at, per followed match. */
  private readonly head = new Map<string, number>();
  private readonly events = new Map<string, MatchEvent[]>();
  private readonly sending = new Set<Promise<void>>();
  private sent = 0;
  private failed = 0;
  private readonly now: () => number;

  constructor(private readonly options: PushServiceOptions) {
    this.publicKey = options.publicKey;
    this.now = options.now ?? Date.now;
  }

  async load(): Promise<void> {
    const known = new Set(this.options.matches.list().map((m) => m.id));
    for (const row of await this.options.store.listPushSubscriptions()) {
      if (!known.has(row.matchId)) continue;
      const lastSentAt = row.lastSentAt?.getTime();
      this.subs.set(keyOf(row.endpoint, row.matchId), {
        ...row,
        expiresAt: row.expiresAt.getTime(),
        lastSentAt,
        seenAt: lastSentAt ?? row.createdAt.getTime(),
      });
    }
  }

  /** For `/status`: how many alerts are on and how sending has gone since the start. */
  stats(): { subscriptions: number; sent: number; failed: number } {
    return { subscriptions: this.subs.size, sent: this.sent, failed: this.failed };
  }

  /** Turns alerts for a match on, or keeps them on for another hour. */
  async subscribe(
    { matchId, subscription }: PushSubscribeRequest,
    userId: string | null,
    address: string,
  ): Promise<{ expiresAt: number }> {
    const engine = this.options.matches.engine(matchId);
    const { endpoint, keys } = subscription;
    if (!isPushEndpoint(endpoint)) throw new ApiError('bad_request', 'not a browser push service');
    if (!isPublicKey(keys.p256dh)) throw new ApiError('bad_request', 'not a push subscription key');
    const key = keyOf(endpoint, matchId);
    const held = this.subs.get(key);
    if (!held && this.subs.size >= MAX_SUBSCRIPTIONS) {
      throw new ApiError('rate_limited', 'too many fans have alerts on, try again later');
    }
    if (!held && [...this.subs.values()].filter((s) => s.address === address).length >= MAX_PER_ADDRESS) {
      throw new ApiError('rate_limited', 'too many alerts from this network, try again later');
    }
    const now = this.now();
    const expiresAt = now + SUBSCRIPTION_MS;
    await this.options.store.savePushSubscription({
      endpoint,
      matchId,
      userId,
      keys,
      expiresAt: new Date(expiresAt),
    });
    // A match not yet followed is followed from the ball in play now, not from the next tick.
    if (!this.head.has(matchId)) this.head.set(matchId, engine.seqAt(now));
    this.subs.set(key, {
      endpoint,
      matchId,
      userId,
      keys,
      address,
      expiresAt,
      lastSentAt: held?.lastSentAt ?? this.lastSent(endpoint),
      // Renewing keeps what is still to be told.
      seenAt: held && held.expiresAt > now ? held.seenAt : now,
    });
    return { expiresAt };
  }

  async unsubscribe(matchId: string, endpoint: string): Promise<void> {
    await this.options.store.deletePushSubscription(endpoint, matchId);
    this.subs.delete(keyOf(endpoint, matchId));
  }

  /** Collects what has happened and sends whatever is due. */
  async tick(): Promise<void> {
    const now = this.now();
    this.collect(now);
    const byEndpoint = new Map<string, Sub[]>();
    for (const sub of this.subs.values()) {
      const held = byEndpoint.get(sub.endpoint);
      if (held) held.push(sub);
      else byEndpoint.set(sub.endpoint, [sub]);
    }
    await Promise.all([...byEndpoint.values()].map((subs) => this.serve(subs, now)));
  }

  /** Resolves once the notifications started so far have been handed over. */
  async idle(): Promise<void> {
    await Promise.all(this.sending);
  }

  private collect(now: number): void {
    const followed = new Set<string>();
    for (const sub of this.subs.values()) if (sub.expiresAt > now) followed.add(sub.matchId);
    for (const matchId of this.head.keys()) {
      if (!followed.has(matchId)) this.head.delete(matchId);
    }
    for (const matchId of followed) {
      const engine = this.options.matches.engine(matchId);
      const head = engine.seqAt(now);
      // Following starts at the current ball: nothing older is news.
      const last = this.head.get(matchId) ?? head;
      this.head.set(matchId, head);
      if (head <= last) continue;
      const fresh = engine
        .balls(Math.max(last + 1, head - MAX_CATCH_UP + 1), head)
        .flatMap((ball) => eventsOf(engine, ball));
      if (fresh.length === 0) continue;
      const kept = (this.events.get(matchId) ?? []).filter((e) => e.at > now - SUBSCRIPTION_MS);
      this.events.set(matchId, [...kept, ...fresh]);
    }
  }

  /** At most one notification to one endpoint. */
  private async serve(subs: Sub[], now: number): Promise<void> {
    const lastSent = Math.max(-Infinity, ...subs.map((s) => s.lastSentAt ?? -Infinity));
    const lapsed = subs.filter((s) => s.expiresAt <= now);
    if (now - lastSent < BUZZ_GAP_MS) {
      await this.drop(lapsed.filter((s) => now - s.expiresAt > LAPSED_KEPT_MS));
      return;
    }
    const [over] = lapsed;
    if (over) {
      // Told once, so the fan can tap to keep them on; then forgotten.
      if (now - over.expiresAt <= LAPSED_KEPT_MS) {
        this.buzz(subs, over, now, {
          matchId: over.matchId,
          title: 'Match alerts are about to stop',
          body: 'Tap to keep alerts on.',
          tag: `krikbuzz:${over.matchId}`,
          url: `/match/${over.matchId}?alerts=renew`,
          always: true,
        });
      }
      await this.drop(lapsed);
      return;
    }
    // One match at a time, the one told longest ago first, so a busy match cannot drown the others.
    for (const sub of subs.toSorted((a, b) => a.seenAt - b.seenAt)) {
      const events = (this.events.get(sub.matchId) ?? []).filter((e) => e.at > sub.seenAt);
      if (events.length === 0) continue;
      sub.seenAt = now;
      this.buzz(subs, sub, now, compose(sub.matchId, events, now));
      return;
    }
  }

  private buzz(subs: Sub[], to: Sub, now: number, payload: PushPayload): void {
    // Marked before sending, so the next tick does not send it again.
    for (const sub of subs) sub.lastSentAt = now;
    const work: Promise<void> = this.deliver(to, now, payload).finally(() => this.sending.delete(work));
    this.sending.add(work);
  }

  private async deliver({ endpoint, keys }: Sub, now: number, payload: PushPayload): Promise<void> {
    try {
      await this.options.send({ endpoint, keys }, payload);
      this.sent += 1;
      await this.options.store.markPushSent(endpoint, new Date(now));
    } catch (error) {
      const status = (error as { statusCode?: unknown }).statusCode;
      this.failed += 1;
      // The browser has thrown the subscription away.
      if (status === 404 || status === 410) {
        for (const [key, sub] of this.subs) if (sub.endpoint === endpoint) this.subs.delete(key);
        await this.options.store.deletePushSubscription(endpoint).catch((failure: unknown) => {
          console.error('push: could not prune a dead subscription', failure);
        });
        return;
      }
      // The endpoint identifies a fan's device, so it is not logged.
      console.error(
        `push: not delivered (${typeof status === 'number' ? status : 'no answer'})`,
        error instanceof Error ? error.message : error,
      );
    }
  }

  private lastSent(endpoint: string): number | undefined {
    for (const sub of this.subs.values()) if (sub.endpoint === endpoint) return sub.lastSentAt;
    return undefined;
  }

  private async drop(subs: Sub[]): Promise<void> {
    for (const { endpoint, matchId } of subs) {
      this.subs.delete(keyOf(endpoint, matchId));
      try {
        await this.options.store.deletePushSubscription(endpoint, matchId);
      } catch (error) {
        console.error('push: could not remove a lapsed subscription', error);
      }
    }
  }
}
