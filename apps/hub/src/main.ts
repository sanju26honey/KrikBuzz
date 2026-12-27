import { randomUUID } from 'node:crypto';
import type { HubStatus } from '@krikbuzz/contracts';
import { createPresence, createReactionExchange, subscribeTimelines } from '@krikbuzz/core';
import { defaultMatches } from '@krikbuzz/engine';
import { loadEnv } from './env.js';
import { presenceReporter } from './presence.js';
import { startServer } from './server.js';

const SHARE_REACTIONS_MS = 5000;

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

// Unique per process too, so a hub never takes another's counts for its own.
const reactionId = `${hubId}:${randomUUID()}`;
const exchange =
  env.REDIS_URL === undefined
    ? undefined
    : createReactionExchange(
        env.REDIS_URL,
        matches.map((m) => m.id),
        (matchId, message) => {
          if (message.hubId !== reactionId) server.hub.mergeReactions(matchId, message.hubId, message.balls);
        },
      );
// Nothing is sent while nobody taps, which is what keeps this within the free Redis allowance.
const sharer =
  exchange &&
  setInterval(() => {
    for (const { matchId, balls } of server.hub.reactionChanges()) {
      // Lost counts only make a total on the other hub low until the next tap on that ball.
      void exchange.publish(matchId, { hubId: reactionId, balls }).catch(() => undefined);
    }
  }, SHARE_REACTIONS_MS);

const presence = env.REDIS_URL === undefined ? undefined : createPresence(env.REDIS_URL);
const reporter =
  presence && presenceReporter(presence, `${hubId}:${randomUUID()}`, () => server.hub.watchedMatches());

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    stopTimelines?.();
    reporter?.stop();
    presence?.close();
    clearInterval(sharer);
    exchange?.close();
    server.stop();
    process.exit(0);
  });
}
