/// <reference no-default-lib="true" />
/// <reference lib="es2024" />
/// <reference lib="webworker" />
/**
 * The service worker: the app shell from the precache, so a saved match opens with no network (decision 29),
 * and match alerts (decision 30). Match data is not cached here; IndexedDB holds it.
 */
import { type PrecacheEntry, Serwist, type SerwistGlobalConfig } from 'serwist';
import { maySkip, onScreen, readPayload, showsMatch } from '../lib/notify';

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
  }
}
declare const self: ServiceWorkerGlobalScope;

// The build writes the file list into this one reference, so it must appear exactly once.
const precacheEntries = self.__SW_MANIFEST;
const serwist = new Serwist({
  ...(precacheEntries ? { precacheEntries } : {}),
  // `?tab=` and `?alerts=` open the same page. Nothing else is ignored: Next asks for a page's data at the
  // same address with `?_rsc=`, which must not be answered with the page.
  precacheOptions: { cleanupOutdatedCaches: true, ignoreURLParametersMatching: [/^tab$/, /^alerts$/] },
  skipWaiting: true,
  clientsClaim: true,
});
serwist.addEventListeners();

const pages = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true });

self.addEventListener('push', (event) => {
  const payload = readPayload(event.data?.text());
  if (!payload) return;
  event.waitUntil(
    (async () => {
      const held = await self.registration.pushManager.getSubscription();
      if (maySkip(held?.endpoint) && onScreen(payload, await pages())) return;
      const { title, body, tag, url } = payload;
      await self.registration.showNotification(title, {
        body,
        tag,
        // A replaced notification buzzes again; the server allows one per 3 minutes.
        renotify: true,
        icon: '/icons/icon-192.png',
        badge: '/icons/badge-96.png',
        data: { url, matchId: payload.matchId },
      } as NotificationOptions);
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { url, matchId } = event.notification.data as { url: string; matchId: string };
  event.waitUntil(
    (async () => {
      const open = (await pages()).find((page) => showsMatch(page, matchId));
      if (!open) return self.clients.openWindow(url);
      const focused = await open.focus();
      // Only a page this worker controls can be navigated.
      return focused.navigate(url).catch(() => self.clients.openWindow(url));
    })(),
  );
});
