import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import withSerwistInit from '@serwist/next';
import { defaultMatches } from '@krikbuzz/engine';
import type { NextConfig } from 'next';

const apiProxy = process.env.API_PROXY ?? 'http://localhost:8080';

const config: NextConfig = {
  // In development the API is reached through this server, so no CORS setup is needed.
  rewrites: () =>
    Promise.resolve(
      process.env.NEXT_PUBLIC_API_URL
        ? []
        : [{ source: '/api/:path*', destination: `${apiProxy}/api/:path*` }],
    ),
};

/**
 * Pages are rendered at build time, so every build gives them a new revision, even of the same commit: a
 * redeploy with other settings changes the chunks the pages ask for.
 */
const revision = randomUUID();
const icons = readdirSync(new URL('./public/icons', import.meta.url)).map((name) => `/icons/${name}`);
// Naming any entry replaces Serwist's own listing of `public/`, so the icons are named too.
const shell = [
  '/',
  ...defaultMatches().map((match) => `/match/${match.id}`),
  '/manifest.webmanifest',
  // The still only: the film is too large to hold on every phone.
  '/film/poster.jpg',
  ...icons,
];

export default withSerwistInit({
  swSrc: 'src/app/sw.ts',
  swDest: 'public/sw.js',
  // A cached shell would hide edits during development.
  disable: process.env.NODE_ENV === 'development',
  // The sockets reconnect by themselves; a reload would lose the reader's place.
  reloadOnOnline: false,
  additionalPrecacheEntries: shell.map((url) => ({ url, revision })),
})(config);
