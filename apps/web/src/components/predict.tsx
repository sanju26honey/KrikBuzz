'use client';

import {
  type Ball,
  type LeaderboardResponse,
  type LeaderboardScope,
  type MyPredictionsResponse,
  type Prediction,
  PREDICTION_BUCKETS,
  type PredictionBucket,
} from '@krikbuzz/contracts';
import { CheckCircleIcon, CircleNotchIcon } from '@phosphor-icons/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ApiFailure, fetchLeaderboard, fetchMyPredictions, sendPrediction } from '@/lib/api';
import { loadLeaderboard, saveLeaderboard } from '@/lib/db';
import type { LiveState } from '@/lib/live-match';
import { currentOver, lockSeconds, type OverChoice, openOvers, overKey } from '@/lib/predict';
import { setSession, useSession } from '@/lib/session';
import { useWhileVisible } from '@/lib/use-while-visible';
import { SignIn } from './sign-in';

/** Every match ticks at this pace unless an admin changes it; the countdown is only a guide. */
const INTERVAL_MS = 2500;

const label = ({ innings, over }: OverChoice) => `Innings ${innings}, over ${over}`;
const value = ({ innings, over }: OverChoice) => `${innings}-${over}`;

const STATUS: Record<Prediction['status'], string> = {
  open: 'Open',
  locked: 'Locked',
  won: 'Won',
  lost: 'Missed',
  void: 'Over not completed',
};

