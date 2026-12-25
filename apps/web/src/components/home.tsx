'use client';

import type { MatchSummary, ServerMessage } from '@krikbuzz/contracts';
import { CaretRightIcon } from '@phosphor-icons/react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { fetchMatches } from '@/lib/api';
import { loadMatchList, saveMatchList } from '@/lib/db';
import { oversText } from '@/lib/innings';
import { openSocket } from '@/lib/socket';
import { teamColours } from '@/lib/teams';
import { cn } from '@/lib/utils';
import { Settings } from './settings';

type Lobby = Extract<ServerMessage, { type: 'lobby' }>['matches'][number];

/** The match list from REST (names, who is batting), with scores kept current by the lobby socket. */
function useMatches() {
  const [matches, setMatches] = useState<MatchSummary[]>([]);
  const [lobby, setLobby] = useState<Record<string, Lobby>>({});
  const [failed, setFailed] = useState(false);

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
    const innings = new Map<string, number>();
    return openSocket({
      matchId: 'lobby',
      since: () => undefined,
      onStatus: (status) => {
        if (status === 'live') void refresh();
      },
      onMessage: (message) => {
        if (message.type !== 'lobby') return;
        setLobby(Object.fromEntries(message.matches.map((m) => [m.id, m])));
        // A new innings changes who bats, which only the match list says.
        const changed = message.matches.some((m) => innings.has(m.id) && innings.get(m.id) !== m.innings);
        message.matches.forEach((m) => innings.set(m.id, m.innings));
        if (changed) void refresh();
      },
    });
  }, [refresh]);

  return { matches, lobby, failed, refresh };
}

function MatchLink({
  match,
  live,
  featured,
}: {
  match: MatchSummary;
  live: Lobby | undefined;
  featured: boolean;
}) {
  const { state, teamA, teamB } = match;
  const innings = live?.innings ?? state?.innings ?? 1;
  const score = live?.score ?? state?.score;
  const status = live?.status ?? match.status;
  const first =
    state && (state.innings === 1 ? state.battingTeam.id : state.bowlingTeam.id) === teamB.id ? teamB : teamA;
  const batting = innings === 1 ? first : first.id === teamA.id ? teamB : teamA;
  const { board, ink } = teamColours(batting.id);
  const statusText = status === 'live' ? 'Live' : status === 'paused' ? 'Paused' : 'Innings break';

  return (
    <Link
      href={`/match/${match.id}`}
      className={cn('block overflow-hidden rounded-2xl', featured ? 'p-5' : 'p-4')}
      style={{ background: board, color: ink }}
    >
      <span className="flex items-center justify-between gap-3 text-sm font-semibold">
        <span>{statusText}</span>
        <CaretRightIcon className="size-5" aria-hidden />
      </span>
      <span className={cn('mt-1 block font-bold', featured ? 'text-xl' : 'text-base')}>
        {teamA.name} v {teamB.name}
      </span>
      {score && (
        <span className="mt-2 flex items-end justify-between gap-3">
          <span className={cn('score-type leading-none', featured ? 'text-7xl' : 'text-5xl')}>
            {score.runs}/{score.wickets}
          </span>
          <span className="pb-1 text-right text-sm font-medium">
            {batting.short} batting, {oversText(score.legalBalls)} ov
            {score.target !== undefined && <span className="block">Target {score.target}</span>}
          </span>
        </span>
      )}
    </Link>
  );
}

export function Home() {
  const { matches, lobby, failed, refresh } = useMatches();
  return (
    <>
      <header className="mx-auto flex max-w-3xl items-center justify-between gap-2 px-4 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <h1 className="score-type text-3xl">KrikBuzz Live</h1>
        <Settings />
      </header>
      <main className="mx-auto max-w-3xl px-3 pt-3 pb-10">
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
        {matches.length === 0 ? (
          !failed && (
            <div className="space-y-3" role="status" aria-label="Loading matches">
              <Skeleton className="h-48 rounded-2xl" />
              <Skeleton className="h-36 rounded-2xl" />
            </div>
          )
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2">
            {matches.map((match, i) => (
              <li key={match.id} className={i === 0 ? 'sm:col-span-2' : undefined}>
                <MatchLink match={match} live={lobby[match.id]} featured={i === 0} />
              </li>
            ))}
          </ul>
        )}
      </main>
    </>
  );
}
