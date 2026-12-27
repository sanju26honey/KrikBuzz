import 'fake-indexeddb/auto';
import type { Ball } from '@krikbuzz/contracts';
import { defaultMatches, MatchEngine } from '@krikbuzz/engine';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyChat } from '../src/lib/chat';
import { loadMatch, MAX_BALLS, saveMatch, wipeMatch } from '../src/lib/db';
import { createLiveMatch, mergeBalls } from '../src/lib/live-match';
import { openSocket, type SocketOptions } from '../src/lib/socket';
import { viewOf } from '../src/lib/view';

const engine = new MatchEngine(defaultMatches({ epochMs: 0 })[0]!);
const balls: Ball[] = engine.balls(0, 4000).map((b) => ({ ...b, hubTs: 0 }));
const range = (from: number, to: number) => balls.slice(from, to + 1);

function harness() {
  let socket!: SocketOptions;
  const fetchBalls = vi.fn((_id: string, since: number) => Promise.resolve(range(since + 1, 500)));
  const match = createLiveMatch('demo', {
    fetchBalls,
    fetchMatches: () => Promise.resolve([]),
    openSocket: (options) => {
      socket = options;
      return () => undefined;
    },
    now: () => 1_000_000,
  });
  match.start();
  return { match, fetchBalls, socket: () => socket };
}

beforeEach(() => wipeMatch('demo'));

describe('mergeBalls', () => {
  it('drops duplicates and keeps seq order', () => {
    const merged = mergeBalls(range(5, 8), [...range(7, 10), ...range(3, 4)]);
    expect(merged.map((b) => b.seq)).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
  });
});

describe('live match', () => {
  it('shows the snapshot, then fills history and gaps from REST', async () => {
    const t = harness();
    await vi.waitFor(() => {
      expect(t.socket()).toBeDefined();
    });
    expect(t.socket().since()).toBeUndefined();

    t.socket().onMessage({ type: 'snapshot', epochId: 1, state: engine.stateAt(450) });
    expect(viewOf(t.match.store.getState())!.score).toEqual(balls[450]!.score);
    await vi.waitFor(() => {
      expect(t.match.store.getState().balls.at(-1)?.seq).toBe(500);
    });
    expect(t.fetchBalls).toHaveBeenLastCalledWith('demo', 50);
    expect(t.socket().since()).toBe(500);

    t.socket().onMessage(balls[503]!);
    await vi.waitFor(() => {
      expect(t.fetchBalls).toHaveBeenLastCalledWith('demo', 500);
    });
    t.match.stop();
  });

  it('keeps the crowd split and counts announced results', async () => {
    const t = harness();
    await vi.waitFor(() => {
      expect(t.socket()).toBeDefined();
    });
    const over = { editionId: 'demo:1:1', innings: 1 as const, over: 2 };
    const crowdSplit = { '0-5': 1, '6-10': 0, '11+': 0 };
    t.socket().onMessage({ type: 'prediction_window', ...over, open: false, locksAtSeq: 6, crowdSplit });
    t.socket().onMessage({ type: 'prediction_result', ...over, runs: 3, bucket: '0-5', void: false });
    // The board follows the results, and is what triggers the one refetch.
    t.socket().onMessage({ type: 'leaderboard', editionId: over.editionId, entries: [] });
    expect(t.match.store.getState()).toMatchObject({ crowd: { 'demo:1:1/1/2': crowdSplit }, results: 1 });
    t.match.stop();
  });

  it('keeps rewritten commentary and summaries, whichever arrives first', async () => {
    const t = harness();
    await vi.waitFor(() => {
      expect(t.socket()).toBeDefined();
    });
    t.socket().onMessage({ type: 'commentary', seq: 3, text: 'Early line.' });
    t.socket().onMessage(balls[3]!);
    t.socket().onMessage(balls[4]!);
    t.socket().onMessage({ type: 'commentary', seq: 4, text: 'Late line.' });
    // A refetch of the same ball must not bring the template back.
    t.socket().onMessage(balls[4]!);
    expect(t.match.store.getState().balls.map((b) => b.commentary)).toEqual(['Early line.', 'Late line.']);
    const summary = { editionId: 'demo:1:1', innings: 1 as const, summary: 's', highlights: ['a', 'b', 'c'] };
    t.socket().onMessage({ type: 'innings_summary', ...summary });
    expect(t.match.store.getState().summaries).toEqual({ 'demo:1:1/1': summary });
    t.match.stop();
  });

  it('can be stopped and started again, as React does in development', async () => {
    const openSocket = vi.fn(() => () => undefined);
    const match = createLiveMatch('demo', {
      fetchBalls: () => Promise.resolve([]),
      fetchMatches: () => Promise.resolve([]),
      openSocket,
      now: () => 0,
    });
    match.start();
    match.stop();
    match.start();
    await vi.waitFor(() => {
      expect(openSocket).toHaveBeenCalledTimes(1);
    });
    match.stop();
  });

  it('forgets its copy when the match is re-seeded', async () => {
    const t = harness();
    await vi.waitFor(() => {
      expect(t.socket()).toBeDefined();
    });
    t.socket().onMessage({ type: 'snapshot', epochId: 1, state: engine.stateAt(500) });
    await vi.waitFor(() => {
      expect(t.match.store.getState().balls.length).toBeGreaterThan(0);
    });
    t.fetchBalls.mockRejectedValue(new Error('down'));
    t.socket().onMessage({ type: 'snapshot', epochId: 2, state: engine.stateAt(10) });
    expect(t.match.store.getState().balls).toEqual([]);
    t.match.stop();
  });
});

