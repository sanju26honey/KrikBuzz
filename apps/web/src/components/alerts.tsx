'use client';

import { BellRingingIcon } from '@phosphor-icons/react';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { ApiFailure } from '@/lib/api';
import { alertsUntil, Blocked, pushSupport, type Support, turnOff, turnOn } from '@/lib/push';
import { useSession } from '@/lib/session';

/** Where "tap to keep alerts on" leads, from the notification that says they are stopping. */
const RENEW = 'renew';

/** The match's alert switch. Shows nothing where alerts cannot work. */
export function Alerts({ matchId, offline }: { matchId: string; offline: boolean }) {
  const session = useSession();
  const [support, setSupport] = useState<Support>();
  const [until, setUntil] = useState<number>();
  const [now, setNow] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const token = session?.token;

  useEffect(() => {
    if (offline) return;
    let gone = false;
    void pushSupport().then(
      (found) => {
        if (gone) return;
        setSupport(found);
        setNow(Date.now());
        setUntil(alertsUntil(matchId));
      },
      () => {
        // The API is waking: the switch appears on the next visit.
      },
    );
    return () => {
      gone = true;
    };
  }, [matchId, offline]);

  // The switch has to notice the hour running out while the page stays open.
  useEffect(() => {
    if (until === undefined) return;
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 30_000);
    return () => {
      clearInterval(timer);
    };
  }, [until]);

  const change = useCallback(
    async (on: boolean) => {
      if (support?.kind !== 'ready') return;
      setBusy(true);
      setError('');
      try {
        if (on) setUntil(await turnOn(matchId, support, token));
        else {
          await turnOff(matchId, support);
          setUntil(undefined);
        }
        setNow(Date.now());
      } catch (failure) {
        setError(
          failure instanceof Blocked
            ? 'Notifications are blocked. Allow them in your browser settings.'
            : failure instanceof ApiFailure
              ? failure.message
              : 'Alerts could not be changed. Try again.',
        );
      } finally {
        setBusy(false);
      }
    },
    [matchId, support, token],
  );

  useEffect(() => {
    const url = new URL(window.location.href);
    if (support?.kind !== 'ready' || url.searchParams.get('alerts') !== RENEW) return;
    url.searchParams.delete('alerts');
    window.history.replaceState(null, '', url);
    // Permission was given when they were first turned on, so no tap is needed to ask.
    if (Notification.permission === 'granted') void change(true);
  }, [support, change]);

  if (support?.kind === 'install') {
    return (
      <p className="text-muted-foreground text-sm">
        For match alerts, add KrikBuzz to your Home Screen (Share, then Add to Home Screen).
      </p>
    );
  }
  if (support?.kind !== 'ready') return null;

  const on = until !== undefined && until > now && Notification.permission === 'granted';
  const lapsed = until !== undefined && until <= now;

  return (
    <div className="bg-card rounded-xl border px-3 py-1">
      <label className="flex min-h-11 items-center gap-3">
        <BellRingingIcon className="size-5 shrink-0" aria-hidden />
        <span className="flex-1 font-medium">Alerts for this match</span>
        <Switch
          checked={on}
          disabled={busy || offline}
          onCheckedChange={(next) => {
            void change(next);
          }}
        />
      </label>
      {lapsed && (
        <Button
          variant="secondary"
          className="mb-2 h-11 w-full"
          disabled={busy || offline}
          onClick={() => {
            void change(true);
          }}
        >
          Tap to keep alerts on
        </Button>
      )}
      {error && (
        <p role="alert" className="text-destructive pb-2 text-sm font-medium">
          {error}
        </p>
      )}
    </div>
  );
}
