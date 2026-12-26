import {
  AuthResponse,
  type Ball,
  BallsResponse,
  ChatHistoryResponse,
  ChatResponse,
  ErrorResponse,
  LeaderboardResponse,
  type LeaderboardScope,
  type LoginRequest,
  type MatchSummary,
  MatchesResponse,
  MyPredictionsResponse,
  type PredictionRequest,
  PredictionResponse,
  ReportResponse,
  type SignupRequest,
  SummariesResponse,
} from '@krikbuzz/contracts';

const BASE = process.env.NEXT_PUBLIC_API_URL ?? '';

/** A refusal from the API, with the reason it gave. */
export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call(
  path: string,
  { token, body, timeoutMs = 8000 }: { token?: string; body?: unknown; timeoutMs?: number } = {},
): Promise<unknown> {
  const response = await fetch(`${BASE}${path}`, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const failure = ErrorResponse.safeParse(await response.json().catch(() => null));
    const message = failure.success ? failure.data.error.message : `${path} answered ${response.status}`;
    throw new ApiFailure(response.status, message);
  }
  return response.json();
}

const get = (path: string) => call(path);

export async function fetchMatches(): Promise<MatchSummary[]> {
  return MatchesResponse.parse(await get('/api/matches')).matches;
}

export async function fetchBalls(matchId: string, since: number): Promise<Ball[]> {
  return BallsResponse.parse(await get(`/api/matches/${matchId}/balls?since=${since}`)).balls;
}

export async function signUp(body: SignupRequest): Promise<AuthResponse> {
  return AuthResponse.parse(await call('/api/auth/signup', { body }));
}

export async function logIn(body: LoginRequest): Promise<AuthResponse> {
  return AuthResponse.parse(await call('/api/auth/login', { body }));
}

export async function sendPrediction(matchId: string, token: string, body: PredictionRequest) {
  return PredictionResponse.parse(await call(`/api/matches/${matchId}/predictions`, { token, body }));
}

export async function fetchMyPredictions(matchId: string, token: string): Promise<MyPredictionsResponse> {
  return MyPredictionsResponse.parse(await call(`/api/matches/${matchId}/predictions`, { token }));
}

export async function fetchLeaderboard(matchId: string, scope: LeaderboardScope) {
  return LeaderboardResponse.parse(await get(`/api/matches/${matchId}/leaderboard?scope=${scope}`));
}

export async function fetchChat(matchId: string, before?: string): Promise<ChatHistoryResponse> {
  const query = before === undefined ? '' : `?before=${before}`;
  return ChatHistoryResponse.parse(await get(`/api/matches/${matchId}/chat${query}`));
}

export async function sendChat(matchId: string, token: string, text: string) {
  return ChatResponse.parse(await call(`/api/matches/${matchId}/chat`, { token, body: { text } })).message;
}

export async function reportChat(matchId: string, token: string, messageId: string): Promise<void> {
  const path = `/api/matches/${matchId}/chat/${messageId}/report`;
  ReportResponse.parse(await call(path, { token, body: {} }));
}

/** Slower than other reads: the first fan to ask waits while the summary is written. */
export async function fetchSummaries(matchId: string) {
  const answer = await call(`/api/matches/${matchId}/summaries`, { timeoutMs: 20_000 });
  return SummariesResponse.parse(answer).summaries;
}