describe('figures with balls missing', () => {
  const teams = { a: engine.config.teamA, b: engine.config.teamB };
  const state = (held: Ball[]) => ({
    matchId: 'demo',
    connection: 'live' as const,
    balls: held,
    snapshot: null,
    teams,
    battingFirst: {},
    updatedAt: 0,
    historyFailed: false,
    crowd: {},
    results: 0,
    chat: emptyChat,
    reactions: {},
    summaries: {},
    slowSeconds: 0,
    connects: 0,
  });

  it('are withheld for a gap in the innings or a missing start', () => {
    const start = balls.findIndex((b, i) => i > 0 && b.editionStart);
    const whole = range(start, start + 40);
    expect(viewOf(state(whole))!.scorecard[0]!.complete).toBe(true);
    for (const held of [[...whole.slice(0, 10), ...whole.slice(20)], whole.slice(5)]) {
      const view = viewOf(state(held))!;
      expect(view.scorecard[0]!.complete).toBe(false);
      expect(view.batters.every((b) => b.line === undefined)).toBe(true);
      expect(view.bowler).toBeUndefined();
    }
  });
});

describe('on-device copy', () => {
  it('keeps the two newest editions and no more than the cap', async () => {
    const record = { matchId: 'demo', epochId: 1, savedAt: 1, openedAt: 1, battingFirst: {} };
    await saveMatch(record, balls);
    const stored = (await loadMatch('demo')).balls;
    expect(new Set(stored.map((b) => b.editionId)).size).toBe(2);
    expect(stored.length).toBeLessThanOrEqual(MAX_BALLS);
    expect(stored.at(-1)?.seq).toBe(4000);
    // fake-indexeddb is far slower than a browser's.
  }, 30_000);
});

describe('socket', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('reconnects with the latest since, answers pings and gives up on a bad request', () => {
    vi.useFakeTimers();
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal('addEventListener', vi.fn());
    vi.stubGlobal('removeEventListener', vi.fn());
    const sockets: { url: string; send: ReturnType<typeof vi.fn>; [key: string]: unknown }[] = [];
    const held: { since?: number } = {};
    const statuses: string[] = [];
    const stop = openSocket({
      matchId: 'demo',
      url: 'ws://hub',
      since: () => held.since,
      onMessage: () => undefined,
      onStatus: (s) => statuses.push(s),
      create: (url) => {
        const socket = { url, send: vi.fn(), close: vi.fn(), readyState: 1 };
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
    });
    const fire = (name: 'onmessage' | 'onclose', event: object) => {
      (sockets.at(-1)![name] as (e: object) => void)(event);
    };

    expect(sockets[0]!.url).toBe('ws://hub/ws?matchId=demo');
    fire('onmessage', { data: '{"type":"ping","ts":7}' });
    expect(sockets[0]!.send).toHaveBeenCalledWith('{"type":"pong","ts":7}');

    held.since = 12;
    fire('onclose', { code: 1006 });
    vi.advanceTimersByTime(10_000);
    expect(sockets[1]!.url).toBe('ws://hub/ws?matchId=demo&since=12');

    fire('onclose', { code: 4000 });
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(2);
    expect(statuses.at(-1)).toBe('rejected');
    stop();
  });
});
