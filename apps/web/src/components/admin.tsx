'use client';

import type { InjectKind, MatchSummary, SimulateRequest } from '@krikbuzz/contracts';
import { oversText } from '@krikbuzz/engine';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { SignIn } from '@/components/sign-in';
import { Button } from '@/components/ui/button';
import { ApiFailure, fetchMatches, simulate } from '@/lib/api';
import { setSession, useSession } from '@/lib/session';

const REFRESH_MS = 2000;
const SPEEDS = [500, 1000, 2500, 5000, 10_000];
/** The API keeps `demo` always live: no pause, and no slower than this. */
const DEMO_SLOWEST_MS = 3000;
const EVENTS: { kind: InjectKind; label: string }[] = [
  { kind: 'wicket', label: 'Wicket' },
  { kind: 'six', label: 'Six' },
  { kind: 'innings_end', label: 'End innings' },
];
const STATUS = { live: 'Live', paused: 'Paused', innings_break: 'Innings break' };

function useMatches() {
  const [matches, setMatches] = useState<MatchSummary[]>();
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      setMatches(await fetchMatches());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') void load();
    }, REFRESH_MS);
    return () => {
      clearInterval(timer);
    };
  }, [load]);
  return { matches, failed, load };
}

function Control({
  match,
  token,
  onChange,
}: {
  match: MatchSummary;
  token: string;
  onChange: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState({ text: '', bad: false });
  const demo = match.id === 'demo';
  const paused = match.status === 'paused';
  const { state } = match;

  const send = async (request: SimulateRequest, done: string) => {
    setBusy(true);
    setNote({ text: '', bad: false });
    try {
      const { fromSeq } = await simulate(match.id, token, request);
      setNote({ text: `${done} from ball ${fromSeq}.`, bad: false });
      await onChange();
    } catch (failure) {
      // An expired token: back to the sign-in form.
      if (failure instanceof ApiFailure && failure.status === 401) setSession(null);
      setNote({ text: failure instanceof Error ? failure.message : 'That did not work.', bad: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label={match.title} className="bg-card space-y-3 rounded-2xl border p-4">
      <div>
        <h2 className="text-base font-bold">{match.title}</h2>
        <p className="text-muted-foreground text-sm tabular-nums">
          {STATUS[match.status]} · a ball every {match.intervalMs / 1000} s
          {state &&
            ` · ${state.score.runs}/${state.score.wickets} after ${oversText(state.score.legalBalls)} overs`}
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button
          className="h-11"
          disabled={busy || (demo && !paused)}
          onClick={() => void send({ action: paused ? 'resume' : 'pause' }, paused ? 'Resumes' : 'Pauses')}
        >
          {paused ? 'Resume' : 'Pause'}
        </Button>
        <Button
          variant="destructive"
          className="h-11"
          disabled={busy}
          onClick={() => {
            if (window.confirm(`Restart ${match.title} from the first ball, for everyone watching?`)) {
              void send({ action: 'reset' }, 'Restarts');
            }
          }}
        >
          Reset
        </Button>
      </div>

      <div role="group" aria-label="Seconds between balls" className="space-y-1">
        <p className="text-sm font-medium">Seconds between balls</p>
        <div className="flex flex-wrap gap-2">
          {SPEEDS.map((ms) => (
            <Button
              key={ms}
              variant={ms === match.intervalMs ? 'secondary' : 'outline'}
              aria-pressed={ms === match.intervalMs}
              className="h-11 min-w-14"
              disabled={busy || (demo && ms > DEMO_SLOWEST_MS)}
              onClick={() => void send({ action: 'speed', intervalMs: ms }, 'New speed')}
            >
              {ms / 1000}
            </Button>
          ))}
        </div>
      </div>

      <div role="group" aria-label="Force the next event" className="space-y-1">
        <p className="text-sm font-medium">Force an event</p>
        <div className="flex flex-wrap gap-2">
          {EVENTS.map(({ kind, label }) => (
            <Button
              key={kind}
              variant="outline"
              className="h-11"
              disabled={busy}
              onClick={() => void send({ action: 'inject', kind }, label)}
            >
              {label}
            </Button>
          ))}
        </div>
      </div>

      {demo && (
        <p className="text-muted-foreground text-sm">
          The demo match stays live: it can&apos;t be paused or slowed past {DEMO_SLOWEST_MS / 1000} s.
        </p>
      )}
      <p role="status" className={note.bad ? 'text-destructive text-sm font-medium' : 'text-sm'}>
        {note.text}
      </p>
    </section>
  );
}

function Controls({ token }: { token: string }) {
  const { matches, failed, load } = useMatches();
  return (
    <>
      {failed && (
        <p role="status" className="bg-secondary rounded-xl px-3 py-2 text-sm font-medium">
          Can&apos;t reach the API.{matches && ' Showing the last answer.'}
        </p>
      )}
      {!matches && !failed && (
        <p role="status" className="text-muted-foreground text-sm">
          Loading
        </p>
      )}
      {matches?.map((match) => (
        <Control key={match.id} match={match} token={token} onChange={load} />
      ))}
    </>
  );
}

/** The API checks the role on every command; this page only decides what to show. */
export function Admin() {
  const session = useSession();
  return (
    <>
      <header className="mx-auto flex max-w-3xl items-center justify-between gap-2 px-4 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <h1 className="score-type text-3xl">Match control</h1>
        <Link href="/" className="inline-flex h-11 items-center text-sm underline">
          All matches
        </Link>
      </header>
      <main className="mx-auto max-w-3xl space-y-3 px-3 pt-3 pb-10">
        {!session && <SignIn loginOnly />}
        {session && session.user.role !== 'admin' && (
          <p className="text-sm">{session.user.email} is not an admin account.</p>
        )}
        {session?.user.role === 'admin' && <Controls token={session.token} />}
        {session && (
          <Button
            variant="link"
            className="h-11"
            onClick={() => {
              setSession(null);
            }}
          >
            Sign out
          </Button>
        )}
      </main>
    </>
  );
}
