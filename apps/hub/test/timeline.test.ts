import { defaultMatches, MatchEngine } from '@krikbuzz/engine';
import { describe, expect, it } from 'vitest';
import { Hub } from '../src/index.js';

const matches = defaultMatches({ epochMs: 0, intervalMs: 1000 });

describe('admin overrides on a hub', () => {
  it('publishes the overridden ball, not the one it had planned', () => {
    let now = 100_000;
    const published: string[] = [];
    const hub = new Hub({ matches, now: () => now, publish: (_topic, m) => published.push(m) });
    hub.open(
      { send: () => {}, bufferedBytes: () => 0, subscribe: () => {}, close: () => {} },
      { matchId: 'demo' },
    );

    const timeline = [{ kind: 'inject' as const, fromSeq: 102, inject: 'six' as const }];
    hub.setTimeline('demo', timeline);
    now = 102_000;
    hub.tick();

    const reference = new MatchEngine(matches[0]!);
    reference.setTimeline(timeline);
    expect(published.map((m) => JSON.parse(m) as { seq: number; runs: number })).toMatchObject(
      reference.balls(101, 102).map(({ seq, runs }) => ({ seq, runs })),
    );
  });

  it('steps back when a stored pause arrives after start-up', () => {
    const published: string[] = [];
    let now = 100_000;
    const hub = new Hub({ matches, now: () => now, publish: (_topic, m) => published.push(m) });
    hub.setTimeline('demo', [
      { kind: 'pause', fromSeq: 50 },
      { kind: 'resume', fromSeq: 50, atMs: 90_000 },
    ]);
    hub.open(
      { send: () => {}, bufferedBytes: () => 0, subscribe: () => {}, close: () => {} },
      { matchId: 'demo' },
    );
    now = 101_000;
    hub.tick();
    expect(published.map((m) => (JSON.parse(m) as { seq: number }).seq)).toEqual([61]);
  });

  it('keeps ticking while a match is paused', () => {
    const hub = new Hub({ matches: [matches[1]!], now: () => 100_000, publish: () => {} });
    hub.setTimeline('jai-che', [{ kind: 'pause', fromSeq: 101 }]);
    expect(hub.msToNextTick()).toBe(1000);
  });
});
