import { createEventPublisher, createPresence, Governor, LlmChain, redisLlmStore } from '@krikbuzz/core';
import { createDb, runMigrations } from '@krikbuzz/db';
import { defaultMatches } from '@krikbuzz/engine';
import { buildApp } from './app.js';
import { Auth } from './auth.js';
import { ChatService } from './chat-service.js';
import { createDbStore } from './db-store.js';
import { loadEnv } from './env.js';
import { AskService } from './llm/ask-service.js';
import { CommentaryService } from './llm/commentary-service.js';
import { providerChain } from './llm/providers.js';
import { llmReviewer } from './llm/reviewer.js';
import { SummaryService } from './llm/summary-service.js';
import { MatchService } from './match-service.js';
import { PredictionService } from './prediction-service.js';

const env = loadEnv();
await runMigrations(env.DATABASE_URL);

const { db, close } = createDb(env.DATABASE_URL);
const store = createDbStore(db);
const publisher = env.REDIS_URL === undefined ? undefined : createEventPublisher(env.REDIS_URL);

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

const predictions = new PredictionService({
  matches,
  store,
  publish: publisher?.send,
});
await predictions.load();
const llmStore = env.REDIS_URL === undefined ? undefined : redisLlmStore(env.REDIS_URL);
const presence = env.REDIS_URL === undefined ? undefined : createPresence(env.REDIS_URL);
const providers = providerChain(env);
console.log(`llm chain: ${providers.map((p) => p.provider.name).join(', ') || 'templates only'}`);
const chain = new LlmChain(providers, { governor: new Governor(llmStore?.counters) });

const chat = new ChatService({ matches, store, publish: publisher?.send, review: llmReviewer(chain) });
const summaries = new SummaryService({ matches, store, chain, publish: publisher?.send });
const ask = new AskService({
  matches,
  summaries,
  chain,
  ...(llmStore === undefined ? {} : { cache: llmStore.cache }),
});
const commentary = new CommentaryService({
  matches,
  summaries,
  chain,
  watched: presence && ((matchId) => presence.watched(matchId)),
  publish: publisher?.send,
  share: env.LLM_COMMENTARY_SHARE,
});
// Due overs are settled within a second; an idle tick costs no database call.
const settling = setInterval(() => {
  void predictions.tick().catch((error: unknown) => {
    console.error('could not settle predictions', error);
  });
  // Slow mode also has to switch off when nobody is writing.
  void chat.tick();
  void commentary.tick().catch((error: unknown) => {
    console.error('could not follow play', error);
  });
}, 1000);

const app = await buildApp({
  auth,
  matches,
  predictions,
  chat,
  ask,
  summaries,
  webOrigin: env.WEB_ORIGIN,
  edgeKey: env.EDGE_KEY,
  logger: true,
});
await app.listen({ port: env.PORT, host: '0.0.0.0' });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    clearInterval(settling);
    void app.close().then(async () => {
      publisher?.close();
      llmStore?.close();
      presence?.close();
      await close();
      process.exit(0);
    });
  });
}
