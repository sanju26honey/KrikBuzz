/**
 * Scorecard figures folded from ball messages, following the engine's strike and scoring rules.
 * The server sends no scorecard, so everything here comes from `Ball` alone.
 */
import type { Ball, Wicket } from '@krikbuzz/contracts';

export interface BatterLine {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  out?: Wicket & { bowler: string };
}

export interface BowlerLine {
  name: string;
  legalBalls: number;
  runs: number;
  wickets: number;
}

export interface Innings {
  batters: BatterLine[];
  bowlers: BowlerLine[];
  extras: number;
  /** null: that player has not faced a ball yet. */
  striker: string | null;
  nonStriker: string | null;
  /** Bowler of an unfinished over, or of the last one. */
  bowler: string | null;
}

export function foldInnings(balls: readonly Omit<Ball, 'hubTs'>[]): Innings {
  const batters = new Map<string, BatterLine>();
  const bowlers = new Map<string, BowlerLine>();
  let extras = 0;
  let striker: string | null = null;
  let nonStriker: string | null = null;
  let bowler: string | null = null;

  const batterLine = (name: string): BatterLine => {
    let line = batters.get(name);
    if (!line) {
      line = { name, runs: 0, balls: 0, fours: 0, sixes: 0 };
      batters.set(name, line);
    }
    return line;
  };

  for (const ball of balls) {
    // The ball names who faced it, which settles the ends.
    if (nonStriker === ball.batter) nonStriker = striker;
    striker = ball.batter;
    bowler = ball.bowler;

    const batter = batterLine(ball.batter);
    let line = bowlers.get(ball.bowler);
    if (!line) {
      line = { name: ball.bowler, legalBalls: 0, runs: 0, wickets: 0 };
      bowlers.set(ball.bowler, line);
    }

    line.runs += ball.runs + ball.extras;
    extras += ball.extras;
    if (ball.extraType !== 'wide') {
      batter.balls += 1;
      batter.runs += ball.runs;
      if (ball.runs === 4) batter.fours += 1;
      if (ball.runs === 6) batter.sixes += 1;
    }
    if (ball.extraType === undefined) line.legalBalls += 1;

    const ran = ball.extraType === 'wide' ? ball.extras - 1 : ball.runs;
    if (ran % 2 === 1) [striker, nonStriker] = [nonStriker, striker];

    if (ball.wicket) {
      const { wicket } = ball;
      batterLine(wicket.playerOut).out = { ...wicket, bowler: ball.bowler };
      if (wicket.kind !== 'runout') line.wickets += 1;
      if (striker === wicket.playerOut) striker = null;
      else if (nonStriker === wicket.playerOut) nonStriker = null;
      // The dismissed player was at the end nobody has been seen at.
      else if (striker === null) striker = null;
      else nonStriker = null;
    }

    if (ball.extraType === undefined && ball.ball === 6) [striker, nonStriker] = [nonStriker, striker];
  }

  return {
    batters: [...batters.values()],
    bowlers: [...bowlers.values()],
    extras,
    striker,
    nonStriker,
    bowler,
  };
}

export const oversText = (legalBalls: number): string => `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;

export const runRate = (runs: number, legalBalls: number): string =>
  legalBalls === 0 ? '0.00' : ((runs * 6) / legalBalls).toFixed(2);

/** The short mark for one delivery, as the server's `recent` list writes it. */
export function ballLabel(ball: Ball): string {
  if (ball.wicket) return 'W';
  if (ball.extraType === 'wide') return ball.extras > 1 ? `${ball.extras}wd` : 'wd';
  if (ball.extraType === 'noball') return ball.runs > 0 ? `${ball.runs}nb` : 'nb';
  return String(ball.runs);
}

export type BallEvent = 'four' | 'six' | 'wicket';

export function ballEvent(ball: Ball): BallEvent | undefined {
  if (ball.wicket) return 'wicket';
  if (ball.runs === 4) return 'four';
  if (ball.runs === 6) return 'six';
  return undefined;
}
