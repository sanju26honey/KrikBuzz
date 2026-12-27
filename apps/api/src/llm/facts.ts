/** Plain text about a match, from the engine alone: the fast path, the templates and the model's context. */
import type { InningsSummary, MatchState, TeamRef } from '@krikbuzz/contracts';
import { type EngineBall, foldInnings, type MatchEngine, oversText, runRate } from '@krikbuzz/engine';

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A finished innings, as its summary describes it. */
export interface FinishedInnings {
  editionId: string;
  innings: 1 | 2;
  batting: TeamRef;
  bowling: TeamRef;
  state: MatchState;
  balls: EngineBall[];
}

export function finishedInnings(engine: MatchEngine, n: number, head: number): FinishedInnings[] {
  const balls = engine.editionBalls(n, head);
  return ([1, 2] as const).flatMap((innings) => {
    const own = balls.filter((b) => b.innings === innings);
    const last = own.at(-1);
    if (!last?.inningsEnd) return [];
    const state = engine.stateAt(last.seq);
    const { battingTeam: batting, bowlingTeam: bowling } = state;
    return [{ editionId: last.editionId, innings, batting, bowling, state, balls: own }];
  });
}

/** Who won, once the chase is over. */
function result({ batting, bowling, state }: FinishedInnings): string | undefined {
  const { runs, wickets, target } = state.score;
  if (target === undefined) return undefined;
  if (runs >= target) return `${batting.name} won by ${plural(10 - wickets, 'wicket')}`;
  if (runs === target - 1) return 'the scores finished level';
  return `${bowling.name} won by ${plural(target - 1 - runs, 'run')}`;
}

function figures({ balls }: FinishedInnings) {
  const { batters, bowlers } = foldInnings(balls);
  return {
    batters: batters.toSorted((a, b) => b.runs - a.runs || a.balls - b.balls),
    bowlers: bowlers.toSorted((a, b) => b.wickets - a.wickets || a.runs - b.runs),
    fours: balls.filter((b) => b.runs === 4).length,
    sixes: balls.filter((b) => b.runs === 6).length,
    overs: Object.entries(
      balls.reduce<Record<number, number>>((sum, b) => {
        sum[b.over] = (sum[b.over] ?? 0) + b.runs + b.extras;
        return sum;
      }, {}),
    ),
  };
}

export function templateSummary(inn: FinishedInnings): InningsSummary {
  const { runs, wickets, legalBalls, target } = inn.state.score;
  const { batters, bowlers, fours, sixes } = figures(inn);
  const total = `${runs}/${wickets} in ${oversText(legalBalls)} overs`;
  const outcome = result(inn);
  const summary =
    target === undefined
      ? `${inn.batting.name} made ${total}, setting ${inn.bowling.name} a target of ${runs + 1}.`
      : `${inn.batting.name} made ${total} chasing ${target}: ${outcome ?? ''}.`;
  const [bat] = batters;
  const [bowl] = bowlers;
  return {
    editionId: inn.editionId,
    innings: inn.innings,
    summary,
    highlights: [
      `${bat?.name ?? 'The top scorer'} top-scored with ${bat?.runs ?? 0} from ${bat?.balls ?? 0} balls.`,
      `${bowl?.name ?? 'The best bowler'} took ${bowl?.wickets ?? 0}/${bowl?.runs ?? 0} in ${oversText(bowl?.legalBalls ?? 0)} overs.`,
      `${plural(fours, 'four')} and ${sixes} ${sixes === 1 ? 'six' : 'sixes'} in the innings.`,
    ],
  };
}

/** The scorecard of a finished innings, for the model. */
export function inningsSheet(inn: FinishedInnings): string {
  const { runs, wickets, legalBalls, target } = inn.state.score;
  const { batters, bowlers, fours, sixes, overs } = figures(inn);
  return [
    `Innings ${inn.innings}: ${inn.batting.name} ${runs}/${wickets} in ${oversText(legalBalls)} overs against ${inn.bowling.name}.`,
    ...(target === undefined ? [] : [`Target ${target}. Result: ${result(inn) ?? ''}.`]),
    `Batting: ${batters.map((b) => `${b.name} ${b.runs} (${b.balls})${b.out ? '' : ' not out'}`).join(', ')}.`,
    `Bowling: ${bowlers.map((b) => `${b.name} ${b.wickets}/${b.runs} (${oversText(b.legalBalls)})`).join(', ')}.`,
    `Fours ${fours}, sixes ${sixes}. Runs by over: ${overs.map(([over, r]) => `${over}:${r}`).join(' ')}.`,
    `Wickets: ${
      inn.balls
        .flatMap((b) =>
          b.wicket ? [`${b.wicket.playerOut} ${b.wicket.kind} at ${b.score.runs}, over ${b.over}`] : [],
        )
        .join('; ') || 'none'
    }.`,
  ].join('\n');
}

