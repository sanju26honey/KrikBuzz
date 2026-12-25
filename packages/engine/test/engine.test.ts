import { Ball, MatchState } from '@krikbuzz/contracts';
import { describe, expect, it } from 'vitest';
import { defaultMatches, type EngineBall, MatchEngine } from '../src/index.js';

const [demo] = defaultMatches({ epochMs: 0 });
if (!demo) throw new Error('no demo match');
const engine = () => new MatchEngine(demo);

/** Balls grouped by `editionId/innings`, complete innings only. */
function innings(balls: EngineBall[]): EngineBall[][] {
  const groups = new Map<string, EngineBall[]>();
  for (const b of balls) {
    const key = `${b.editionId}/${b.innings}`;
    const group = groups.get(key) ?? [];
    group.push(b);
    groups.set(key, group);
  }
  return [...groups.values()].filter((g) => g.at(-1)?.inningsEnd);
}

describe('determinism', () => {
  it('two instances give byte-identical balls', () => {
    expect(JSON.stringify(engine().balls(0, 3000))).toBe(JSON.stringify(engine().balls(0, 3000)));
  });

  it('a 3 h idle jump lands on the balls continuous generation would have given', () => {
    const jump = (3 * 3600 * 1000) / demo.intervalMs;
    const continuous = engine();
    for (let seq = 0; seq < jump; seq++) continuous.balls(seq, seq);
    expect(engine().balls(jump, jump + 5)).toEqual(continuous.balls(jump, jump + 5));
    expect(engine().stateAt(jump)).toEqual(continuous.stateAt(jump));
  });

  it('asking out of order changes nothing', () => {
    const all = engine().balls(0, 2000);
    const e = engine();
    for (const from of [1500, 10, 700, 699, 1999, 0]) {
      expect(e.balls(from, from + 1)).toEqual(all.slice(from, from + 2));
    }
    expect(e.stateAt(900)).toEqual(engine().stateAt(900));
    expect(e.balls(901, 910)).toEqual(all.slice(901, 911));
  });

  it('seq follows the clock', () => {
    const e = engine();
    expect(e.seqAt(-1)).toBe(-1);
    expect(e.seqAt(0)).toBe(0);
    expect(e.seqAt(2499)).toBe(0);
    expect(e.seqAt(2500)).toBe(1);
  });
});

describe('rules', () => {
  const balls = engine().balls(0, 40_000);

  it('every ball and state matches the contract', () => {
    for (const b of balls) Ball.parse({ ...b, hubTs: 0 });
    const e = engine();
    for (let seq = -1; seq < 700; seq += 7) MatchState.parse(e.stateAt(seq));
  });

  it('seq is contiguous and editions follow one another', () => {
    balls.forEach((b, i) => {
      expect(b.seq).toBe(i);
      const previous = balls[i - 1];
      expect(b.editionStart === true).toBe(previous === undefined || previous.editionId !== b.editionId);
    });
  });

  it('innings end on 20 overs, ten wickets or the target', () => {
    for (const group of innings(balls)) {
      const last = group.at(-1)!;
      const { runs, wickets, legalBalls, target } = last.score;
      expect(legalBalls === 120 || wickets === 10 || (target !== undefined && runs >= target)).toBe(true);
      for (const b of group.slice(0, -1)) {
        expect(b.score.wickets).toBeLessThan(10);
        if (b.score.target !== undefined) expect(b.score.runs).toBeLessThan(b.score.target);
      }
      expect(group.reduce((sum, b) => sum + b.runs + b.extras, 0)).toBe(runs);
    }
  });

  it('bowlers bowl at most 4 overs, never two in a row', () => {
    for (const group of innings(balls)) {
      const overs = new Map<number, string>();
      for (const b of group) {
        expect(overs.get(b.over) ?? b.bowler).toBe(b.bowler);
        overs.set(b.over, b.bowler);
      }
      const names = [...overs.values()];
      names.forEach((name, i) => {
        expect(name).not.toBe(names[i - 1]);
        expect(names.filter((n) => n === name).length).toBeLessThanOrEqual(4);
      });
    }
  });

  it('a no-ball gives a free hit, which only a run out can end', () => {
    balls.forEach((b, i) => {
      const next = balls[i + 1];
      if (b.extraType === 'noball' && !b.inningsEnd) expect(next?.freeHit).toBe(true);
      if ((b.freeHit || b.extraType === 'noball') && b.wicket) expect(b.wicket.kind).toBe('runout');
    });
  });
});

describe('calibration over 1,000 matches', () => {
  it('first innings average 155–175 runs, 5.5–7.5 wickets, ~18 boundaries; ~1 extra delivery in 25', () => {
    const e = engine();
    const totals = { runs: 0, wickets: 0, boundaries: 0, matches: 0, extras: 0, deliveries: 0 };
    let from = 0;
    let buffer: EngineBall[] = [];
    while (totals.matches < 1000) {
      buffer = buffer.concat(e.balls(from, from + 9999));
      from += 10_000;
      for (const group of innings(buffer)) {
        const last = group.at(-1)!;
        if (last.innings !== 1 || totals.matches >= 1000) continue;
        totals.matches += 1;
        totals.runs += last.score.runs;
        totals.wickets += last.score.wickets;
        totals.boundaries += group.filter((b) => b.runs === 4 || b.runs === 6).length;
        totals.extras += group.filter((b) => b.extraType).length;
        totals.deliveries += group.length;
      }
      // Keep only the innings still in progress.
      const lastEnd = buffer.findLastIndex((b) => b.inningsEnd);
      buffer = buffer.slice(lastEnd + 1);
    }
    const mean = (v: number) => v / totals.matches;
    expect(mean(totals.runs)).toBeGreaterThan(155);
    expect(mean(totals.runs)).toBeLessThan(175);
    expect(mean(totals.wickets)).toBeGreaterThan(5.5);
    expect(mean(totals.wickets)).toBeLessThan(7.5);
    expect(mean(totals.boundaries)).toBeGreaterThan(15);
    expect(mean(totals.boundaries)).toBeLessThan(22);
    expect(totals.deliveries / totals.extras).toBeGreaterThan(20);
    expect(totals.deliveries / totals.extras).toBeLessThan(30);
  }, 60_000);
});
