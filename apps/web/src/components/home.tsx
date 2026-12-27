'use client';

import type { MatchSummary, ServerMessage } from '@krikbuzz/contracts';
import {
  BellRingingIcon,
  CaretRightIcon,
  ChatCircleIcon,
  QuestionIcon,
  TargetIcon,
} from '@phosphor-icons/react';
import Link from 'next/link';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { fetchMatches } from '@/lib/api';
import { loadMatchList, saveMatchList } from '@/lib/db';
import { oversText } from '@/lib/innings';
import { openSocket } from '@/lib/socket';
import { teamColours } from '@/lib/teams';
import { cn } from '@/lib/utils';
import { Failover } from './failover';
import { Film } from './film';
import { Settings } from './settings';

type Lobby = Extract<ServerMessage, { type: 'lobby' }>['matches'][number];
/** The last boundary or wicket of a match; `ball` restarts the flip when the next one arrives. */
type Flip = { word: 'FOUR' | 'SIX' | 'OUT'; key: string };

/** What the one ball between two lobby messages did, when there was exactly one. */
function flipFor(before: Lobby, after: Lobby): Flip | undefined {
  const { runs, wickets, legalBalls } = after.score;
  const balls = legalBalls - before.score.legalBalls;
  if (before.innings !== after.innings || balls < 0 || balls > 1) return;
  const key = `${legalBalls}-${runs}-${wickets}`;
  // A wicket can fall on a wide or a no-ball, which adds no legal ball.
  if (wickets > before.score.wickets) return { word: 'OUT', key };
  if (balls !== 1) return;
  if (runs - before.score.runs === 4) return { word: 'FOUR', key };
  if (runs - before.score.runs === 6) return { word: 'SIX', key };
}

