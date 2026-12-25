import { type Ball, BallsResponse, type MatchSummary, MatchesResponse } from '@krikbuzz/contracts';

const BASE = process.env.NEXT_PUBLIC_API_URL ?? '';

async function get(path: string): Promise<unknown> {
  const response = await fetch(`${BASE}${path}`, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return response.json();
}

export async function fetchMatches(): Promise<MatchSummary[]> {
  return MatchesResponse.parse(await get('/api/matches')).matches;
}

export async function fetchBalls(matchId: string, since: number): Promise<Ball[]> {
  return BallsResponse.parse(await get(`/api/matches/${matchId}/balls?since=${since}`)).balls;
}
