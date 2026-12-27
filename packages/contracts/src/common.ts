import { z } from 'zod';

/** Match ids are short slugs: `demo`, plus the other simulated matches. `lobby` is reserved for the lobby socket. */
export const MatchId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'lowercase letters, digits and dashes, max 40 chars');
export type MatchId = z.infer<typeof MatchId>;

export const LOBBY_ID = 'lobby';

/** Delivery number within a match. Counts every delivery (wides and no-balls included) and never resets. */
export const Seq = z.number().int().nonnegative();
export type Seq = z.infer<typeof Seq>;

/**
 * Opaque, globally unique id of one loop of a match (`{matchId}:{epochId}:{n}`, built by the engine).
 * Predictions, leaderboards and innings summaries are keyed by it.
 */
export const EditionId = z.string().min(1).max(80);
export type EditionId = z.infer<typeof EditionId>;

export const Innings = z.union([z.literal(1), z.literal(2)]);
export type Innings = z.infer<typeof Innings>;

/** Overs are 1-based as displayed (1–20). */
export const OverNumber = z.number().int().min(1).max(20);
export type OverNumber = z.infer<typeof OverNumber>;

export const PREDICTION_BUCKETS = ['0-5', '6-10', '11+'] as const;
export const PredictionBucket = z.enum(PREDICTION_BUCKETS);
export type PredictionBucket = z.infer<typeof PredictionBucket>;

/** Runs in an over (extras included) → the bucket a prediction must name. */
export function bucketForRuns(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

/** 10 points for the right bucket, 3 for the one next to it. */
export function pointsFor(pick: PredictionBucket, winner: PredictionBucket): number {
  const off = Math.abs(PREDICTION_BUCKETS.indexOf(pick) - PREDICTION_BUCKETS.indexOf(winner));
  return off === 0 ? 10 : off === 1 ? 3 : 0;
}

export const Role = z.enum(['fan', 'admin']);
export type Role = z.infer<typeof Role>;

export const REACTION_EMOJIS = ['🔥', '😱', '👏'] as const;
export const ReactionEmoji = z.enum(REACTION_EMOJIS);
export type ReactionEmoji = z.infer<typeof ReactionEmoji>;

export const LIMITS = {
  chatText: 280,
  chatPage: 50,
  askQuestion: 300,
  clientWsMessageBytes: 1024,
  ballsPageMax: 5000,
  wsBacklogMax: 5000,
  snapshotRecentBalls: 12,
  /** Fans report the paint time of every 20th delivery (decision 26). */
  ackEvery: 20,
} as const;
