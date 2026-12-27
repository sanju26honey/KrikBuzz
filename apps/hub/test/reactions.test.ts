import { type ReactionCounts, ServerMessage } from '@krikbuzz/contracts';
import { defaultMatches } from '@krikbuzz/engine';
import { describe, expect, it } from 'vitest';
import { type Client, Hub, REACTION_GAP_MS } from '../src/hub.js';

const INTERVAL = 2500;

function setup() {
  let now = 100 * INTERVAL;
  const sent: ServerMessage[] = [];
  const hub = new Hub({
    matches: defaultMatches({ epochMs: 0, intervalMs: INTERVAL }),
    now: () => now,
    publish: (_topic, message) => sent.push(ServerMessage.parse(JSON.parse(message))),
  });
  const fan = (matchId: string): Client => {
    const client: Client = { send() {}, bufferedBytes: () => 0, subscribe() {}, close() {} };
    hub.open(client, { matchId });
    return client;
  };
  return {
    hub,
    fan,
    react: (client: Client, seq: number) => {
      hub.message(client, JSON.stringify({ type: 'react', seq, emoji: '🔥' }));
    },
    wait: () => {
      now += REACTION_GAP_MS;
    },
    totals: () => {
      sent.length = 0;
      hub.flushReactions();
      return sent.flatMap((m) => (m.type === 'reactions' ? [[m.seq, m.counts['🔥']]] : []));
    },
  };
}

const one: ReactionCounts = { '🔥': 1, '😱': 0, '👏': 0 };

describe('reactions', () => {
  it('counts one tap a second from each fan and tells only what changed', () => {
    const t = setup();
    const a = t.fan('demo');
    const b = t.fan('demo');
    t.react(a, 100);
    t.react(a, 100);
    t.react(b, 100);
    expect(t.totals()).toEqual([[100, 2]]);
    expect(t.totals()).toEqual([]);
    t.wait();
    t.react(a, 100);
    expect(t.totals()).toEqual([[100, 3]]);
  });

  it('refuses a ball not bowled yet, an old one, and the lobby', () => {
    const t = setup();
    t.react(t.fan('demo'), 101);
    t.react(t.fan('demo'), 50);
    t.react(t.fan('lobby'), 100);
    expect(t.totals()).toEqual([]);
  });

  it("adds another hub's counts once however often they arrive, and shares only its own", () => {
    const t = setup();
    t.react(t.fan('demo'), 100);
    t.hub.mergeReactions('demo', 'b', [{ seq: 100, counts: one }]);
    t.hub.mergeReactions('demo', 'b', [{ seq: 100, counts: one }]);
    expect(t.totals()).toEqual([[100, 2]]);
    expect(t.hub.reactionChanges()).toEqual([{ matchId: 'demo', balls: [{ seq: 100, counts: one }] }]);
    expect(t.hub.reactionChanges()).toEqual([]);
  });
});
