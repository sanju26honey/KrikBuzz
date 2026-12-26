// The API for the end-to-end tests. With DATABASE_URL it is the real one; without, the same wiring over the
// tests' in-memory store, so the suite runs on a machine with no Postgres.
import { createRequire } from 'node:module';

const webpush = createRequire(new URL('../apps/api/package.json', import.meta.url))('web-push');
const keys = webpush.generateVAPIDKeys();
process.env.JWT_SECRET ??= 'e2e-only-secret-that-is-at-least-32-chars';
process.env.VAPID_PUBLIC_KEY ??= keys.publicKey;
process.env.VAPID_PRIVATE_KEY ??= keys.privateKey;
process.env.VAPID_SUBJECT ??= 'mailto:e2e@krikbuzz.invalid';
// For `/status`.
process.env.HUB_URLS ??= 'a=http://localhost:8081';

if (process.env.DATABASE_URL) {
  await import('../apps/api/dist/main.js');
} else {
  const { loadEnv } = await import('../apps/api/dist/env.js');
  const { startApi } = await import('../apps/api/dist/start.js');
  const { createMemoryStore } = await import('../apps/api/test/memory-store.ts');
  const env = loadEnv({ ...process.env, DATABASE_URL: 'postgres://unused@localhost/unused' });
  await startApi(env, createMemoryStore());
}