/** `refresh` is undefined until the section has been on screen. */
function Picks({ matchId, state, refresh }: { matchId: string; state: LiveState; refresh?: string }) {
  const session = useSession();
  const last = state.balls.at(-1);
  const open = openOvers(last);
  const current = currentOver(state.balls);
  const [chosen, setChosen] = useState('');
  const [mine, setMine] = useState<MyPredictionsResponse>();
  const picks = mine?.predictions ?? [];
  /** Only the newest request may set the list; an older one can answer last. */
  const asked = useRef(0);
  /** The pick on its way to the server, shown as chosen straight away. */
  const [sending, setSending] = useState<{ key: string; bucket: PredictionBucket }>();
  /** Picks are sent one after another, so the last tap is the one that stays. */
  const queue = useRef(Promise.resolve());
  const taps = useRef(0);
  const [error, setError] = useState('');
  /** Kept apart from `error`: a list that did not load is not a pick that was not saved. */
  const [loadFailed, setLoadFailed] = useState(false);
  const token = session?.token;
  const offline = state.connection === 'offline';
  // A chosen over that has since started falls back to the next one.
  const target = open.find((o) => value(o) === chosen) ?? open[0];

  const fail = useCallback((failure: unknown) => {
    if (failure instanceof ApiFailure && failure.status === 401) setSession(null);
    else setError(failure instanceof ApiFailure ? failure.message : 'No connection. Try again.');
  }, []);

  const load = useCallback(async () => {
    if (token === undefined) return;
    const request = ++asked.current;
    try {
      const answer = await fetchMyPredictions(matchId, token);
      if (request !== asked.current) return;
      setMine(answer);
      setLoadFailed(false);
    } catch (failure) {
      if (failure instanceof ApiFailure && failure.status === 401) setSession(null);
      else if (request === asked.current) setLoadFailed(true);
    }
  }, [matchId, token]);

  useEffect(() => {
    if (refresh !== undefined) void load();
  }, [load, refresh]);

  if (!session) return <SignIn offline={offline} />;

  const picked = picks.find(
    (p) => p.editionId === mine?.editionId && p.innings === target?.innings && p.over === target.over,
  );
  const chosenBucket = target && sending?.key === value(target) ? sending.bucket : picked?.bucket;
  const saving = target !== undefined && sending?.key === value(target);
  const pick = (bucket: PredictionBucket) => {
    if (!target) return;
    const turn = ++taps.current;
    setSending({ key: value(target), bucket });
    setError('');
    queue.current = queue.current.then(async () => {
      try {
        const { prediction } = await sendPrediction(matchId, session.token, { ...target, bucket });
        // Any list still on its way was asked before this pick existed.
        asked.current++;
        setMine((held) => ({
          editionId: prediction.editionId,
          predictions: [
            ...(held?.predictions ?? []).filter((p) => overKey(p) !== overKey(prediction)),
            prediction,
          ],
        }));
        void load();
      } catch (failure) {
        fail(failure);
      } finally {
        if (turn === taps.current) setSending(undefined);
      }
    });
  };

  return (
    <>
      <section className="bg-card space-y-3 rounded-xl border p-3">
        <h2 className="text-lg font-bold">Predict the runs in an over</h2>
        <p className="text-muted-foreground text-sm">
          Tap a range before the over starts. A right pick earns 10 points, the range next to it 3.
        </p>
        {current && (
          <p className="bg-secondary rounded-lg px-3 py-2 font-semibold">
            Over {current.over} now: {current.runs} {current.runs === 1 ? 'run' : 'runs'} from {current.balls}{' '}
            {current.balls === 1 ? 'ball' : 'balls'}
          </p>
        )}
        {target ? (
          <>
            <label className="block space-y-1 text-sm font-medium">
              <span>Over to predict</span>
              <select
                className="bg-background border-input h-11 w-full rounded-lg border px-3 text-base"
                value={value(target)}
                onChange={(e) => {
                  setChosen(e.target.value);
                  setError('');
                }}
              >
                {open.map((o) => (
                  <option key={value(o)} value={value(o)}>
                    {label(o)}
                  </option>
                ))}
              </select>
            </label>
            {target === open[0] && (
              <p className="text-muted-foreground text-sm">
                Locks in about {lockSeconds(last, INTERVAL_MS)} s.
              </p>
            )}
            <div className="grid grid-cols-3 gap-2">
              {PREDICTION_BUCKETS.map((bucket) => (
                <Button
                  key={bucket}
                  variant={chosenBucket === bucket ? 'default' : 'outline'}
                  aria-pressed={chosenBucket === bucket}
                  aria-label={`${bucket} runs`}
                  className="h-16 flex-col gap-0 border-2"
                  disabled={offline}
                  onClick={() => {
                    pick(bucket);
                  }}
                >
                  <span className="score-type text-2xl leading-none">{bucket}</span>
                  <span className="text-xs">runs</span>
                </Button>
              ))}
            </div>
            <p role="status" className="flex min-h-11 items-center gap-2 text-sm font-semibold">
              {offline ? (
                'Picking needs a connection.'
              ) : saving ? (
                <>
                  <CircleNotchIcon className="size-5 shrink-0 animate-spin" aria-hidden />
                  Saving {chosenBucket} runs for over {target.over}.
                </>
              ) : chosenBucket ? (
                <>
                  <CheckCircleIcon className="text-primary size-5 shrink-0" weight="fill" aria-hidden />
                  Saved: {chosenBucket} runs in over {target.over}. Tap another to change it.
                </>
              ) : (
                `No pick yet for over ${target.over}.`
              )}
            </p>
          </>
        ) : (
          <p className="text-muted-foreground">The next match starts in a moment.</p>
        )}
        {error && (
          <p role="alert" className="text-destructive text-sm font-medium">
            Not saved. {error}
          </p>
        )}
        {loadFailed && !offline && (
          <p role="alert" className="text-destructive text-sm font-medium">
            Couldn&apos;t load your picks. Trying again after the next over.
          </p>
        )}
      </section>

      {picks.length > 0 && (
        <section className="bg-card rounded-xl border px-3 py-3">
          <h2 className="text-lg font-bold">Your picks</h2>
          <ul>
            {picks.toReversed().map((p) => {
              const crowd = state.crowd[overKey(p)];
              return (
                <li key={overKey(p)} className="border-b py-2 last:border-b-0">
                  <div className="flex justify-between gap-3">
                    <span>
                      {p.editionId === mine?.editionId ? '' : 'Last match, '}
                      {label(p)}: <b>{p.bucket}</b>
                    </span>
                    <span className="shrink-0 font-semibold">
                      {STATUS[p.status]}
                      {p.points ? ` +${p.points}` : ''}
                    </span>
                  </div>
                  {crowd && (
                    <p className="text-muted-foreground text-sm">
                      Crowd:{' '}
                      {PREDICTION_BUCKETS.map((b) => `${b} ${Math.round((crowd[b] ?? 0) * 100)}%`).join(', ')}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <Button
        variant="link"
        className="h-11 w-full"
        onClick={() => {
          setSession(null);
        }}
      >
        Sign out {session.user.name}
      </Button>
    </>
  );
}

const SCOPES: [LeaderboardScope, string][] = [
  ['match', 'This match'],
  ['week', 'This week'],
];

function Leaderboard({ matchId, refresh }: { matchId: string; refresh?: string }) {
  const session = useSession();
  const [scope, setScope] = useState<LeaderboardScope>('match');
  const [board, setBoard] = useState<LeaderboardResponse>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (refresh === undefined) return;
    const gone = new AbortController();
    void (async () => {
      const saved = await loadLeaderboard(matchId, scope);
      if (!gone.signal.aborted && saved) setBoard(saved);
      try {
        const fresh = await fetchLeaderboard(matchId, scope);
        if (!gone.signal.aborted) {
          setBoard(fresh);
          setFailed(false);
        }
        await saveLeaderboard(matchId, fresh);
      } catch {
        // Offline: the saved board stays.
        if (!gone.signal.aborted) setFailed(true);
      }
    })();
    return () => {
      gone.abort();
    };
  }, [matchId, scope, refresh]);

  const entries = board?.scope === scope ? board.entries : undefined;

  return (
    <section className="bg-card rounded-xl border px-3 py-3">
      <h2 className="text-lg font-bold">Leaderboard</h2>
      <div className="my-2 grid grid-cols-2 gap-2">
        {SCOPES.map(([key, name]) => (
          <Button
            key={key}
            variant={scope === key ? 'secondary' : 'ghost'}
            aria-pressed={scope === key}
            className="h-11"
            onClick={() => {
              setScope(key);
            }}
          >
            {name}
          </Button>
        ))}
      </div>
      {entries === undefined ? (
        <p className="text-muted-foreground py-4 text-center">
          {failed ? "Couldn't load the leaderboard. Trying again after the next over." : 'Loading.'}
        </p>
      ) : entries.length === 0 ? (
        <p className="text-muted-foreground py-4 text-center">No points yet.</p>
      ) : (
        <ol>
          {entries.map((e) => (
            <li
              key={e.userId}
              className={`flex items-baseline gap-3 border-b py-2 last:border-b-0 ${
                e.userId === session?.user.id ? 'font-bold' : ''
              }`}
            >
              <span className="score-type w-8 shrink-0">{e.rank}</span>
              <span className="min-w-0 flex-1 truncate">{e.name}</span>
              <span className="score-type shrink-0">{e.points} pts</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export function Predict({ state }: { state: LiveState }) {
  const session = useSession();
  const last: Ball | undefined = state.balls.at(-1);
  // Changes when an over starts or finishes, or the API announces a new board.
  const [ref, refresh] = useWhileVisible(
    `${last?.editionId}/${last?.innings}/${last?.over}/${last?.ball === 6}/${state.results}`,
  );
  return (
    <div ref={ref} className="space-y-4">
      {/* Keyed by user, so one fan's picks are never shown to the next. */}
      <Picks key={session?.user.id} matchId={state.matchId} state={state} refresh={refresh} />
      <Leaderboard matchId={state.matchId} refresh={refresh} />
    </div>
  );
}
