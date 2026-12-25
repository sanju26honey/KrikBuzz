import type { ExtraType, WicketKind } from '@krikbuzz/contracts';
import { draw } from './rng.js';
import { battingTeam, bowlingTeam, type EditionState, MAX_LEGAL_BALLS, targetOf } from './state.js';

export interface Outcome {
  /** Off the bat. */
  runs: number;
  extras: number;
  extraType?: ExtraType;
  wicket?: WicketKind;
}

/** About one delivery in 25 is a wide or a no-ball (decision 50). */
const WIDE_RATE = 0.03;
const NOBALL_RATE = 0.01;

/** Base weights per legal ball, calibrated to ~165 in the first innings. */
const BASE = { dot: 0.335, one: 0.385, two: 0.07, three: 0.005, four: 0.108, six: 0.046, wicket: 0.062 };

export function outcome(seed: number, seq: number, s: EditionState): Outcome {
  const extraRoll = draw(seed, seq, 0);
  const roll = draw(seed, seq, 1);
  const detail = draw(seed, seq, 2);

  if (extraRoll < WIDE_RATE) {
    // Mostly a plain wide; sometimes the batters run on it or it reaches the rope.
    return { runs: 0, extras: detail < 0.9 ? 1 : detail < 0.96 ? 2 : 5, extraType: 'wide' };
  }
  const noBall = extraRoll < WIDE_RATE + NOBALL_RATE;

  const batter = battingTeam(s).players[s.striker];
  const bowler = bowlingTeam(s).players[s.bowler];
  const edge = (batter?.batting ?? 0.5) - (bowler?.bowling ?? 0.5);

  let attack = 1 + edge * 0.6;
  let risk = 1 - edge * 0.8;

  const over = Math.floor(s.legalBalls / 6) + 1;
  if (over <= 6) attack *= 1.05;
  else if (over <= 15) {
    attack *= 0.9;
    risk *= 0.9;
  } else {
    attack *= 1.2;
    risk *= 1.3;
  }

  const target = targetOf(s);
  if (target !== undefined) {
    const required = ((target - s.runs) * 6) / (MAX_LEGAL_BALLS - s.legalBalls);
    if (required > 9) {
      attack *= 1.12;
      risk *= s.wickets >= 7 ? 1.3 : 1.15;
    } else if (required < 6) {
      attack *= 0.88;
      risk *= 0.85;
    }
  }
  if ((s.batters[s.striker]?.balls ?? 0) >= 15) {
    attack *= 1.08;
    risk *= 0.85;
  }

  const weights = [
    BASE.dot,
    BASE.one,
    BASE.two,
    BASE.three,
    BASE.four * attack,
    BASE.six * attack * attack,
    BASE.wicket * risk,
  ];
  let pick = roll * weights.reduce((sum, w) => sum + w, 0);
  let index = 0;
  for (; index < weights.length - 1; index++) {
    pick -= weights[index] ?? 0;
    if (pick < 0) break;
  }

  const extra: Pick<Outcome, 'extras' | 'extraType'> = noBall
    ? { extras: 1, extraType: 'noball' }
    : { extras: 0 };
  if (index < 6) return { runs: [0, 1, 2, 3, 4, 6][index] ?? 0, ...extra };

  const kind: WicketKind =
    detail < 0.2 ? 'bowled' : detail < 0.78 ? 'caught' : detail < 0.92 ? 'lbw' : 'runout';
  // A free hit or a no-ball can only dismiss by run out.
  if ((s.freeHit || noBall) && kind !== 'runout') return { runs: 0, ...extra };
  return { runs: 0, ...extra, wicket: kind };
}
