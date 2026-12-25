import { createTimelinePublisher } from '@krikbuzz/core';
import { createDb, runMigrations } from '@krikbuzz/db';
import { defaultMatches } from '@krikbuzz/engine';
import { buildApp } from './app.js';
import { Auth } from './auth.js';
import { createDbStore } from './db-store.js';
import { loadEnv } from './env.js';
import { MatchService } from './match-service.js';

const env = loadEnv();
await runMigrations(env.DATABASE_URL);

const { db, close } = createDb(env.DATABASE_URL);
const store = createDbStore(db);
const publisher = env.REDIS_URL === undefined ? undefined : createTimelinePublisher(env.REDIS_URL);

const auth = new Auth({ store, jwtSecret: env.JWT_SECRET, adminEmail: env.ADMIN_EMAIL });
if (env.ADMIN_EMAIL !== undefined && env.ADMIN_PASSWORD !== undefined) {
  await auth.seedAdmin(env.ADMIN_EMAIL, env.ADMIN_PASSWORD);
}

const matches = new MatchService({
  matches: defaultMatches({
    ...(env.MATCH_EPOCH_MS === undefined ? {} : { epochMs: env.MATCH_EPOCH_MS }),
    ...(env.MATCH_INTERVAL_MS === undefined ? {} : { intervalMs: env.MATCH_INTERVAL_MS }),
  }),
  store,
  publisher,
});
await matches.load();

const app = await buildApp({
  auth,
  matches,
  webOrigin: env.WEB_ORIGIN,
  edgeKey: env.EDGE_KEY,
  logger: true,
});
await app.listen({ port: env.PORT, host: '0.0.0.0' });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close().then(async () => {
      publisher?.close();
      await close();
      process.exit(0);
    });
  });
}
