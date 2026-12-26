import { randomUUID } from 'node:crypto';
import type { HubStatus } from '@krikbuzz/contracts';
import { createPresence, subscribeTimelines } from '@krikbuzz/core';
import { defaultMatches } from '@krikbuzz/engine';
import { loadEnv } from './env.js';
import { presenceReporter } from './presence.js';
import { startServer } from './server.js';

const env = loadEnv();
const matches = defaultMatches({
  ...(env.MATCH_EPOCH_MS === undefined ? {} : { epochMs: env.MATCH_EPOCH_MS }),
  ...(env.MATCH_INTERVAL_MS === undefined ? {} : { intervalMs: env.MATCH_INTERVAL_MS }),
});
// Unique per process: two hubs given the same name must not clear each other's viewers.
const hubId = env.HUB_ID ?? `hub-${randomUUID().slice(0, 8)}`;

let events: HubStatus['events'] = env.REDIS_URL === undefined ? 'off' : 'down';
const server = await startServer(env.PORT, {
  matches,
  hubId,
  events: () => events,
  edgeKey: env.EDGE_KEY,
  loadtestKey: env.LOADTEST_KEY,
  webOrigin: env.WEB_ORIGIN,
});
console.log(`hub listening on ${server.port}`);

const stopTimelines =
  env.REDIS_URL === undefined
    ? undefined
    : subscribeTimelines(
        env.REDIS_URL,
        matches,
        (matchId, entries) => {
          server.hub.setTimeline(matchId, entries);
        },
        (matchId, message) => {
          server.hub.forward(matchId, message);
        },
        (up) => {
          events = up ? 'connected' : 'down';
        },
      );

const presence = env.REDIS_URL === undefined ? undefined : createPresence(env.REDIS_URL);
const reporter =
  presence && presenceReporter(presence, `${hubId}:${randomUUID()}`, () => server.hub.watchedMatches());

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    stopTimelines?.();
    reporter?.stop();
    presence?.close();
    server.stop();
    process.exit(0);
  });
}
