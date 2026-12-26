import { z } from 'zod';
import { Ball, MatchState, TeamRef } from './ball.js';
import { EditionId, Innings, LIMITS, MatchId, OverNumber, PredictionBucket, Role, Seq } from './common.js';

// ---- health -------------------------------------------------------------------------------------

export const HealthResponse = z.object({ status: z.literal('ok') });
export type HealthResponse = z.infer<typeof HealthResponse>;

// ---- errors -------------------------------------------------------------------------------------

export const ErrorCode = z.enum([
  'bad_request',
  'unauthorized',
  'forbidden',
  'not_found',
  'conflict',
  'rate_limited',
  'internal',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const ErrorResponse = z.object({
  error: z.object({ code: ErrorCode, message: z.string() }),
});
export type ErrorResponse = z.infer<typeof ErrorResponse>;

// ---- auth ---------------------------------------------------------------------------------------

const Email = z.string().trim().toLowerCase().pipe(z.email().max(254));

export const SignupRequest = z.object({
  email: Email,
  password: z.string().min(8).max(72),
  name: z.string().trim().min(1).max(40),
});
export type SignupRequest = z.infer<typeof SignupRequest>;

export const LoginRequest = z.object({
  email: Email,
  password: z.string().min(1).max(72),
});
export type LoginRequest = z.infer<typeof LoginRequest>;

export const User = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  role: Role,
});
export type User = z.infer<typeof User>;

export const AuthResponse = z.object({ token: z.string(), user: User });
export type AuthResponse = z.infer<typeof AuthResponse>;

/** JWT claims (HS256, 7-day expiry); verified by API and hubs without a DB hit. */
export const JwtClaims = z.object({ sub: z.string(), name: z.string(), role: Role });
export type JwtClaims = z.infer<typeof JwtClaims>;

// ---- matches ------------------------------------------------------------------------------------

export const MatchSummary = z.object({
  id: MatchId,
  title: z.string(),
  teamA: TeamRef,
  teamB: TeamRef,
  status: z.enum(['live', 'paused', 'innings_break']),
  intervalMs: z.number().int().positive(),
  state: MatchState.optional(),
});
export type MatchSummary = z.infer<typeof MatchSummary>;

export const MatchesResponse = z.object({ matches: z.array(MatchSummary) });
export type MatchesResponse = z.infer<typeof MatchesResponse>;

const QuerySeq = z.coerce.number().int().nonnegative();

/** `GET /api/matches/:id/balls?since=<seq>[&until=<seq>]` — every ball with `since < seq` (and `seq <= until`). */
export const BallsQuery = z.object({
  since: QuerySeq.default(0),
  until: QuerySeq.optional(),
});
export type BallsQuery = z.infer<typeof BallsQuery>;

export const BallsResponse = z.object({
  balls: z.array(Ball),
  /** Set when the page hit the 5,000-ball cap; fetch again with `since=nextSince`. */
  truncated: z.boolean().optional(),
  nextSince: Seq.optional(),
});
export type BallsResponse = z.infer<typeof BallsResponse>;

// ---- predictions --------------------------------------------------------------------------------

export const PredictionRequest = z.object({
  innings: Innings,
  over: OverNumber,
  bucket: PredictionBucket,
});
export type PredictionRequest = z.infer<typeof PredictionRequest>;

export const Prediction = PredictionRequest.extend({
  editionId: EditionId,
  /** null until settled; stays null for a void (short) over. */
  points: z.number().int().nullable(),
  status: z.enum(['open', 'locked', 'won', 'lost', 'void']),
});
export type Prediction = z.infer<typeof Prediction>;

export const PredictionResponse = z.object({ prediction: Prediction });
export type PredictionResponse = z.infer<typeof PredictionResponse>;

/** `GET /api/matches/:id/predictions` — the caller's picks in the previous and current edition. */
export const MyPredictionsResponse = z.object({ editionId: EditionId, predictions: z.array(Prediction) });
export type MyPredictionsResponse = z.infer<typeof MyPredictionsResponse>;

export const LeaderboardScope = z.enum(['match', 'week']);
export type LeaderboardScope = z.infer<typeof LeaderboardScope>;

export const LeaderboardQuery = z.object({ scope: LeaderboardScope.default('match') });

export const LeaderboardEntry = z.object({
  rank: z.number().int().positive(),
  userId: z.string(),
  name: z.string(),
  points: z.number().int().nonnegative(),
  correct: z.number().int().nonnegative(),
});
export type LeaderboardEntry = z.infer<typeof LeaderboardEntry>;

