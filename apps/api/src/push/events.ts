/** What is worth a notification (decision 68), and how several of them read as one (decision 67). */
import type { PushPayload } from '@krikbuzz/contracts';
import type { EngineBall, MatchEngine } from '@krikbuzz/engine';

export type EventKind = 'wicket' | 'six' | 'fifty' | 'hundred' | 'innings_end';

export interface MatchEvent {
  seq: number;
  /** When the delivery was due. */
  at: number;
  kind: EventKind;
  /** Heads the notification when this is the only event. */
  label: string;
  text: string;
  /** `BLR 120/6`, after the delivery. */
  score: string;
}

/** The batter's milestone reached on this delivery, if any. */
function milestone(engine: MatchEngine, ball: EngineBall): 50 | 100 | undefined {
  if (ball.runs === 0) return undefined;
  const before = engine.stateAt(ball.seq - 1).batters.find((b) => b.name === ball.batter)?.runs ?? 0;
  const after = before + ball.runs;
  return ([50, 100] as const).find((mark) => before < mark && after >= mark);
}

export function eventsOf(engine: MatchEngine, ball: EngineBall): MatchEvent[] {
  const mark = milestone(engine, ball);
  const six = ball.runs === 6;
  if (!ball.wicket && !six && mark === undefined && !ball.inningsEnd) return [];
  const { battingTeam, bowlingTeam } = engine.stateAt(ball.seq);
  const score = `${battingTeam.short} ${ball.score.runs}/${ball.score.wickets}`;
  const shared = { seq: ball.seq, at: engine.timeOf(ball.seq), score };
  const events: MatchEvent[] = [];
  const add = (kind: EventKind, label: string, text = ball.commentary): void => {
    events.push({ ...shared, kind, label, text });
  };
  if (ball.wicket) add('wicket', 'Wicket!');
  if (six) add('six', 'Six!');
  if (mark !== undefined) add(mark === 50 ? 'fifty' : 'hundred', `${mark} for ${ball.batter}`);
  if (ball.inningsEnd) {
    const next = ball.innings === 1 ? `${bowlingTeam.short} need ${ball.score.runs + 1}. ` : '';
    add('innings_end', 'Innings over', `${next}Tap for the AI summary.`);
  }
  return events;
}

const PLURALS: [EventKind, string, string][] = [
  ['wicket', 'wicket', 'wickets'],
  ['six', 'six', 'sixes'],
  ['fifty', 'fifty', 'fifties'],
  ['hundred', 'hundred', 'hundreds'],
  ['innings_end', 'innings ended', 'innings ended'],
];

/** "3 wickets and 2 sixes" */
function tally(events: readonly MatchEvent[]): string {
  const parts = PLURALS.flatMap(([kind, one, many]) => {
    const n = events.filter((e) => e.kind === kind).length;
    return n === 0 ? [] : [`${n} ${n === 1 ? one : many}`];
  });
  const last = parts.pop() ?? '';
  return parts.length === 0 ? last : `${parts.join(', ')} and ${last}`;
}

/** One notification for everything that has happened in a match since the last one. */
export function compose(matchId: string, events: readonly MatchEvent[], now: number): PushPayload {
  const first = events[0];
  const latest = events.at(-1);
  if (!first || !latest) throw new Error('nothing to say');
  const summary = events.some((e) => e.kind === 'innings_end');
  const shared = {
    matchId,
    tag: `krikbuzz:${matchId}`,
    url: `/match/${matchId}${summary ? '?tab=scorecard' : ''}`,
  };
  if (events.length === 1) return { ...shared, title: `${first.label} ${first.score}`, body: first.text };
  const minutes = Math.max(1, Math.ceil((now - first.at) / 60_000));
  const tap = summary ? ' Tap for the AI summary.' : '';
  return { ...shared, title: latest.score, body: `${tally(events)} in ${minutes} min!${tap}` };
}
