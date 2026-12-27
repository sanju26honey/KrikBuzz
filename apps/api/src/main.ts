import { createDb, runMigrations } from '@krikbuzz/db';
import { createDbStore } from './db-store.js';
import { loadEnv } from './env.js';
import { startApi } from './start.js';

const env = loadEnv();
await runMigrations(env.DATABASE_URL);
const { db, close } = createDb(env.DATABASE_URL);
const stop = await startApi(env, createDbStore(db), { demoFans: true });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void stop().then(async () => {
      await close();
      process.exit(0);
    });
  });
}