export const LeaderboardResponse = z.object({
  scope: LeaderboardScope,
  editionId: EditionId.optional(),
  entries: z.array(LeaderboardEntry),
});
export type LeaderboardResponse = z.infer<typeof LeaderboardResponse>;

// ---- chat ---------------------------------------------------------------------------------------

export const ChatRequest = z.object({ text: z.string().trim().min(1).max(LIMITS.chatText) });
export type ChatRequest = z.infer<typeof ChatRequest>;

export const ChatMessage = z.object({
  id: z.string(),
  matchId: MatchId,
  userId: z.string(),
  name: z.string(),
  text: z.string(),
  ts: z.number().int(),
});
export type ChatMessage = z.infer<typeof ChatMessage>;

export const ChatResponse = z.object({ message: ChatMessage });
export type ChatResponse = z.infer<typeof ChatResponse>;

/** `GET /api/matches/:id/chat[?before=<id>]` — a page of messages, ending just before `before`. */
export const ChatHistoryQuery = z.object({
  before: z
    .string()
    .regex(/^[1-9][0-9]{0,14}$/)
    .optional(),
});
export type ChatHistoryQuery = z.infer<typeof ChatHistoryQuery>;

export const ChatHistoryResponse = z.object({
  /** Oldest first; retracted messages are left out. */
  messages: z.array(ChatMessage),
  /** Set when there are older messages to page back to. */
  more: z.boolean(),
  /** The wait between two messages of one fan; 0 when slow mode is off. */
  slowSeconds: z.number().int().min(0).max(60),
});
export type ChatHistoryResponse = z.infer<typeof ChatHistoryResponse>;

/** `POST /api/matches/:id/chat/:messageId/report` */
export const ReportResponse = z.object({ ok: z.literal(true) });
export type ReportResponse = z.infer<typeof ReportResponse>;

// ---- ask ----------------------------------------------------------------------------------------

export const AskRequest = z.object({ question: z.string().trim().min(1).max(LIMITS.askQuestion) });
export type AskRequest = z.infer<typeof AskRequest>;

export const AskResponse = z.object({ answer: z.string() });
export type AskResponse = z.infer<typeof AskResponse>;

/** `?stream=1` answers with server-sent events carrying these; `done` holds the whole, final answer. */
export const AskQuery = z.object({ stream: z.enum(['0', '1']).default('0') });

export const AskStreamEvent = z.discriminatedUnion('event', [
  z.object({ event: z.literal('token'), data: z.object({ text: z.string() }) }),
  /** The tokens so far came from a provider that failed; drop them. */
  z.object({ event: z.literal('reset'), data: z.object({}) }),
  z.object({ event: z.literal('done'), data: AskResponse }),
]);
export type AskStreamEvent = z.infer<typeof AskStreamEvent>;

// ---- innings summaries --------------------------------------------------------------------------

export const InningsSummary = z.object({
  editionId: EditionId,
  innings: Innings,
  summary: z.string(),
  highlights: z.array(z.string()).length(3),
});
export type InningsSummary = z.infer<typeof InningsSummary>;

/** `GET /api/matches/:id/summaries` — the finished innings of the current and previous edition. */
export const SummariesResponse = z.object({ summaries: z.array(InningsSummary) });
export type SummariesResponse = z.infer<typeof SummariesResponse>;

// ---- admin simulate -----------------------------------------------------------------------------

export const InjectKind = z.enum(['wicket', 'six', 'innings_end']);
export type InjectKind = z.infer<typeof InjectKind>;

/** `POST /api/matches/:id/simulate` (admin only). `demo` refuses pause and slowing below 1 ball / 3 s. */
export const SimulateRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start') }),
  z.object({ action: z.literal('pause') }),
  z.object({ action: z.literal('resume') }),
  z.object({ action: z.literal('speed'), intervalMs: z.number().int().min(250).max(30_000) }),
  z.object({ action: z.literal('reset') }),
  z.object({ action: z.literal('inject'), kind: InjectKind }),
]);
export type SimulateRequest = z.infer<typeof SimulateRequest>;

export const SimulateResponse = z.object({
  ok: z.literal(true),
  /** First delivery the change applies to (announced at least 2 balls ahead). */
  fromSeq: Seq,
});
export type SimulateResponse = z.infer<typeof SimulateResponse>;
