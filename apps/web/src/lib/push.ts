/** Turning match alerts on and off for this browser (decisions 30 and 67). */
import { ApiFailure, fetchPushKey, subscribePush, unsubscribePush } from './api';
import { setSession } from './session';

const storageKey = (matchId: string) => `krikbuzz:alerts:${matchId}`;

/** When this device's alerts for a match run out; undefined if they are off. */
export function alertsUntil(matchId: string): number | undefined {
  try {
    const until = Number(localStorage.getItem(storageKey(matchId)));
    return until > 0 ? until : undefined;
  } catch {
    return undefined;
  }
}

function remember(matchId: string, until: number | undefined): void {
  try {
    if (until === undefined) localStorage.removeItem(storageKey(matchId));
    else localStorage.setItem(storageKey(matchId), String(until));
  } catch {
    // Private mode: the switch forgets, the server still sends until the hour is up.
  }
}

export type Support =
  /** Alerts can be turned on. */
  | { kind: 'ready'; publicKey: string; registration: ServiceWorkerRegistration }
  /** An iPhone or iPad browser tab: only the Home Screen app may send alerts. */
  | { kind: 'install' }
  | { kind: 'none' };

const isIos = () =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1);

export async function pushSupport(): Promise<Support> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return isIos() ? { kind: 'install' } : { kind: 'none' };
  }
  // None in development, where the worker is switched off.
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration) return { kind: 'none' };
  const publicKey = await fetchPushKey();
  return publicKey === undefined ? { kind: 'none' } : { kind: 'ready', publicKey, registration };
}

const toBytes = (base64url: string) =>
  Uint8Array.from(atob(base64url.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));

const sameKey = (held: ArrayBuffer | null | undefined, wanted: Uint8Array) => {
  const bytes = new Uint8Array(held ?? new ArrayBuffer(0));
  return bytes.length === wanted.length && bytes.every((b, i) => b === wanted[i]);
};

/** The browser's one subscription, shared by all matches; replaced if the server's key has changed. */
async function subscription(registration: ServiceWorkerRegistration, publicKey: string) {
  const wanted = toBytes(publicKey);
  const held = await registration.pushManager.getSubscription();
  if (held && sameKey(held.options.applicationServerKey, wanted)) return held;
  await held?.unsubscribe();
  return registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: wanted });
}

export class Blocked extends Error {}

/** Asks for permission if need be; must follow a tap. Returns when the alerts run out. */
export async function turnOn(
  matchId: string,
  { publicKey, registration }: { publicKey: string; registration: ServiceWorkerRegistration },
  token?: string,
): Promise<number> {
  if ((await Notification.requestPermission()) !== 'granted') throw new Blocked();
  const { endpoint, keys } = (await subscription(registration, publicKey)).toJSON();
  const body = {
    matchId,
    subscription: { endpoint: endpoint ?? '', keys: { p256dh: keys?.p256dh ?? '', auth: keys?.auth ?? '' } },
  };
  const until = await subscribePush(body, token).catch((failure: unknown) => {
    // Alerts need no sign-in, so an expired one must not get in their way.
    if (token === undefined || !(failure instanceof ApiFailure) || failure.status !== 401) throw failure;
    setSession(null);
    return subscribePush(body);
  });
  remember(matchId, until);
  return until;
}

export async function turnOff(
  matchId: string,
  { registration }: { registration: ServiceWorkerRegistration },
): Promise<void> {
  // The browser's subscription stays: other matches use it.
  const held = await registration.pushManager.getSubscription();
  if (held) await unsubscribePush(matchId, held.endpoint);
  remember(matchId, undefined);
}
