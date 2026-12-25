import type { Innings, Score } from '@krikbuzz/contracts';
import type { MatchConfig } from './matches.js';
import { draw } from './rng.js';
import type { Team } from './teams.js';

export const MAX_LEGAL_BALLS = 120;
export const MAX_BOWLER_BALLS = 24;

export interface BatterLine {
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
}

export interface BowlerLine {
  legalBalls: number;
  runs: number;
  wickets: number;
}

/** Everything about the edition in progress; the next delivery is a pure function of it and `seq`. */
export interface EditionState {
  /** 1-based loop number. */
  n: number;
  startSeq: number;
  /** The side that bats first (toss). */
  batFirst: Team;
  batSecond: Team;
  innings: Innings;
  runs: number;
  wickets: number;
  legalBalls: number;
  firstInnings?: Score;
  /** Indexes into the batting order. */
  striker: number;
  nonStriker: number;
  nextIn: number;
  /** Index into the bowling side of whoever bowls the current over; -1 before it is chosen. */
  bowler: number;
  previousBowler: number;
  batters: BatterLine[];
  bowlers: BowlerLine[];
  freeHit: boolean;
  recent: string[];
  /** The last delivery ended the innings; the next one starts innings 2 or a new edition. */
  inningsOver: boolean;
}

const freshBatters = (): BatterLine[] =>
  Array.from({ length: 11 }, () => ({ runs: 0, balls: 0, fours: 0, sixes: 0 }));
const freshBowlers = (): BowlerLine[] =>
  Array.from({ length: 11 }, () => ({ legalBalls: 0, runs: 0, wickets: 0 }));

export function newEdition(config: MatchConfig, n: number, startSeq: number): EditionState {
  const aBats = draw(config.seed, startSeq, 100) < 0.5;
  return {
    n,
    startSeq,
    batFirst: aBats ? config.teamA : config.teamB,
    batSecond: aBats ? config.teamB : config.teamA,
    innings: 1,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    striker: 0,
    nonStriker: 1,
    nextIn: 2,
    bowler: -1,
    previousBowler: -1,
    batters: freshBatters(),
    bowlers: freshBowlers(),
    freeHit: false,
    recent: [],
    inningsOver: false,
  };
}

export function startSecondInnings(s: EditionState): void {
  s.firstInnings = score(s);
  s.innings = 2;
  s.runs = 0;
  s.wickets = 0;
  s.legalBalls = 0;
  s.striker = 0;
  s.nonStriker = 1;
  s.nextIn = 2;
  s.bowler = -1;
  s.previousBowler = -1;
  s.batters = freshBatters();
  s.bowlers = freshBowlers();
  s.freeHit = false;
  s.recent = [];
  s.inningsOver = false;
}

export const battingTeam = (s: EditionState): Team => (s.innings === 1 ? s.batFirst : s.batSecond);
export const bowlingTeam = (s: EditionState): Team => (s.innings === 1 ? s.batSecond : s.batFirst);
export const targetOf = (s: EditionState): number | undefined =>
  s.firstInnings ? s.firstInnings.runs + 1 : undefined;

export function score(s: EditionState): Score {
  const target = targetOf(s);
  return {
    runs: s.runs,
    wickets: s.wickets,
    legalBalls: s.legalBalls,
    ...(target === undefined ? {} : { target }),
  };
}
