/** The signed-in fan, kept on this device until the token is refused. */
import { AuthResponse } from '@krikbuzz/contracts';
import { useSyncExternalStore } from 'react';

const KEY = 'krikbuzz:session';
const listeners = new Set<() => void>();
let cache: { raw: string | null; session: AuthResponse | null } = { raw: null, session: null };

function read(): AuthResponse | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    return cache.session;
  }
  // The same object until the stored text changes, as useSyncExternalStore requires.
  if (raw !== cache.raw) {
    let session: AuthResponse | null = null;
    try {
      session = AuthResponse.parse(JSON.parse(raw ?? ''));
    } catch {
      // Signed out, or a copy from an older version.
    }
    cache = { raw, session };
  }
  return cache.session;
}

export function setSession(session: AuthResponse | null): void {
  const raw = session && JSON.stringify(session);
  try {
    if (raw === null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, raw);
    cache = { raw, session };
  } catch {
    // Private mode: the sign-in lasts until the page is closed.
    cache = { raw: cache.raw, session };
  }
  listeners.forEach((listener) => {
    listener();
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useSession = () => useSyncExternalStore(subscribe, read, () => null);