const numbers = (text: string): string[] =>
  (text.match(/\d+(?:\.\d+)?/g) ?? []).map((n) => String(Number(n)));

/** Whether every figure in `text` appears in `facts`. Numbers written as words are not checked. */
export function grounded(text: string, facts: string): boolean {
  const known = new Set(numbers(facts));
  return numbers(text).every((n) => known.has(n));
}

/** One delivery's facts, for the model to describe. */
export function ballSheet(ball: EngineBall): string {
  const { runs, wickets } = ball.score;
  return `${ball.commentary} Runs ${ball.runs}, extras ${ball.extras}. Score ${runs}/${wickets}, over ${ball.over}, ball ${ball.ball}.`;
}

/** The top scorer and wicket-taker of the match so far, over both innings. */
function leaders(balls: readonly EngineBall[]) {
  const innings = ([1, 2] as const).map((n) => foldInnings(balls.filter((b) => b.innings === n)));
  const [bat] = innings.flatMap((i) => i.batters).toSorted((a, b) => b.runs - a.runs || a.balls - b.balls);
  const [bowl] = innings
    .flatMap((i) => i.bowlers)
    .toSorted((a, b) => b.wickets - a.wickets || a.runs - b.runs);
  return { bat, bowl };
}

const LEADERS: [RegExp, (balls: readonly EngineBall[]) => string][] = [
  [
    /^(who )?(top|highest|leading|best) (run )?(scorer|batter|batsman)$|^who (has )?(scored )?most runs$/,
    (balls) => {
      const { bat } = leaders(balls);
      return bat
        ? `${bat.name} is the top scorer with ${bat.runs} from ${plural(bat.balls, 'ball')}.`
        : 'Nobody has batted yet.';
    },
  ],
  [
    /^(who )?(top|highest|leading|best) (wicket taker|bowler)$|^who (has )?(taken |took )?most wickets$/,
    (balls) => {
      const { bowl } = leaders(balls);
      return bowl?.wickets
        ? `${bowl.name} has the most wickets: ${bowl.wickets} for ${plural(bowl.runs, 'run')}.`
        : 'No bowler has taken a wicket yet.';
    },
  ],
];

/** The deliveries of the match now in play, up to `head`. */
export function matchBalls(engine: MatchEngine, head: number): EngineBall[] {
  const { editionId } = engine.stateAt(head);
  return engine.editionBalls(Number(editionId.slice(editionId.lastIndexOf(':') + 1)), head);
}

/** A wicket and the figures around it, for the model to call. */
export function wicketSheet(engine: MatchEngine, ball: EngineBall): string {
  const state = engine.stateAt(ball.seq);
  const own = engine
    .balls(Math.max(0, ball.seq - 299), ball.seq)
    .filter((b) => b.editionId === ball.editionId && b.innings === ball.innings);
  const { batters, bowlers } = foldInnings(own);
  const out = batters.find((b) => b.name === ball.wicket?.playerOut);
  const bowler = bowlers.find((b) => b.name === ball.bowler);
  return [
    `Wicket: ${ball.commentary}`,
    ...(out ? [`Out: ${out.name}, ${plural(out.runs, 'run')} from ${plural(out.balls, 'ball')}.`] : []),
    ...(bowler
      ? [`Bowler: ${bowler.name}, ${plural(bowler.wickets, 'wicket')} for ${plural(bowler.runs, 'run')}.`]
      : []),
    scoreLine(state),
  ].join('\n');
}

const overs = (state: MatchState): string => oversText(state.score.legalBalls);

function chase(state: MatchState): string | undefined {
  const { target, runs, wickets, legalBalls } = state.score;
  if (target === undefined) return undefined;
  const team = state.battingTeam.name;
  if (runs >= target) return `${team} have got there: ${runs}/${wickets}.`;
  if (wickets >= 10 || legalBalls >= 120)
    return `The chase is over: ${team} finished ${runs}/${wickets}, chasing ${target}.`;
  const left = 120 - legalBalls;
  return `${team} need ${plural(target - runs, 'run')} from ${plural(left, 'ball')} with ${plural(10 - wickets, 'wicket')} in hand.`;
}

export function scoreLine(state: MatchState): string {
  const { runs, wickets } = state.score;
  return [`${state.battingTeam.name} are ${runs}/${wickets} after ${overs(state)} overs.`, chase(state)]
    .filter(Boolean)
    .join(' ');
}

