import { randomUUID } from 'node:crypto';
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

/** Pages are rendered at build time, so each build gives them a new revision. */
const revision = process.env.VERCEL_GIT_COMMIT_SHA ?? randomUUID();
const shell = ['/', ...defaultMatches().map((match) => `/match/${match.id}`), '/manifest.webmanifest'];

export default withSerwistInit({
  swSrc: 'src/app/sw.ts',
  swDest: 'public/sw.js',
  // A cached shell would hide edits during development.
  disable: process.env.NODE_ENV === 'development',
  // The sockets reconnect by themselves; a reload would lose the reader's place.
  reloadOnOnline: false,
  additionalPrecacheEntries: shell.map((url) => ({ url, revision })),
})(config);
