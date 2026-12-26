/** What the screen shows, derived from the live state. */
import type { Ball, Score, TeamRef } from '@krikbuzz/contracts';
import { ballLabel, foldInnings, type BatterLine, type BowlerLine, type Innings } from './innings';
import type { LiveState } from './live-match';

export interface InningsView extends Innings {
  number: 1 | 2;
  team: TeamRef | undefined;
  score: Score;
  /** False while some of this innings' balls are not held, so the figures would be wrong. */
  complete: boolean;
}

export interface OverView {
  over: number;
  balls: string[];
  /** Undefined when the over's first ball is not held. */
  runs: number | undefined;
}

export interface MatchView {
  editionId: string;
  batting: TeamRef | undefined;
  bowling: TeamRef | undefined;
  innings: 1 | 2;
  score: Score;
  /** null while the history needed for the figures is still loading. */
  batters: { name: string | null; line: BatterLine | undefined; onStrike: boolean }[];
  bowler: BowlerLine | undefined;
  recent: string[];
  /** The latest overs of this innings, oldest first; empty while the ball history is behind. */
  overs: OverView[];
  freeHit: boolean;
  status: 'live' | 'paused' | 'innings_break';
  /** Innings of the current edition, first first. */
  scorecard: InningsView[];
  /** The current edition, newest first. */
  feed: Ball[];
}

function teamsFor(state: LiveState, edition: string, innings: 1 | 2): [TeamRef?, TeamRef?] {
  const { teams, battingFirst } = state;
  const first = battingFirst[edition];
  if (!teams || first === undefined) return [];
  const [x, y] = teams.a.id === first ? [teams.a, teams.b] : [teams.b, teams.a];
  return innings === 1 ? [x, y] : [y, x];
}

/** True if every delivery of the innings, from its first, is held. */
function wholeInnings(balls: readonly Ball[], own: readonly Ball[]): boolean {
  const opening = own[0];
  const latest = own.at(-1);
  if (!opening || !latest || latest.seq - opening.seq !== own.length - 1) return false;
  if (opening.editionStart === true) return true;
  const before = balls[balls.indexOf(opening) - 1];
  return before?.inningsEnd === true && before.seq === opening.seq - 1;
}

/** Enough for the timeline to show the whole over before the current one. */
const OVERS_SHOWN = 3;

function latestOvers(own: readonly Ball[], whole: boolean): OverView[] {
  const groups: Ball[][] = [];
  for (const ball of own) {
    const group = groups.at(-1);
    if (group?.[0]?.over === ball.over) group.push(ball);
    else groups.push([ball]);
  }
  return groups.slice(-OVERS_SHOWN).flatMap((group) => {
    const [first] = group;
    const last = group.at(-1);
    if (!first || !last) return [];
    const before = own[own.indexOf(first) - 1];
    const held = last.seq - first.seq === group.length - 1 && (before ? before.seq === first.seq - 1 : whole);
    const runs = held ? last.score.runs - (before?.score.runs ?? 0) : undefined;
    return [{ over: first.over, balls: group.map(ballLabel), runs }];
  });
}

export function viewOf(state: LiveState): MatchView | null {
  const { balls, snapshot } = state;
  const last = balls.at(-1);
  const useSnapshot = snapshot && (!last || snapshot.seq > last.seq);
  const edition = useSnapshot ? snapshot.editionId : last?.editionId;
  if (edition === undefined) return null;

  const inEdition = balls.filter((b) => b.editionId === edition);
  const number = useSnapshot ? snapshot.innings : (last?.innings ?? 1);

  const scorecard: InningsView[] = [];
  for (const n of [1, 2] as const) {
    const own = inEdition.filter((b) => b.innings === n);
    const final = own.at(-1);
    if (final) {
      scorecard.push({
        number: n,
        team: teamsFor(state, edition, n)[0],
        score: final.score,
        complete: wholeInnings(balls, own),
        ...foldInnings(own),
      });
    }
  }
  const current = scorecard.find((i) => i.number === number);

  const complete = current?.complete === true;
  const fresh = snapshot && snapshot.editionId === edition && snapshot.innings === number;
  const exact = fresh && (!last || snapshot.seq >= last.seq);

  let batters: MatchView['batters'] = [];
  let bowler: BowlerLine | undefined;
  if (exact) {
    batters = snapshot.batters.map(({ onStrike, ...line }) => ({ name: line.name, line, onStrike }));
    bowler = snapshot.bowler;
  } else if (current) {
    batters = [current.striker, current.nonStriker].map((name, i) => ({
      name,
      line: complete ? current.batters.find((b) => b.name === name) : undefined,
      onStrike: i === 0,
    }));
    bowler = complete ? current.bowlers.find((b) => b.name === current.bowler) : undefined;
  }

  const [batting, bowling] = teamsFor(state, edition, number);
  const score = useSnapshot ? snapshot.score : (current?.score ?? { runs: 0, wickets: 0, legalBalls: 0 });
  const ofInnings = inEdition.filter((b) => b.innings === number);

  return {
    editionId: edition,
    batting,
    bowling,
    innings: number,
    score,
    batters,
    bowler,
    recent: useSnapshot ? snapshot.recent : ofInnings.slice(-6).map(ballLabel),
    overs: useSnapshot ? [] : latestOvers(ofInnings, complete),
    freeHit: useSnapshot
      ? snapshot.freeHitNext
      : last?.extraType === 'noball' || (last?.freeHit === true && last.extraType === 'wide'),
    status: useSnapshot
      ? snapshot.status
      : last?.inningsEnd
        ? 'innings_break'
        : exact && snapshot.status === 'paused'
          ? 'paused'
          : 'live',
    scorecard,
    feed: inEdition.toReversed(),
  };
}
