'use client';

import type { Ball } from '@krikbuzz/contracts';
import { useEffect, useState } from 'react';
import { ballEvent, oversText, runRate } from '@/lib/innings';
import { teamColours } from '@/lib/teams';
import type { MatchView } from '@/lib/view';
import { BallMark } from './ball-mark';

const CALL = { four: 'FOUR', six: 'SIX', wicket: 'OUT' } as const;

/** The ball to celebrate: only one that arrived live, never history or a catch-up batch. */
function useFlip(latest: Ball | undefined): Ball | undefined {
  const [seen, setSeen] = useState(latest);
  const [flip, setFlip] = useState<Ball>();
  if (latest?.seq !== seen?.seq) {
    setSeen(latest);
    if (latest && seen && latest.seq === seen.seq + 1 && ballEvent(latest)) setFlip(latest);
  }
  useEffect(() => {
    if (!flip) return;
    const timer = setTimeout(() => {
      setFlip(undefined);
    }, 1400);
    return () => {
      clearTimeout(timer);
    };
  }, [flip]);
  return flip;
}

export function chaseLine(view: MatchView): string {
  const { score } = view;
  if (score.target === undefined) return `Run rate ${runRate(score.runs, score.legalBalls)}`;
  const need = score.target - score.runs;
  const left = 120 - score.legalBalls;
  if (need <= 0) return 'Target reached';
  // An admin can also end an innings early.
  if (left === 0 || view.status === 'innings_break') return `Fell ${need} short`;
  return `Need ${need} from ${left} balls`;
}

/**
 * The latest balls, split at each over with its number and runs. Reversed, so a row too wide for the phone
 * starts scrolled to the newest ball.
 */
function Timeline({ view }: { view: MatchView }) {
  // Until the ball history is in, only the marks are known, not which over each belongs to.
  const groups =
    view.overs.length > 0 ? view.overs : [{ over: undefined, runs: undefined, balls: view.recent }];
  if (view.recent.length === 0) return null;
  return (
    <div
      className="-mx-1 mt-3 flex [scrollbar-width:none] flex-row-reverse overflow-x-auto px-1 py-1"
      role="group"
      aria-label="Latest balls, oldest first"
      tabIndex={0}
    >
      <ol className="mr-auto flex w-max divide-x-2 divide-current/60">
        {groups.map(({ over, runs, balls }, i) => (
          <li key={over ?? 'recent'} className="px-3 first:pl-0 last:pr-0">
            {over !== undefined && (
              <p
                className={`sticky left-0 mb-1.5 w-fit text-sm whitespace-nowrap ${i === groups.length - 1 ? 'font-bold' : ''}`}
              >
                Over {over}
                {runs !== undefined && ` · ${runs} ${runs === 1 ? 'run' : 'runs'}`}
              </p>
            )}
            <div className="flex gap-1.5">
              {balls.map((label, n) => (
                <BallMark key={n} label={label} className="ring-2 ring-white" />
              ))}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function Scoreboard({ view }: { view: MatchView }) {
  const { board, ink } = teamColours(view.batting?.id);
  const flip = useFlip(view.feed[0]);
  const event = flip && ballEvent(flip);
  const { score, bowler } = view;

  return (
    <section
      aria-label="Score"
      className="relative overflow-hidden rounded-2xl"
      style={{ background: board, color: ink }}
    >
      <div className="px-4 pt-3 pb-4">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="min-w-0 truncate text-base font-semibold">{view.batting?.name ?? 'Batting side'}</h2>
          <p className="shrink-0 text-sm font-medium">{view.innings === 1 ? '1st innings' : '2nd innings'}</p>
        </div>
        <div className="flex items-end justify-between gap-3">
          <p className="score-type text-[clamp(4.5rem,24vw,6rem)] leading-[0.95]">
            {score.runs}
            <span aria-hidden>/</span>
            <span className="sr-only"> for </span>
            {score.wickets}
          </p>
          <div className="pb-2 text-right">
            <p className="score-type text-3xl leading-none">
              {oversText(score.legalBalls)} <span className="text-base font-semibold">ov</span>
            </p>
            <p className="mt-1 text-sm font-medium">{chaseLine(view)}</p>
          </div>
        </div>

        <dl className="mt-3 space-y-1 border-t border-current/30 pt-3 text-[0.95rem]">
          {view.batters.map((batter, i) => (
            <div key={batter.name ?? i} className="flex justify-between gap-3">
              <dt className={batter.onStrike ? 'truncate font-bold' : 'truncate'}>
                {batter.name ?? 'New batter'}
                {batter.onStrike && (
                  <>
                    <span aria-hidden> *</span>
                    <span className="sr-only"> (on strike)</span>
                  </>
                )}
              </dt>
              <dd className="shrink-0">{batter.line ? `${batter.line.runs} (${batter.line.balls})` : '–'}</dd>
            </div>
          ))}
          {bowler && (
            <div className="flex justify-between gap-3 pt-1">
              <dt className="truncate">Bowling: {bowler.name}</dt>
              <dd className="shrink-0">
                {bowler.wickets}/{bowler.runs} ({oversText(bowler.legalBalls)})
              </dd>
            </div>
          )}
        </dl>

        <Timeline view={view} />
        {view.freeHit && (
          <p className="mt-3 inline-block rounded-full border-2 border-current px-3 py-1 text-sm font-bold">
            Free hit next ball
          </p>
        )}
      </div>

      {flip && event && (
        <div
          key={flip.seq}
          aria-hidden
          className={`board-flip absolute inset-0 grid place-content-center text-center text-white ${
            event === 'wicket' ? 'bg-wicket' : event === 'four' ? 'bg-four' : 'bg-six'
          }`}
        >
          <p className="score-type text-[clamp(5rem,30vw,6rem)] leading-none">{CALL[event]}</p>
          <p className="text-lg font-semibold">{flip.wicket?.playerOut ?? flip.batter}</p>
        </div>
      )}
    </section>
  );
}

/** Slides in once the full board has scrolled away; `inline` stands in for the board where it is hidden. */
export function CompactScore({
  view,
  visible,
  inline = false,
}: {
  view: MatchView;
  visible: boolean;
  inline?: boolean;
}) {
  const { board, ink } = teamColours(view.batting?.id);
  return (
    <div
      // The stand-in is the only score on screen, so screen readers get it; the sliding copy is a repeat.
      aria-hidden={!inline}
      className={
        inline
          ? 'shrink-0 rounded-xl lg:hidden'
          : `fixed inset-x-0 top-0 z-30 pt-[env(safe-area-inset-top)] shadow-md transition-transform duration-200 lg:hidden ${
              visible ? 'translate-y-0' : '-translate-y-full'
            }`
      }
      style={{ background: board, color: ink }}
    >
      <div className="mx-auto flex h-12 max-w-2xl items-center justify-between gap-3 px-4">
        <p className="score-type text-2xl">
          {view.batting?.short} {view.score.runs}/{view.score.wickets}
          <span className="ml-2 text-lg">({oversText(view.score.legalBalls)})</span>
        </p>
        <p className="truncate text-sm font-medium">{chaseLine(view)}</p>
      </div>
    </div>
  );
}