/** The match list from REST (names, who is batting), with scores kept current by the lobby socket. */
function useMatches() {
  const [matches, setMatches] = useState<MatchSummary[]>([]);
  const [lobby, setLobby] = useState<Record<string, Lobby>>({});
  const [failed, setFailed] = useState(false);
  const [stale, setStale] = useState(false);
  const [flips, setFlips] = useState<Record<string, Flip>>({});

  const refresh = useCallback(async () => {
    try {
      const fresh = await fetchMatches();
      setMatches(fresh);
      setFailed(false);
      void saveMatchList(fresh);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void loadMatchList().then((saved) => {
      setMatches((now) => (now.length ? now : saved));
    });
    void refresh();
    const seen = new Map<string, Lobby>();
    return openSocket({
      matchId: 'lobby',
      since: () => undefined,
      onStatus: (status) => {
        setStale(status === 'offline' || status === 'reconnecting');
        if (status === 'live') void refresh();
      },
      onMessage: (message) => {
        if (message.type !== 'lobby') return;
        setLobby(Object.fromEntries(message.matches.map((m) => [m.id, m])));
        // A new innings, or a reset (the ball count falls), changes who bats; only the match list says who.
        const changed = message.matches.some((m) => {
          const before = seen.get(m.id);
          return before && (before.innings !== m.innings || m.score.legalBalls < before.score.legalBalls);
        });
        const landed = message.matches.flatMap((m) => {
          const before = seen.get(m.id);
          const flip = before && flipFor(before, m);
          return flip ? [[m.id, flip] as const] : [];
        });
        if (landed.length) setFlips((now) => ({ ...now, ...Object.fromEntries(landed) }));
        message.matches.forEach((m) => seen.set(m.id, m));
        if (changed) void refresh();
      },
    });
  }, [refresh]);

  return { matches, lobby, flips, failed, stale, refresh };
}

function MatchLink({
  match,
  live,
  flip,
  stale,
}: {
  match: MatchSummary;
  live: Lobby | undefined;
  flip: Flip | undefined;
  stale: boolean;
}) {
  const { state, teamA, teamB } = match;
  const innings = live?.innings ?? state?.innings ?? 1;
  const score = live?.score ?? state?.score;
  const status = live?.status ?? match.status;
  const first =
    state && (state.innings === 1 ? state.battingTeam.id : state.bowlingTeam.id) === teamB.id ? teamB : teamA;
  const batting = innings === 1 ? first : first.id === teamA.id ? teamB : teamA;
  const { board, ink } = teamColours(batting.id);
  const statusText = stale
    ? 'Last seen'
    : status === 'live'
      ? 'Live'
      : status === 'paused'
        ? 'Paused'
        : 'Innings break';

  return (
    <Link
      href={`/match/${match.id}`}
      className="relative flex h-full flex-col justify-center overflow-hidden rounded-[1.25rem] px-5 py-3 shadow-lg shadow-slate-900/10 transition duration-200 ease-out hover:-translate-y-0.5 hover:shadow-xl focus-visible:-outline-offset-4 focus-visible:outline-white"
      style={{ background: board, color: ink }}
    >
      <span className="flex items-center justify-between gap-3 text-sm font-semibold">
        <span className="flex items-center gap-2">
          {statusText === 'Live' && <span className="size-2 rounded-full bg-current" aria-hidden />}
          {statusText}
        </span>
        <CaretRightIcon className="size-5" aria-hidden />
      </span>
      <span className="block text-base leading-snug font-bold">
        {teamA.name} v {teamB.name}
      </span>
      {score && (
        <span className="mt-1 flex items-end justify-between gap-3">
          <span className="score-type text-5xl leading-none xl:text-6xl">
            {score.runs}/{score.wickets}
          </span>
          <span className="pb-0.5 text-right text-sm font-medium">
            {batting.short} batting, {oversText(score.legalBalls)} ov
            {score.target !== undefined && <span className="block">Target {score.target}</span>}
          </span>
        </span>
      )}
      {flip && (
        <span
          key={flip.key}
          aria-hidden
          className={cn(
            'board-flip score-type absolute inset-0 grid place-items-center text-6xl text-white motion-reduce:hidden',
            flip.word === 'OUT' ? 'bg-wicket' : flip.word === 'SIX' ? 'bg-six' : 'bg-four',
          )}
        >
          {flip.word}
        </span>
      )}
    </Link>
  );
}

const NAV =
  'text-muted-foreground hover:bg-accent hover:text-foreground inline-flex h-11 items-center rounded-lg px-3 text-sm font-semibold';

const STANDALONE = '(display-mode: standalone)';

/** The `installed:` styles do the hiding; this only hands the installed app back its dark theme. */
const useInstalled = () =>
  useSyncExternalStore(
    (changed) => {
      const query = matchMedia(STANDALONE);
      query.addEventListener('change', changed);
      return () => {
        query.removeEventListener('change', changed);
      };
    },
    () => matchMedia(STANDALONE).matches,
    () => false,
  );

const EXTRAS = [
  {
    tab: 'predict',
    Icon: TargetIcon,
    name: 'Predict',
    text: 'Call the runs in an over before it starts. A right pick earns 10 points, the range next to it 3.',
  },
  { tab: 'chat', Icon: ChatCircleIcon, name: 'Chat', text: 'Talk the match through with other fans.' },
  { tab: 'ask', Icon: QuestionIcon, name: 'Ask', text: 'Ask about the match, typed or spoken.' },
  {
    tab: 'live',
    Icon: BellRingingIcon,
    name: 'Take it with you',
    text: 'Add it to your Home Screen from the browser menu. A saved scorecard opens with no signal, and alerts tell you about wickets.',
  },
];

export function Home() {
  const { matches, lobby, flips, failed, stale, refresh } = useMatches();
  const installed = useInstalled();
  const featured = `/match/${matches[0]?.id ?? 'demo'}`;

  return (
    <div className="bg-background text-foreground min-h-dvh" data-light={installed ? undefined : ''}>
      <header className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 pt-[max(0.5rem,env(safe-area-inset-top))] sm:px-6">
        <p className="score-type installed:hidden flex h-11 items-center text-2xl">KrikBuzz Live</p>
        <h1 className="score-type installed:block hidden text-3xl">KrikBuzz Live</h1>
        <nav aria-label="Site" className="flex items-center gap-1">
          <Link href="/status" className={NAV}>
            Server status
          </Link>
          <Link href="/admin" className={NAV}>
            Admin
          </Link>
          <span className="installed:inline hidden">
            <Settings />
          </span>
        </nav>
      </header>

      <main className="mx-auto max-w-6xl px-3 pb-6 sm:px-6">
        <div className="installed:hidden flex flex-col gap-4 px-1 pt-4 pb-5 sm:px-0 lg:flex-row lg:items-end lg:justify-between lg:gap-10 lg:pt-8 lg:pb-7">
          <div>
            <h1 className="score-type text-[2.75rem] leading-[0.92] text-balance sm:text-6xl lg:text-7xl">
              Six? Out? <span className="text-primary">KrikBuzz Live saw it.</span>
            </h1>
            <p className="text-muted-foreground mt-3 max-w-[52ch] text-base text-pretty lg:text-lg">
              Ball-by-ball cricket that stays live when a server stops. No sign-up to watch.
            </p>
          </div>
          <Button asChild className="h-12 shrink-0 rounded-xl px-6 text-base max-lg:w-full">
            <Link href={featured}>
              Open the live match
              <CaretRightIcon aria-hidden />
            </Link>
          </Button>
        </div>

        {stale && !failed && (
          <p role="status" className="bg-secondary mb-3 rounded-xl px-3 py-2 text-sm font-medium">
            Reconnecting. These scores may be out of date.
          </p>
        )}
        {failed && (
          <div className="bg-secondary mb-3 flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-sm">
            <p>
              Can&apos;t reach the match server.
              {matches.length > 0 && ' Showing the last saved scores.'}
            </p>
            <Button variant="outline" className="h-11" onClick={() => void refresh()}>
              Try again
            </Button>
          </div>
        )}

        {/* The film is the screen, the live matches are the boards beside it. */}
        <div
          className={cn(
            'grid gap-3',
            // With nothing to show and no server, the film has the wall to itself.
            !(failed && matches.length === 0) &&
              'installed:grid-cols-1 lg:grid-cols-[minmax(0,2.1fr)_minmax(0,1fr)]',
          )}
        >
          <div className="installed:hidden bg-card self-start overflow-hidden rounded-[1.25rem] border shadow-lg shadow-slate-900/5 lg:self-stretch">
            <Film />
          </div>
          {matches.length > 0 ? (
            <ul aria-label="Matches" className="flex flex-col gap-3">
              {matches.map((match) => (
                <li key={match.id} className="min-h-28 flex-1">
                  <MatchLink
                    match={match}
                    live={lobby[match.id]}
                    flip={flips[match.id]}
                    stale={stale || failed}
                  />
                </li>
              ))}
            </ul>
          ) : (
            !failed && (
              <div className="flex flex-col gap-3" role="status" aria-label="Loading matches">
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} className="bg-muted min-h-28 flex-1 rounded-[1.25rem]" />
                ))}
              </div>
            )
          )}
        </div>

        <div className="installed:hidden space-y-20 px-1 pt-20 pb-4 sm:px-0">
          <Failover />

          <section aria-labelledby="extras" className="grid gap-6 lg:grid-cols-2 lg:gap-12">
            <h2 id="extras" className="score-type text-4xl text-balance sm:text-5xl">
              More to do between balls.
            </h2>
            <ul className="divide-y border-y">
              {EXTRAS.map(({ tab, Icon, name, text }) => (
                <li key={name}>
                  <Link
                    href={`${featured}?tab=${tab}`}
                    className="hover:bg-accent flex items-center gap-4 px-2 py-4"
                  >
                    <Icon className="text-primary size-7 shrink-0" aria-hidden />
                    <span className="flex-1">
                      <span className="block font-bold">{name}</span>
                      <span className="text-muted-foreground block text-sm">{text}</span>
                    </span>
                    <CaretRightIcon className="size-5 shrink-0" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          </section>

          <section className="bg-primary text-primary-foreground flex flex-wrap items-center justify-between gap-5 rounded-3xl p-6 sm:p-10">
            <h2 className="score-type text-4xl sm:text-5xl">The match is still going.</h2>
            <Button
              asChild
              className="bg-card text-foreground hover:bg-card/90 h-12 rounded-xl px-6 text-base"
            >
              <Link href={featured}>Open the live match</Link>
            </Button>
          </section>
        </div>
      </main>

      <footer className="installed:hidden text-muted-foreground mx-auto flex max-w-6xl flex-wrap justify-between gap-2 px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] text-sm sm:px-6">
        <p>
          Built by Sanju (
          <a href="https://sanju26.in" className="underline">
            sanju26.in
          </a>
          )
        </p>
      </footer>
    </div>
  );
}
