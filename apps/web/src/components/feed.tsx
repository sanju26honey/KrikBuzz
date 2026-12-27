'use client';

import { type Ball, REACTION_EMOJIS, type ReactionCounts } from '@krikbuzz/contracts';
import { ArrowUpIcon } from '@phosphor-icons/react';
import { memo, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ballEvent, ballLabel } from '@/lib/innings';
import { cn } from '@/lib/utils';
import { BallMark } from './ball-mark';

const FIRST_PAGE = 60;

interface Over {
  key: string;
  innings: number;
  over: number;
  balls: Ball[];
}

function byOver(feed: readonly Ball[]): Over[] {
  const overs: Over[] = [];
  for (const ball of feed) {
    const key = `${ball.innings}-${ball.over}`;
    const last = overs.at(-1);
    if (last?.key === key) last.balls.push(ball);
    else overs.push({ key, innings: ball.innings, over: ball.over, balls: [ball] });
  }
  return overs;
}

const Row = memo(function Row({ ball, counts }: { ball: Ball; counts: ReactionCounts | undefined }) {
  const event = ballEvent(ball);
  return (
    <li
      className={cn(
        'flex gap-3 px-3 py-3',
        event === 'wicket' && 'bg-wicket/10',
        event && event !== 'wicket' && 'bg-accent',
      )}
    >
      <BallMark label={ballLabel(ball)} />
      <div className="min-w-0 flex-1">
        <p className={cn('leading-snug', event && 'font-semibold')}>{ball.commentary}</p>
        <p className="text-muted-foreground mt-0.5 text-sm">
          {ball.over - 1}.{ball.ball}
          {ball.freeHit ? ', free hit' : ''}
          {counts &&
            REACTION_EMOJIS.filter((emoji) => counts[emoji] > 0).map((emoji) => (
              <span key={emoji} className="ml-3 tabular-nums">
                {emoji} {counts[emoji]}
              </span>
            ))}
        </p>
      </div>
    </li>
  );
});

/**
 * Newest first. Once the reader scrolls into it, the list holds still and counts what arrived instead of
 * pushing their place down the page.
 */
export function Feed({ feed, reactions }: { feed: Ball[]; reactions: Record<number, ReactionCounts> }) {
  const top = useRef<HTMLDivElement>(null);
  const [heldAt, setHeldAt] = useState<number>();
  const [limit, setLimit] = useState(FIRST_PAGE);
  const newest = useRef<number>(undefined);

  useEffect(() => {
    newest.current = feed[0]?.seq;
  }, [feed]);

  useEffect(() => {
    const onScroll = () => {
      const node = top.current;
      // Hidden behind another tab: nothing is being read, so nothing needs holding.
      if (!node?.offsetParent) {
        setHeldAt(undefined);
        return;
      }
      const scrolledPast = node.getBoundingClientRect().top < 0;
      setHeldAt((held) => (scrolledPast ? (held ?? newest.current) : undefined));
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, []);

  const shown = heldAt === undefined ? feed : feed.filter((b) => b.seq <= heldAt);
  const waiting = feed.length - shown.length;

  return (
    <div>
      <div ref={top} className="scroll-mt-16" />
      <h2 className="sr-only">Ball by ball</h2>
      {waiting > 0 && (
        <div className="sticky top-16 z-20 flex h-0 justify-center">
          <Button
            className="h-11 rounded-full px-5 shadow-lg"
            onClick={() => {
              setHeldAt(undefined);
              top.current?.scrollIntoView();
            }}
          >
            <ArrowUpIcon /> {waiting} new {waiting === 1 ? 'ball' : 'balls'}
          </Button>
        </div>
      )}
      {feed.length === 0 && (
        <p className="text-muted-foreground py-8 text-center">Waiting for the first ball.</p>
      )}
      <div className="space-y-4">
        {byOver(shown.slice(0, limit)).map(({ key, innings, over, balls }) => (
          <section key={key} aria-label={`Innings ${innings}, over ${over}`}>
            <h3 className="flex justify-between gap-3 px-1 pb-1.5 font-semibold">
              <span>
                Over {over}
                <span className="text-muted-foreground font-normal">, innings {innings}</span>
              </span>
              <span>
                {balls[0]?.score.runs}/{balls[0]?.score.wickets}
              </span>
            </h3>
            <ol className="bg-card divide-y overflow-hidden rounded-xl border">
              {balls.map((ball) => (
                <Row key={ball.seq} ball={ball} counts={reactions[ball.seq]} />
              ))}
            </ol>
          </section>
        ))}
      </div>
      {shown.length > limit && (
        <Button
          variant="outline"
          className="mt-4 h-11 w-full"
          onClick={() => {
            setLimit((n) => n + FIRST_PAGE);
          }}
        >
          Show earlier balls
        </Button>
      )}
    </div>
  );
}
