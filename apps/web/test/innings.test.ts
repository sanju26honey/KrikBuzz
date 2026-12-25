import type { Ball } from '@krikbuzz/contracts';
import { defaultMatches, MatchEngine } from '@krikbuzz/engine';
import { describe, expect, it } from 'vitest';
import { ballLabel, foldInnings } from '../src/lib/innings';

const config = defaultMatches({ epochMs: 0 })[0]!;
const engine = new MatchEngine(config);
const balls: Ball[] = engine.balls(0, 2000).map((b) => ({ ...b, hubTs: 0 }));

describe('foldInnings', () => {
  it('agrees with the engine after every delivery of several editions', () => {
    let start = 0;
    for (let seq = 0; seq <= 2000; seq++) {
      const ball = balls[seq]!;
      const prev = balls[seq - 1];
      if (!prev || prev.editionId !== ball.editionId || prev.innings !== ball.innings) start = seq;

      const got = foldInnings(balls.slice(start, seq + 1));
      const want = engine.stateAt(seq);

      // All out: nobody comes in, so there is no pair to compare.
      if (want.score.wickets < 10) {
        for (const [i, name] of [got.striker, got.nonStriker].entries()) {
          const expected = want.batters[i]!;
          if (name === null) continue;
          expect(name, `seq ${seq} end ${i}`).toBe(expected.name);
          const line = got.batters.find((b) => b.name === name)!;
          expect(line, `seq ${seq}`).toMatchObject({
            runs: expected.runs,
            balls: expected.balls,
            fours: expected.fours,
            sixes: expected.sixes,
          });
        }
      }
      expect(
        got.bowlers.find((b) => b.name === want.bowler!.name),
        `seq ${seq}`,
      ).toMatchObject(want.bowler!);
      expect(got.batters.reduce((n, b) => n + b.runs, got.extras)).toBe(want.score.runs);
      expect(got.batters.filter((b) => b.out).length).toBe(want.score.wickets);
      expect(got.batters.length + 0).toBeLessThanOrEqual(11);
      const recent = balls
        .slice(start, seq + 1)
        .slice(-want.recent.length)
        .map(ballLabel);
      expect(recent).toEqual(want.recent.slice(-recent.length));
    }
  });
});