const battersLine = (state: MatchState): string => {
  const list = state.batters.map(
    (b) => `${b.name} ${b.runs} from ${b.balls}${b.onStrike ? ' (on strike)' : ''}`,
  );
  return `Batting for ${state.battingTeam.name}: ${list.join(', ')}.`;
};

const bowlerLine = ({ bowler, bowlingTeam }: MatchState): string =>
  bowler
    ? `${bowler.name} (${bowlingTeam.name}): ${oversText(bowler.legalBalls)} overs, ${plural(bowler.runs, 'run')}, ${plural(bowler.wickets, 'wicket')}.`
    : `${bowlingTeam.name} have not bowled yet.`;

const NO_TARGET = 'There is no target yet: this is the first innings.';

const FILLERS = new Set(
  'the a current currently now right please pls at moment this match game innings is are s they their'.split(
    ' ',
  ),
);

const FAST: [RegExp, (state: MatchState) => string][] = [
  [/^(what )?(score|latest score)$|^score update$/, scoreLine],
  [/^(who )?(batting|on strike|batters|batsmen)$|^who (batter|batsman)s?$/, battersLine],
  [/^(who )?(bowling|bowler)$/, bowlerLine],
  [
    /^(what )?(run rate|crr)$/,
    (s) => `${s.battingTeam.name} are scoring at ${runRate(s.score.runs, s.score.legalBalls)} an over.`,
  ],
  [
    /^(what )?(required (run )?rate|rrr)$/,
    (s) => {
      const { target, runs, legalBalls } = s.score;
      if (target === undefined) return NO_TARGET;
      if (runs >= target || legalBalls >= 120) return chase(s) ?? NO_TARGET;
      return `${s.battingTeam.name} need ${runRate(target - runs, 120 - legalBalls)} an over.`;
    },
  ],
  [
    /^(what )?target$|^how (many|much)( more)?( runs)?( do)? (need|needed|required)( to win)?$|^what do need( to win)?$/,
    (s) => chase(s) ?? NO_TARGET,
  ],
];

/** Lower case, no punctuation, single spaces. */
export const normalise = (question: string): string =>
  question
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();

/** Answers the everyday questions from the state alone; only a whole, plain question matches. */
export function fastAnswer(
  question: string,
  state: MatchState,
  balls: () => readonly EngineBall[],
): string | undefined {
  const words = normalise(question)
    .replace(/\b(what|who)s\b/g, '$1')
    .split(' ')
    .filter((word) => !FILLERS.has(word))
    .join(' ');
  const leader = LEADERS.find(([pattern]) => pattern.test(words));
  if (leader) return leader[1](balls());
  return FAST.find(([pattern]) => pattern.test(words))?.[1](state);
}

/** What the model may answer from: the state, each innings' figures and the last 30 deliveries. */
export function askContext(engine: MatchEngine, head: number, summaries: readonly string[]): string {
  const state = engine.stateAt(head);
  const edition = matchBalls(engine, head);
  const own = edition.filter((b) => b.innings === state.innings);
  const figuresOf = (innings: 1 | 2) => {
    const { batters, bowlers } = foldInnings(edition.filter((b) => b.innings === innings));
    const team = innings === state.innings ? state.battingTeam.name : state.bowlingTeam.name;
    return [
      `Innings ${innings}, ${team} batting: ${batters.map((b) => `${b.name} ${b.runs} (${b.balls})${b.out ? ' out' : ''}`).join(', ')}.`,
      `Innings ${innings} bowling: ${bowlers.map((b) => `${b.name} ${b.wickets}/${b.runs} (${oversText(b.legalBalls)})`).join(', ')}.`,
    ];
  };
  const { runs, legalBalls, target } = state.score;
  return [
    `Match: ${engine.config.title}. Innings ${state.innings}.`,
    'A T20 innings is 20 overs, 120 balls and 10 wickets, with 6 balls an over.',
    scoreLine(state),
    `Run rate ${runRate(runs, legalBalls)}.`,
    ...(target !== undefined && runs < target && legalBalls < 120
      ? [`Required run rate ${runRate(target - runs, 120 - legalBalls)}.`]
      : []),
    ...(state.firstInnings
      ? [`First innings: ${state.firstInnings.runs}/${state.firstInnings.wickets}.`]
      : []),
    battersLine(state),
    bowlerLine(state),
    ...(state.innings === 2 ? figuresOf(1) : []),
    ...figuresOf(state.innings),
    ...(summaries.length ? [`Summaries: ${summaries.join(' ')}`] : []),
    'Recent deliveries, oldest first:',
    ...own.slice(-30).map((b) => `${b.over - 1}.${b.ball} ${b.commentary}`),
  ].join('\n');
}
