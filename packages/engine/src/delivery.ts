import type { Ball, InjectKind, Wicket } from '@krikbuzz/contracts';
import { commentaryLine } from './commentary.js';
import type { MatchConfig } from './matches.js';
import { outcome, type Outcome } from './outcome.js';
import { draw } from './rng.js';
import {
  battingTeam,
  bowlingTeam,
  type EditionState,
  MAX_BOWLER_BALLS,
  MAX_LEGAL_BALLS,
  newEdition,
  score,
  startSecondInnings,
  targetOf,
} from './state.js';

/** A ball as the engine makes it; the hub stamps `hubTs` when it publishes. */
export type EngineBall = Omit<Ball, 'hubTs'>;

/** Admin changes to one delivery. */
export interface Override {
  /** This delivery starts a new edition. */
  reset?: boolean;
  inject?: InjectKind;
}

function injected(o: Outcome, inject: InjectKind | undefined, freeHit: boolean): Outcome {
  if (inject === 'six') return { runs: 6, extras: 0 };
  if (inject === 'wicket') return { runs: 0, extras: 0, wicket: freeHit ? 'runout' : 'bowled' };
  return o;
}

export const editionId = (config: MatchConfig, n: number): string => `${config.id}:${config.epochId}:${n}`;

/**
 * Most balls left first (which can never dead-end with six bowlers of four overs), never the previous
 * bowler; ties broken by the draw.
 */
function chooseBowler(seed: number, seq: number, s: EditionState): number {
  let best = -1;
  let bestKey = -1;
  for (let i = 5; i < 11; i++) {
    const left = MAX_BOWLER_BALLS - (s.bowlers[i]?.legalBalls ?? 0);
    if (i === s.previousBowler || left <= 0) continue;
    const key = left + draw(seed, seq, 10 + i) * 7;
    if (key > bestKey) {
      best = i;
      bestKey = key;
    }
  }
  return best;
}

function recentLabel(o: Outcome): string {
  if (o.wicket) return 'W';
  if (o.extraType === 'wide') return o.extras > 1 ? `${o.extras}wd` : 'wd';
  if (o.extraType === 'noball') return o.runs > 0 ? `${o.runs}nb` : 'nb';
  return String(o.runs);
}

/** Bowls delivery `seq`: returns the ball and moves `state` on. Returns a new state when a new edition starts. */
export function deliver(
  config: MatchConfig,
  state: EditionState,
  seq: number,
  override: Override = {},
): { ball: EngineBall; state: EditionState } {
  let s = state;
  if (override.reset && s.startSeq !== seq) s = newEdition(config, s.n + 1, seq);
  else if (s.inningsOver) {
    if (s.innings === 1) startSecondInnings(s);
    else s = newEdition(config, s.n + 1, seq);
  }
  if (s.bowler === -1) s.bowler = chooseBowler(config.seed, seq, s);

  const o = injected(outcome(config.seed, seq, s), override.inject, s.freeHit);
  const batting = battingTeam(s);
  const bowling = bowlingTeam(s);
  const batterName = batting.players[s.striker]?.name ?? '';
  const bowlerName = bowling.players[s.bowler]?.name ?? '';
  const batter = s.batters[s.striker];
  const bowler = s.bowlers[s.bowler];
  if (!batter || !bowler) throw new Error(`corrupt state at seq ${seq}`);

  const legal = o.extraType === undefined;
  const wasFreeHit = s.freeHit;
  const over = Math.floor(s.legalBalls / 6) + 1;

  s.runs += o.runs + o.extras;
  bowler.runs += o.runs + o.extras;
  if (o.extraType !== 'wide') {
    batter.balls += 1;
    batter.runs += o.runs;
    if (o.runs === 4) batter.fours += 1;
    if (o.runs === 6) batter.sixes += 1;
  }
  if (legal) {
    s.legalBalls += 1;
    bowler.legalBalls += 1;
  }
  const ballInOver = s.legalBalls - (over - 1) * 6;
  s.freeHit = o.extraType === 'noball' || (wasFreeHit && o.extraType === 'wide');

  // Strike follows the runs actually run: off the bat, or those taken on a wide.
  const ran = o.extraType === 'wide' ? o.extras - 1 : o.runs;
  if (ran % 2 === 1) swapStrike(s);

  let wicket: Wicket | undefined;
  if (o.wicket) {
    s.wickets += 1;
    if (o.wicket !== 'runout') bowler.wickets += 1;
    const nonStrikerOut = o.wicket === 'runout' && draw(config.seed, seq, 3) < 0.4;
    const outIndex = nonStrikerOut ? s.nonStriker : s.striker;
    const playerOut = batting.players[outIndex]?.name ?? '';
    let fielder: string | undefined;
    if (o.wicket === 'caught' || o.wicket === 'runout') {
      const pick = Math.floor(draw(config.seed, seq, 4) * 10);
      fielder = bowling.players[pick >= s.bowler ? pick + 1 : pick]?.name;
    }
    wicket = { kind: o.wicket, playerOut, ...(fielder === undefined ? {} : { fielder }) };
    if (s.nextIn < 11) {
      if (nonStrikerOut) s.nonStriker = s.nextIn;
      else s.striker = s.nextIn;
      s.nextIn += 1;
    }
  }

  const target = targetOf(s);
  s.inningsOver =
    override.inject === 'innings_end' ||
    s.wickets >= 10 ||
    s.legalBalls >= MAX_LEGAL_BALLS ||
    (target !== undefined && s.runs >= target);

  if (legal && s.legalBalls % 6 === 0) {
    swapStrike(s);
    s.previousBowler = s.bowler;
    s.bowler = -1;
  }
  s.recent.push(recentLabel(o));
  if (s.recent.length > 6) s.recent.shift();

  const ball: EngineBall = {
    type: 'ball',
    matchId: config.id,
    seq,
    editionId: editionId(config, s.n),
    innings: s.innings,
    over,
    ball: ballInOver,
    runs: o.runs,
    extras: o.extras,
    ...(o.extraType === undefined ? {} : { extraType: o.extraType }),
    ...(wasFreeHit ? { freeHit: true } : {}),
    ...(wicket === undefined ? {} : { wicket }),
    batter: batterName,
    bowler: bowlerName,
    score: score(s),
    commentary: commentaryLine({
      outcome: o,
      batter: batterName,
      bowler: bowlerName,
      ...(wicket === undefined ? {} : { playerOut: wicket.playerOut }),
      ...(wicket?.fielder === undefined ? {} : { fielder: wicket.fielder }),
      freeHit: wasFreeHit,
      roll: draw(config.seed, seq, 5),
    }),
    ...(seq === s.startSeq ? { editionStart: true } : {}),
    ...(s.inningsOver ? { inningsEnd: true } : {}),
  };
  return { ball, state: s };
}

function swapStrike(s: EditionState): void {
  [s.striker, s.nonStriker] = [s.nonStriker, s.striker];
}
