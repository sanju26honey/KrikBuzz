'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { BallMark } from './ball-mark';
import { useStatus } from './status';

const BEFORE = ['1', '4', '0'];
const AFTER = ['6', 'W', '2'];

/** True while at least `threshold` of the node is on screen. */
function useOnScreen<T extends Element>(threshold = 0) {
  const ref = useRef<T>(null);
  const [onScreen, setOnScreen] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        setOnScreen((entry?.isIntersecting ?? false) && (entry?.intersectionRatio ?? 0) >= threshold);
      },
      { threshold },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, [threshold]);
  return [ref, onScreen] as const;
}

/** One hub's half of the over, built like a match board. */
function Run({
  hub,
  balls,
  tone,
  takesOver,
}: {
  hub: string;
  balls: string[];
  tone: string;
  takesOver?: boolean;
}) {
  return (
    <li className={cn('relative overflow-hidden rounded-[1.25rem] p-4 text-white', tone)}>
      <p className="text-sm font-semibold">{hub}</p>
      <div className="mt-3 flex gap-2">
        {balls.map((label) => (
          <BallMark key={label} label={label} className="size-11 text-xl ring-2 ring-white" />
        ))}
      </div>
      {takesOver && (
        <span
          aria-hidden
          className="board-flip score-type bg-six absolute inset-0 grid place-items-center text-4xl motion-reduce:hidden"
        >
          Hub b takes over
        </span>
      )}
    </li>
  );
}

export function Failover() {
  // The hubs are only asked about when a fan is looking; the hand-over waits until both slats are in view.
  const [ref, onScreen] = useOnScreen<HTMLDivElement>();
  const [slats, slatsInView] = useOnScreen<HTMLOListElement>(0.8);
  const { status: answer, failed } = useStatus(onScreen);
  const hubs = answer?.hubs;
  // Set on the first look and kept, so the hand-over flips once.
  const [seen, setSeen] = useState(false);
  if (slatsInView && !seen) setSeen(true);
  return (
    <section aria-labelledby="failover" className="grid gap-8 lg:grid-cols-2 lg:gap-12">
      <div>
        <h2 id="failover" className="score-type text-4xl text-balance sm:text-5xl">
          A server stops. You miss no ball.
        </h2>
        <p className="text-muted-foreground mt-4 max-w-[60ch] text-lg">
          Two hubs carry the matches. Every ball is numbered, so when one hub goes away your phone joins the
          other, asks for everything since the last ball it saw, and gets it in order.
        </p>
      </div>
      <div ref={ref}>
        <p className="mb-2 text-sm font-semibold">For example, if hub a stops mid-over:</p>
        <ol
          ref={slats}
          className="bg-primary grid gap-1 rounded-3xl p-1 sm:grid-cols-2"
          aria-label="One over, two hubs"
        >
          <Run hub="Hub a sends these, then stops" balls={BEFORE} tone="bg-[#0b6170]" />
          <Run hub="Hub b sends the rest" balls={AFTER} tone="bg-[#4b2e83]" takesOver={seen} />
        </ol>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-sm">
          <ul className="flex flex-wrap gap-x-5 gap-y-1" aria-label="Hubs right now">
            {!failed &&
              hubs?.map(({ name, status }) => (
                <li key={name} className="flex items-center gap-2 font-medium">
                  <span
                    className={cn('size-2.5 rounded-full', status ? 'bg-six' : 'bg-wicket')}
                    aria-hidden
                  />
                  Hub {name} {status ? `up now, ${status.connections} connected` : 'not answering'}
                </li>
              ))}
            {(failed || !hubs) && (
              <li className="text-muted-foreground">
                {failed ? "Can't reach the server just now." : 'Checking the hubs'}
              </li>
            )}
          </ul>
          <Link href="/status" className="text-primary inline-flex h-11 items-center font-semibold underline">
            Server status
          </Link>
        </div>
      </div>
    </section>
  );
}
