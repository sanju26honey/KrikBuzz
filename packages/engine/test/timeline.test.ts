import type { TimelineEntry } from '@krikbuzz/contracts';
import { describe, expect, it } from 'vitest';
import { defaultMatches, MatchEngine } from '../src/index.js';

const config = defaultMatches({ epochMs: 0, intervalMs: 1000 })[0]!;
const engine = (timeline: TimelineEntry[] = []) => {
  const e = new MatchEngine(config);
  e.setTimeline(timeline);
  return e;
};

describe('clock overrides', () => {
  it('holds at a pause and carries on from the resume time', () => {
    const paused = engine([{ kind: 'pause', fromSeq: 10 }]);
    expect(paused.seqAt(60_000)).toBe(9);
    expect(paused.timeOf(10)).toBe(Infinity);
    expect(paused.stateAt(9).status).toBe('paused');
    expect(paused.stateAt(8).status).toBe('live');

    paused.setTimeline([
      { kind: 'pause', fromSeq: 10 },
      { kind: 'resume', fromSeq: 10, atMs: 100_000 },
    ]);
    expect(paused.seqAt(99_999)).toBe(9);
    expect(paused.seqAt(100_000)).toBe(10);
    expect(paused.seqAt(102_500)).toBe(12);
  });

  it('changes speed from a ball on without moving earlier ones', () => {
    const fast = engine([{ kind: 'speed', fromSeq: 10, intervalMs: 250 }]);
    expect(fast.timeOf(9)).toBe(9000);
    expect(fast.timeOf(10)).toBe(10_000);
    expect(fast.seqAt(9999)).toBe(9);
    expect(fast.seqAt(11_000)).toBe(14);
  });
});

describe('ball overrides', () => {
  it.each([
    ['six', { runs: 6, extras: 0 }],
    ['wicket', { runs: 0, extras: 0, wicket: expect.anything() as unknown }],
    ['innings_end', { inningsEnd: true }],
  ] as const)('injects a %s into exactly one delivery', (inject, expected) => {
    const changed = engine([{ kind: 'inject', fromSeq: 20, inject }]);
    expect(changed.balls(20, 20)[0]).toMatchObject(expected);
    expect(changed.balls(0, 19)).toEqual(engine().balls(0, 19));
  });

  it('reset starts a new edition without restarting seq', () => {
    const balls = engine([{ kind: 'reset', fromSeq: 20 }]).balls(19, 21);
    expect(balls[1]).toMatchObject({ seq: 20, editionStart: true, editionId: 'demo:1:2', innings: 1 });
    expect(balls[1]!.score.legalBalls).toBeLessThanOrEqual(1);
    expect(balls[2]!.editionId).toBe('demo:1:2');
  });

  it('applied late gives the same balls as applied from the start', () => {
    const timeline: TimelineEntry[] = [
      { kind: 'reset', fromSeq: 400 },
      { kind: 'inject', fromSeq: 700, inject: 'six' },
    ];
    const late = engine();
    late.balls(0, 1500);
    expect(late.setTimeline(timeline)).toBe(400);
    expect(late.balls(0, 1500)).toEqual(engine(timeline).balls(0, 1500));
    expect(late.setTimeline([])).toBe(400);
    expect(late.balls(0, 1500)).toEqual(engine().balls(0, 1500));
  });
});
