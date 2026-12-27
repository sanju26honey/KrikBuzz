'use client';

import type { Ball } from '@krikbuzz/contracts';
import {
  ArrowLeftIcon,
  BaseballIcon,
  ChatCircleIcon,
  ListNumbersIcon,
  QuestionIcon,
  TargetIcon,
  WifiSlashIcon,
} from '@phosphor-icons/react';
import Link from 'next/link';
import { type TouchEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { fetchSummaries } from '@/lib/api';
import { evictStale } from '@/lib/db';
import { ballEvent, oversText } from '@/lib/innings';
import { createLiveMatch, type LiveState } from '@/lib/live-match';
import { cn } from '@/lib/utils';
import { viewOf, type MatchView } from '@/lib/view';
import { Alerts } from './alerts';
import { Ask } from './ask';
import { Chat } from './chat';
import { Feed } from './feed';
import { Predict } from './predict';
import { ReactionBar } from './reactions';
import { CompactScore, Scoreboard } from './scoreboard';
import { Scorecard } from './scorecard';
import { Settings, useAnnounceAll } from './settings';
import { recentSummaries, SummaryCard } from './summaries';

const TABS = [
  { value: 'live', label: 'Live', Icon: BaseballIcon },
  { value: 'scorecard', label: 'Scorecard', Icon: ListNumbersIcon },
  { value: 'predict', label: 'Predict', Icon: TargetIcon },
  { value: 'chat', label: 'Chat', Icon: ChatCircleIcon },
  { value: 'ask', label: 'Ask', Icon: QuestionIcon },
] as const;
type Tab = (typeof TABS)[number]['value'];

function useLiveMatch(matchId: string) {
  const [match] = useState(() => createLiveMatch(matchId));
  useEffect(() => {
    void evictStale();
    // Absent over plain http, such as a phone on the LAN.
    if ('storage' in navigator) void navigator.storage.persist().catch(() => false);
    match.start();
    return match.stop;
  }, [match]);
  return {
    state: useStore(match.store),
    retry: match.retry,
    chat: match.chat,
    addSummaries: match.addSummaries,
    react: match.react,
  };
}

/** Speaks wickets, boundaries and over totals; every ball only if asked, as one lands every 2.5 s. */
function Announcer({ ball }: { ball: Ball | undefined }) {
  const all = useAnnounceAll();
  const [text, setText] = useState('');
  const [seen, setSeen] = useState(ball?.seq);
  if (ball && ball.seq !== seen) {
    setSeen(ball.seq);
    const overDone = ball.extraType === undefined && ball.ball === 6;
    if (seen !== undefined && (all || ballEvent(ball) || overDone)) {
      const { runs, wickets, legalBalls } = ball.score;
      setText(`${ball.commentary} ${runs} for ${wickets}, ${oversText(legalBalls)} overs.`);
    }
  }
  return (
    <p className="sr-only" aria-live="polite">
      {text}
    </p>
  );
}

function ConnectionNote({ state }: { state: LiveState }) {
  const { connection, updatedAt } = state;
  if (connection === 'live' || (connection === 'connecting' && updatedAt === null)) return null;
  const time = updatedAt === null ? null : new Date(updatedAt).toLocaleTimeString();
  return (
    <p
      role="status"
      className="bg-secondary flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-medium"
    >
      <WifiSlashIcon className="size-5 shrink-0" />
      {connection === 'offline' ? 'You are offline.' : 'Connecting.'}
      {time && ` Showing the score as of ${time}.`}
    </p>
  );
}

function StatusNote({ view }: { view: MatchView }) {
  if (view.status === 'live') return null;
  const text =
    view.status === 'paused'
      ? 'Play is paused.'
      : view.innings === 1
        ? `Innings break. ${view.bowling?.name ?? 'The chasing side'} need ${view.score.runs + 1} to win.`
        : 'Match over. The next one starts in a moment.';
  return (
    <p role="status" className="bg-secondary rounded-xl px-3 py-3 font-semibold">
      {text}
    </p>
  );
}

export function MatchScreen({ matchId }: { matchId: string }) {
  const { state, retry, chat, addSummaries, react } = useLiveMatch(matchId);
  const view = useMemo(() => viewOf(state), [state]);
  const [tab, setTab] = useState<Tab>('live');
  const [compact, setCompact] = useState(false);
  const boardEnd = useRef<HTMLDivElement>(null);
  const touch = useRef<{ x: number; y: number }>(undefined);
  const ready = view !== null;
  const title = state.teams ? `${state.teams.a.short} v ${state.teams.b.short}` : 'Match';
  const offline = state.connection === 'offline';
  // On a phone, chat is a screen of its own height: a scrolling list inside a scrolling page traps the finger.
  const chatting = tab === 'chat' && ready;

  // A notification opens the section it is about. Read after mounting: the page is built without a query.
  useEffect(() => {
    const asked = new URLSearchParams(window.location.search).get('tab');
    const found = TABS.find((t) => t.value === asked);
    if (found) setTab(found.value);
  }, []);

  useEffect(() => {
    document.title = `${title} | KrikBuzz Live`;
  }, [title]);

  // Opening a match, and each innings that ends while it is open, asks for the summaries (decision 18).
  const summaryKey = view && `${view.editionId}/${view.innings}/${view.status === 'innings_break'}`;
  useEffect(() => {
    if (summaryKey === null) return;
    void fetchSummaries(matchId).then(addSummaries, () => {
      // Offline or the API is waking: the next innings asks again.
    });
  }, [matchId, summaryKey, addSummaries]);
  const summaries = view ? recentSummaries(state.summaries, view.editionId) : [];
  // An innings break lasts one ball, so the summary stays up for the first two overs that follow.
  const [latest] = view && (view.status === 'innings_break' || view.score.legalBalls < 12) ? summaries : [];

  useEffect(() => {
    const node = boardEnd.current;
    if (!node) return;
    const observer = new IntersectionObserver(([entry]) => {
      setCompact(!!entry && !entry.isIntersecting && entry.boundingClientRect.top < 0);
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, [ready]);

  /** A section opens at its top, not at wherever the last one was scrolled to. */
  const show = (next: Tab) => {
    setTab(next);
    if (compact) boardEnd.current?.scrollIntoView();
  };

  const onTouchStart = (e: TouchEvent) => {
    const point = e.touches[0];
    touch.current = point && { x: point.clientX, y: point.clientY };
  };
  const onTouchEnd = (e: TouchEvent) => {
    const from = touch.current;
    const to = e.changedTouches[0];
    if (!from || !to) return;
    const dx = to.clientX - from.x;
    if (Math.abs(dx) <= 70 || Math.abs(dx) <= 2 * Math.abs(to.clientY - from.y)) return;
    const next = TABS[TABS.findIndex((t) => t.value === tab) + (dx < 0 ? 1 : -1)];
    if (next) show(next.value);
  };

  const panel = 'max-lg:data-[state=inactive]:hidden';

  return (
    <Tabs
      value={tab}
      onValueChange={(v) => {
        show(v as Tab);
      }}
      className={cn(
        'block',
        chatting && 'max-lg:flex max-lg:h-dvh max-lg:min-h-[28rem] max-lg:gap-0 max-lg:overflow-hidden',
      )}
    >
      <header className="mx-auto flex w-full max-w-6xl items-center gap-2 px-2 pt-[env(safe-area-inset-top)]">
        <Button asChild variant="ghost" size="icon" className="size-11">
          <Link href="/" aria-label="All matches">
            <ArrowLeftIcon className="size-6" />
          </Link>
        </Button>
        <h1 className="min-w-0 flex-1 truncate text-lg font-bold">{title}</h1>
        <Settings />
      </header>

      <main
        className={cn(
          'mx-auto w-full max-w-2xl space-y-3 px-3 pb-28 lg:max-w-6xl lg:pb-10',
          chatting &&
            'max-lg:flex max-lg:min-h-0 max-lg:flex-1 max-lg:flex-col max-lg:pb-[calc(5rem+env(safe-area-inset-bottom))]',
        )}
      >
        {state.connection === 'rejected' ? (
          <div className="py-16 text-center">
            <p className="mb-4 font-semibold">There is no match at this address.</p>
            <Button asChild className="h-11">
              <Link href="/">See all matches</Link>
            </Button>
          </div>
        ) : (
          <>
            <ConnectionNote state={state} />
            {view ? (
              <>
                <CompactScore view={view} visible={compact && !chatting} />
                {chatting && <CompactScore view={view} visible inline />}
                <div className={cn('lg:mx-auto lg:max-w-2xl', chatting && 'max-lg:hidden')}>
                  <Scoreboard view={view} />
                </div>
                <div ref={boardEnd} className="scroll-mt-14" />
                <StatusNote view={view} />
                <div className={cn('lg:mx-auto lg:max-w-2xl', chatting && 'max-lg:hidden')}>
                  <ReactionBar
                    ball={view.feed[0]}
                    reactions={state.reactions}
                    disabled={state.connection !== 'live'}
                    onReact={react}
                  />
                </div>
                <div className={cn('empty:hidden lg:mx-auto lg:max-w-2xl', chatting && 'max-lg:hidden')}>
                  <Alerts matchId={matchId} offline={offline} />
                </div>
                {state.historyFailed && (
                  <div className="bg-secondary flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-sm">
                    <p>Earlier balls didn&apos;t load, so some figures are missing.</p>
                    <Button variant="outline" className="h-11" onClick={retry}>
                      Try again
                    </Button>
                  </div>
                )}
                <Announcer ball={view.feed[0]} />
                <div
                  className={cn(
                    'lg:grid lg:grid-cols-2 lg:grid-rows-[auto_auto_auto_1fr] lg:items-start lg:gap-6',
                    chatting && 'max-lg:flex max-lg:min-h-0 max-lg:flex-1 max-lg:flex-col',
                  )}
                  onTouchStart={onTouchStart}
                  onTouchEnd={onTouchEnd}
                >
                  <TabsContent
                    forceMount
                    value="live"
                    className={cn(panel, 'lg:col-start-1 lg:row-span-4 lg:row-start-1')}
                  >
                    <div className="space-y-4">
                      {latest && <SummaryCard {...latest} />}
                      <Feed key={view.feed[0]?.editionId} feed={view.feed} reactions={state.reactions} />
                    </div>
                  </TabsContent>
                  <TabsContent
                    forceMount
                    value="scorecard"
                    className={cn(panel, 'lg:col-start-2 lg:row-start-4')}
                  >
                    <div className="space-y-4">
                      <Scorecard innings={view.scorecard} />
                      {summaries.map((one) => (
                        <SummaryCard key={`${one.summary.editionId}/${one.summary.innings}`} {...one} />
                      ))}
                    </div>
                  </TabsContent>
                  <TabsContent
                    forceMount
                    value="predict"
                    className={cn(panel, 'lg:col-start-2 lg:row-start-1')}
                  >
                    <Predict state={state} />
                  </TabsContent>
                  <TabsContent
                    forceMount
                    value="chat"
                    className={cn(
                      panel,
                      'max-lg:flex max-lg:min-h-0 max-lg:flex-col lg:col-start-2 lg:row-start-2',
                    )}
                  >
                    <Chat state={state} actions={chat} />
                  </TabsContent>
                  <TabsContent forceMount value="ask" className={cn(panel, 'lg:col-start-2 lg:row-start-3')}>
                    <Ask matchId={matchId} view={view} offline={offline} />
                  </TabsContent>
                </div>
              </>
            ) : offline ? (
              <p className="py-16 text-center font-semibold">
                This match isn&apos;t saved on this device yet. It will load when you are back online.
              </p>
            ) : (
              <div className="space-y-3" role="status" aria-label="Loading the match">
                <Skeleton className="h-64 rounded-2xl" />
                <Skeleton className="h-20 rounded-xl" />
                <Skeleton className="h-20 rounded-xl" />
              </div>
            )}
          </>
        )}
      </main>

      <nav
        aria-label="Match sections"
        className="bg-card fixed inset-x-0 bottom-0 z-30 border-t pb-[env(safe-area-inset-bottom)] lg:hidden"
      >
        <TabsList className="mx-auto grid h-auto! w-full max-w-2xl grid-cols-5 gap-1 bg-transparent p-2">
          {TABS.map(({ value, label, Icon }) => (
            <TabsTrigger
              key={value}
              value={value}
              className="data-[state=active]:bg-primary data-[state=active]:text-primary-foreground text-muted-foreground dark:data-[state=active]:bg-primary dark:data-[state=active]:text-primary-foreground h-14 flex-col gap-0.5 rounded-xl text-sm"
            >
              <Icon className="size-6" weight={tab === value ? 'fill' : 'regular'} />
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
      </nav>
    </Tabs>
  );
}
