import { type Team, TEAMS } from './teams.js';

export interface MatchConfig {
  id: string;
  title: string;
  teamA: Team;
  teamB: Team;
  seed: number;
  /** Bumped when the match is re-seeded (decision 70). */
  epochId: number;
  /** Wall-clock ms of seq 0. */
  epochMs: number;
  intervalMs: number;
}

export const DEFAULT_EPOCH_MS = Date.UTC(2026, 11, 25);
export const DEFAULT_INTERVAL_MS = 2500;

export interface MatchOptions {
  epochMs?: number;
  intervalMs?: number;
}

/** `demo` plus two more simulated matches (decision 12). Every process must use the same options. */
export function defaultMatches(options: MatchOptions = {}): MatchConfig[] {
  const base = { epochId: 1, epochMs: DEFAULT_EPOCH_MS, intervalMs: DEFAULT_INTERVAL_MS, ...options };
  const match = (id: string, teamA: Team, teamB: Team, seed: number): MatchConfig => ({
    ...base,
    id,
    title: `${teamA.name} vs ${teamB.name}`,
    teamA,
    teamB,
    seed,
  });
  return [
    match('demo', TEAMS.bangalore, TEAMS.kochi, 1001),
    match('jai-che', TEAMS.jaipur, TEAMS.chennai, 2002),
    match('kol-del', TEAMS.kolkata, TEAMS.delhi, 3003),
  ];
}
