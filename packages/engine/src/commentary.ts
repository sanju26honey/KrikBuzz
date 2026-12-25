import type { Outcome } from './outcome.js';

const LINES = {
  0: ['no run.', 'dot ball, straight to the fielder.', 'beaten! No run.', 'defended solidly.'],
  1: ['a single.', 'tucked away for one.', 'pushed into the gap, one run.'],
  2: ['two runs, good running.', 'worked away, they come back for two.'],
  3: ['three! Excellent running between the wickets.', 'three runs, pulled up just short of the rope.'],
  4: ['FOUR! Driven through cover.', 'FOUR! Pulled away to the fence.', 'FOUR! Threaded past point.'],
  6: [
    'SIX! Launched over long-on.',
    'SIX! Into the stands.',
    'SIX! Picked up and deposited over square leg.',
  ],
} as const;

export interface CommentaryInput {
  outcome: Outcome;
  batter: string;
  bowler: string;
  playerOut?: string;
  fielder?: string;
  freeHit: boolean;
  /** [0, 1), picks the wording. */
  roll: number;
}

export function commentaryLine(c: CommentaryInput): string {
  const { outcome: o, batter, bowler, roll } = c;
  const prefix = `${c.freeHit ? 'Free hit: ' : ''}${bowler} to ${batter}, `;
  if (o.wicket) {
    const how = {
      bowled: `bowled by ${bowler}`,
      caught: `caught by ${c.fielder ?? 'the fielder'}`,
      lbw: 'trapped lbw',
      runout: `run out by ${c.fielder ?? 'the fielder'}`,
    }[o.wicket];
    return `${prefix}OUT! ${c.playerOut ?? batter} is ${how}.`;
  }
  if (o.extraType === 'wide') return `${prefix}wide${o.extras > 1 ? `, ${o.extras} runs` : ''}.`;
  const lines = LINES[o.runs as keyof typeof LINES];
  const line = lines[Math.floor(roll * lines.length)] ?? lines[0];
  return o.extraType === 'noball' ? `${prefix}NO BALL, ${line}` : `${prefix}${line}`;
}
