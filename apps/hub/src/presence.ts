import { PRESENCE_MS, type Presence } from '@krikbuzz/core';

const CHECK_MS = 5000;

/**
 * Tells the API which matches have viewers on this hub. Redis is written only when a match gains its first
 * viewer or loses its last, and to renew a mark before it lapses.
 */
export function presenceReporter(
  presence: Presence,
  hubId: string,
  watched: () => Set<string>,
  now: () => number = Date.now,
): { check: () => Promise<void>; stop: () => void } {
  const marked = new Map<string, number>();

  const check = async (): Promise<void> => {
    const current = watched();
    const changes: Promise<void>[] = [];
    const write = (matchId: string, on: boolean) => {
      changes.push(
        presence.set(matchId, hubId, on).catch(() => {
          // Tried again on the next check.
          if (on) marked.delete(matchId);
          else marked.set(matchId, now());
        }),
      );
    };
    for (const matchId of current) {
      const at = marked.get(matchId);
      if (at !== undefined && now() - at < PRESENCE_MS / 2) continue;
      marked.set(matchId, now());
      write(matchId, true);
    }
    for (const matchId of marked.keys()) {
      if (current.has(matchId)) continue;
      marked.delete(matchId);
      write(matchId, false);
    }
    await Promise.all(changes);
  };

  const timer = setInterval(() => void check(), CHECK_MS);
  return {
    check,
    stop: () => {
      clearInterval(timer);
    },
  };
}
