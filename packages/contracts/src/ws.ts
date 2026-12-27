import { z } from 'zod';
import { Ball, MatchState, Score } from './ball.js';
import { ChatMessage, InningsSummary, LeaderboardEntry } from './rest.js';
import {
  EditionId,
  Innings,
  LIMITS,
  MatchId,
  OverNumber,
  PREDICTION_BUCKETS,
  PredictionBucket,
  ReactionEmoji,
  Seq,
} from './common.js';

/** `/ws?matchId=<id>&since=<seq>`. No `since` → `snapshot` + last 12 balls, then live. */
export const WsQuery = z.object({
  matchId: z.union([MatchId, z.literal('lobby')]),
  since: z.coerce.number().int().min(-1).optional(),
});
export type WsQuery = z.infer<typeof WsQuery>;

export const WS_CLOSE = {
  slowConsumer: 4008,
  badRequest: 4000,
  tooManyConnections: 4029,
} as const;

// ---- server → client ----------------------------------------------------------------------------

export const SnapshotMsg = z.object({
  type: z.literal('snapshot'),
  /** Changes only when `demo` is re-seeded; clients wipe their stored copy of the match when it does. */
  epochId: z.number().int(),
  state: MatchState,
});

export const CommentaryMsg = z.object({
  type: z.literal('commentary'),
  seq: Seq,
  text: z.string(),
});

export const ChatMsg = z.object({ type: z.literal('chat'), message: ChatMessage });

export const ChatRetractMsg = z.object({ type: z.literal('chat_retract'), id: z.string() });

export const SlowModeMsg = z.object({
  type: z.literal('slow_mode'),
  /** 0 turns slow mode off. */
  seconds: z.number().int().min(0).max(60),
});

export const LeaderboardMsg = z.object({
  type: z.literal('leaderboard'),
  editionId: EditionId,
  entries: z.array(LeaderboardEntry),
});

const CrowdSplit = z.record(z.enum(PREDICTION_BUCKETS), z.number().min(0).max(1));

export const PredictionWindowMsg = z.object({
  type: z.literal('prediction_window'),
  editionId: EditionId,
  innings: Innings,
  over: OverNumber,
  open: z.boolean(),
  locksAtSeq: Seq,
  /** Share of picks per bucket, revealed once at lock. */
  crowdSplit: CrowdSplit.optional(),
});

export const PredictionResultMsg = z.object({
  type: z.literal('prediction_result'),
  editionId: EditionId,
  innings: Innings,
  over: OverNumber,
  /** Runs in the over; absent when the over was void (cut short). */
  runs: z.number().int().nonnegative().optional(),
  bucket: PredictionBucket.optional(),
  void: z.boolean(),
});

export const ReactionCounts = z.record(ReactionEmoji, z.number().int().nonnegative());
export type ReactionCounts = z.infer<typeof ReactionCounts>;

/** The total of every hub's taps on one ball. */
export const ReactionsMsg = z.object({
  type: z.literal('reactions'),
  seq: Seq,
  counts: ReactionCounts,
});

/** Hub to hubs over Redis: the sender's own counts, so hearing one twice changes nothing. */
export const HubReactionsMsg = z.object({
  hubId: z.string(),
  balls: z.array(z.object({ seq: Seq, counts: ReactionCounts })).max(100),
});
export type HubReactionsMsg = z.infer<typeof HubReactionsMsg>;

export const InningsSummaryMsg = InningsSummary.extend({ type: z.literal('innings_summary') });

export const MatchResetMsg = z.object({
  type: z.literal('match_reset'),
  editionId: EditionId,
  seq: Seq,
});

export const BacklogTruncatedMsg = z.object({
  type: z.literal('backlog_truncated'),
  fromSeq: Seq,
  toSeq: Seq,
});

export const PingMsg = z.object({ type: z.literal('ping'), ts: z.number().int() });

export const LobbyMsg = z.object({
  type: z.literal('lobby'),
  matches: z.array(
    z.object({
      id: MatchId,
      score: Score,
      innings: Innings,
      overs: z.string(),
      status: z.enum(['live', 'paused', 'innings_break']),
    }),
  ),
});

export const ServerMessage = z.discriminatedUnion('type', [
  Ball,
  SnapshotMsg,
  CommentaryMsg,
  ChatMsg,
  ChatRetractMsg,
  SlowModeMsg,
  LeaderboardMsg,
  PredictionWindowMsg,
  PredictionResultMsg,
  ReactionsMsg,
  InningsSummaryMsg,
  MatchResetMsg,
  BacklogTruncatedMsg,
  PingMsg,
  LobbyMsg,
]);
export type ServerMessage = z.infer<typeof ServerMessage>;
export type ServerMessageType = ServerMessage['type'];

// ---- client → server (writes go over REST) ------------------------------------------------------

export const PongMsg = z.object({ type: z.literal('pong'), ts: z.number().int() });

export const AckMsg = z.object({
  type: z.literal('ack'),
  seq: Seq,
  paintMs: z.number().min(0).max(60_000),
});

export const ReactMsg = z.object({ type: z.literal('react'), seq: Seq, emoji: ReactionEmoji });

export const ClientMessage = z.discriminatedUnion('type', [PongMsg, AckMsg, ReactMsg]);
export type ClientMessage = z.infer<typeof ClientMessage>;

/** Parse a raw client frame; rejects anything over 1 KB or not one of the three allowed messages. */
export function parseClientMessage(raw: string): ClientMessage | null {
  if (utf8Length(raw) > LIMITS.clientWsMessageBytes) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const result = ClientMessage.safeParse(json);
  return result.success ? result.data : null;
}

function utf8Length(s: string): number {
  // Every UTF-16 unit is at most 3 UTF-8 bytes, so short strings skip the encode.
  return s.length * 3 <= LIMITS.clientWsMessageBytes ? s.length : new TextEncoder().encode(s).length;
}
