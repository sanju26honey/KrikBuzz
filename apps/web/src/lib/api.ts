import {
  AuthResponse,
  type Ball,
  BallsResponse,
  ErrorResponse,
  LeaderboardResponse,
  type LeaderboardScope,
  type LoginRequest,
  type MatchSummary,
  MatchesResponse,
  MyPredictionsResponse,
  type PredictionRequest,
  PredictionResponse,
  type SignupRequest,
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
  { token, body }: { token?: string; body?: unknown } = {},
): Promise<unknown> {
  const response = await fetch(`${BASE}${path}`, {
    signal: AbortSignal.timeout(8000),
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
