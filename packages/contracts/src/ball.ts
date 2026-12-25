import { z } from 'zod';
import { EditionId, Innings, MatchId, OverNumber, Seq } from './common.js';

export const ExtraType = z.enum(['wide', 'noball']);
export type ExtraType = z.infer<typeof ExtraType>;

export const WicketKind = z.enum(['bowled', 'caught', 'lbw', 'runout']);
export type WicketKind = z.infer<typeof WicketKind>;

export const Wicket = z.object({
  kind: WicketKind,
  playerOut: z.string(),
  fielder: z.string().optional(),
});
export type Wicket = z.infer<typeof Wicket>;

/** Score of the batting side after this delivery. */
export const Score = z.object({
  runs: z.number().int().nonnegative(),
  wickets: z.number().int().min(0).max(10),
  legalBalls: z.number().int().min(0).max(120),
  /** Set in the second innings only. */
  target: z.number().int().positive().optional(),
});
export type Score = z.infer<typeof Score>;

/**
 * The contract message: one per delivery, `type: "ball"` with a strictly increasing integer `seq`.
 * `over` is 1-based; `ball` is the number of legal balls bowled in that over after this delivery (0–6),
 * so a wide first up is over 1, ball 0.
 */
export const Ball = z.object({
  type: z.literal('ball'),
  matchId: MatchId,
  seq: Seq,
  editionId: EditionId,
  innings: Innings,
  over: OverNumber,
  ball: z.number().int().min(0).max(6),
  /** Runs off the bat. */
  runs: z.number().int().min(0).max(6),
  /** Extra runs on this delivery (wide/no-ball penalty plus any runs taken on it). */
  extras: z.number().int().min(0).max(7),
  extraType: ExtraType.optional(),
  freeHit: z.boolean().optional(),
  wicket: Wicket.optional(),
  batter: z.string(),
  bowler: z.string(),
  score: Score,
  commentary: z.string(),
  /** First delivery of a new edition (a new loop of the match). */
  editionStart: z.boolean().optional(),
  /** Last delivery of an innings. */
  inningsEnd: z.boolean().optional(),
  /** Hub wall clock (ms) when the ball was published; used for latency sampling. */
  hubTs: z.number().int(),
});
export type Ball = z.infer<typeof Ball>;

export const BatterState = z.object({
  name: z.string(),
  runs: z.number().int().nonnegative(),
  balls: z.number().int().nonnegative(),
  fours: z.number().int().nonnegative(),
  sixes: z.number().int().nonnegative(),
  onStrike: z.boolean(),
});
export type BatterState = z.infer<typeof BatterState>;

export const BowlerState = z.object({
  name: z.string(),
  legalBalls: z.number().int().nonnegative(),
  runs: z.number().int().nonnegative(),
  wickets: z.number().int().nonnegative(),
});
export type BowlerState = z.infer<typeof BowlerState>;

export const TeamRef = z.object({
  id: z.string(),
  name: z.string(),
  short: z.string().max(4),
});
export type TeamRef = z.infer<typeof TeamRef>;

/** Live state of a match, as sent in `snapshot` and used for the sticky mini scoreboard. */
export const MatchState = z.object({
  matchId: MatchId,
  editionId: EditionId,
  /** Last delivery included in this state; -1 before the first ball. */
  seq: z.number().int().min(-1),
  innings: Innings,
  battingTeam: TeamRef,
  bowlingTeam: TeamRef,
  score: Score,
  /** First-innings total, once innings 2 has started. */
  firstInnings: Score.optional(),
  batters: z.array(BatterState).max(2),
  bowler: BowlerState.optional(),
  /** Display strings for the last 6 deliveries, oldest first, e.g. `["1","W","4","wd","0","6"]`. */
  recent: z.array(z.string()).max(6),
  freeHitNext: z.boolean(),
  status: z.enum(['live', 'paused', 'innings_break']),
});
export type MatchState = z.infer<typeof MatchState>;
