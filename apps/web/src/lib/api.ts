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
  PushKeyResponse,
  PushSubscribeRequest,
  PushSubscribeResponse,
  PushUnsubscribeResponse,
  ReportResponse,
  type SignupRequest,
  type SimulateRequest,
  SimulateResponse,
  StatusResponse,
  SummariesResponse,
  VoiceAskResponse,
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
      ...(body === undefined
        ? {}
        : { 'content-type': body instanceof Blob ? body.type : 'application/json' }),
    },
    ...(body === undefined
      ? {}
      : { method: 'POST', body: body instanceof Blob ? body : JSON.stringify(body) }),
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

/** undefined when the server sends no alerts. */
export async function fetchPushKey(): Promise<string | undefined> {
  try {
    return PushKeyResponse.parse(await get('/api/push/key')).publicKey;
  } catch (failure) {
    if (failure instanceof ApiFailure && failure.status === 404) return undefined;
    throw failure;
  }
}

export async function subscribePush(body: PushSubscribeRequest, token?: string): Promise<number> {
  const options = { body, ...(token === undefined ? {} : { token }) };
  return PushSubscribeResponse.parse(await call('/api/push/subscribe', options)).expiresAt;
}

export async function unsubscribePush(matchId: string, endpoint: string): Promise<void> {
  PushUnsubscribeResponse.parse(await call('/api/push/unsubscribe', { body: { matchId, endpoint } }));
}

export async function fetchStatus(): Promise<StatusResponse> {
  return StatusResponse.parse(await get('/api/status'));
}

/** A recorded question; slow, as it is transcribed before it is answered. */
export async function askByVoice(matchId: string, token: string, recording: Blob): Promise<VoiceAskResponse> {
  const answer = await call(`/api/matches/${matchId}/ask/voice`, {
    token,
    body: recording,
    timeoutMs: 30_000,
  });
  return VoiceAskResponse.parse(answer);
}

/** Admin only; the API refuses anyone else. */
export async function simulate(matchId: string, token: string, body: SimulateRequest) {
  return SimulateResponse.parse(await call(`/api/matches/${matchId}/simulate`, { token, body }));
}
