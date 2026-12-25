import type { Ball } from '@krikbuzz/contracts';
import { defaultMatches, MatchEngine } from '@krikbuzz/engine';
import { describe, expect, it } from 'vitest';
import { lockSeconds, openOvers, overKey } from '../src/lib/predict';

const engine = new MatchEngine(defaultMatches({ epochMs: 0 })[0]!);
const balls: Ball[] = engine.balls(0, 600).map((b) => ({ ...b, hubTs: 0 }));
const find = (test: (b: Ball) => boolean) => balls.find(test)!;

describe('open overs', () => {
  it('starts at the over after the one in progress, and runs into the next innings', () => {
    const open = openOvers(find((b) => b.over === 3 && b.ball === 2));
    expect(open[0]).toEqual({ innings: 1, over: 4 });
    expect(open).toContainEqual({ innings: 2, over: 1 });
    expect(open).toHaveLength(17 + 20);
  });

  it('closes an innings once it has ended, and everything once the match has', () => {
    expect(openOvers(find((b) => b.inningsEnd === true))[0]).toEqual({ innings: 2, over: 1 });
    expect(openOvers(find((b) => b.inningsEnd === true && b.innings === 2))).toEqual([]);
    expect(openOvers(undefined)[0]).toEqual({ innings: 1, over: 1 });
  });

  it('counts down to the first delivery of the next over', () => {
    expect(
      lockSeconds(
        find((b) => b.over === 3 && b.ball === 2),
        2500,
      ),
    ).toBe(13);
    expect(
      lockSeconds(
        find((b) => b.over === 3 && b.ball === 6),
        2500,
      ),
    ).toBe(3);
    expect(
      lockSeconds(
        find((b) => b.inningsEnd === true),
        2500,
      ),
    ).toBe(3);
  });

  it('names an over', () => {
    expect(overKey({ editionId: 'demo:1:1', innings: 2, over: 7 })).toBe('demo:1:1/2/7');
  });
});
