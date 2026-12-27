import {
  createEventPublisher,
  createPresence,
  fakeTranscriber,
  Governor,
  groqTranscriber,
  LlmChain,
  redisLlmStore,
} from '@krikbuzz/core';
import { defaultMatches } from '@krikbuzz/engine';
import { buildApp } from './app.js';
import { Auth } from './auth.js';
import { BallRecorder } from './ball-recorder.js';
import { ChatService } from './chat-service.js';
import { DemoFans } from './demo-fans.js';
import type { Env } from './env.js';
import { AskService } from './llm/ask-service.js';
import { CommentaryService } from './llm/commentary-service.js';
import { providerChain } from './llm/providers.js';
import { llmReviewer } from './llm/reviewer.js';
import { SummaryService } from './llm/summary-service.js';
import { MatchService } from './match-service.js';
import { PredictionService } from './prediction-service.js';
import { PushService } from './push/service.js';
import { StatusService } from './status-service.js';
import { webPushSender } from './push/web-push.js';
import type { Store } from './store.js';
import { VoiceService } from './voice-service.js';

/** Wires the services to a store and serves them. Returns how to stop. */
export async function startApi(
  env: Env,
  store: Store,
  { demoFans = false }: { demoFans?: boolean } = {},
): Promise<() => Promise<void>> {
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
  const governor = new Governor(llmStore?.counters);
  const chain = new LlmChain(providers, { governor });

  const chat = new ChatService({
    matches,
    store,
    publish: publisher?.send,
    review: llmReviewer(chain),
    // Every message is screened, so it waits less and leaves half of each day's budget to Ask and summaries.
    screen: llmReviewer(chain, { deadlineMs: 2000, share: 0.5 }),
  });
  const summaries = new SummaryService({ matches, store, chain, publish: publisher?.send });
  const ask = new AskService({
    matches,
    summaries,
    chain,
    ...(llmStore === undefined ? {} : { cache: llmStore.cache }),
  });
  // Production (it has an edge key) never answers from the fake.
  const transcriber =
    env.GROQ_API_KEY === undefined
      ? env.EDGE_KEY === undefined
        ? fakeTranscriber()
        : undefined
      : groqTranscriber(env.GROQ_API_KEY, env.GROQ_WHISPER_MODEL);
  const voice = new VoiceService({
    matches,
    ask,
    transcriber,
    governor,
    limits: { rpm: env.GROQ_WHISPER_RPM, rpd: env.GROQ_WHISPER_RPD },
  });
  const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: subject } = env;
  const push =
    publicKey === undefined || privateKey === undefined || subject === undefined
      ? undefined
      : new PushService({
          matches,
          store,
          publicKey,
          send: webPushSender({ publicKey, privateKey, subject }),
        });
  await push?.load();
  const commentary = new CommentaryService({
    matches,
    summaries,
    chain,
    watched: presence && ((matchId) => presence.watched(matchId)),
    publish: publisher?.send,
    share: env.LLM_COMMENTARY_SHARE,
  });
  const recorder = new BallRecorder({ matches, store });
  const fans = demoFans
    ? new DemoFans({
        matches,
        predictions,
        store,
        watched: presence && ((matchId) => presence.watched(matchId)),
      })
    : undefined;
  // Seeding must not delay or stop the start; it ticks only once the accounts exist.
  let fansReady = false;
  void fans
    ?.seed()
    .then(() => {
      fansReady = true;
    })
    .catch((error: unknown) => {
      console.error('could not seed the demo fans', error);
    });
  // After a failed write the database is left alone for a while, not asked again every second.
  let recordAfter = 0;
  // Due overs are settled within a second; an idle tick costs no database call.
  const settling = setInterval(() => {
    void predictions.tick().catch((error: unknown) => {
      console.error('could not settle predictions', error);
    });
    if (Date.now() >= recordAfter) {
      void recorder.tick().catch((error: unknown) => {
        recordAfter = Date.now() + 30_000;
        console.error('could not save balls', error);
      });
    }
    if (fansReady) {
      void fans?.tick().catch((error: unknown) => {
        console.error('could not play the demo fans', error);
      });
    }
    // Slow mode also has to switch off when nobody is writing.
    void chat.tick();
    void commentary.tick().catch((error: unknown) => {
      console.error('could not follow play', error);
    });
    void push?.tick().catch((error: unknown) => {
      console.error('could not send alerts', error);
    });
  }, 1000);

  const { UPSTASH_EMAIL: email, UPSTASH_API_KEY: apiKey, UPSTASH_DATABASE_ID: databaseId } = env;
  const status = new StatusService({
    matches,
    chain,
    push,
    hubs: env.HUB_URLS,
    edgeKey: env.EDGE_KEY,
    ...(email === undefined || apiKey === undefined || databaseId === undefined
      ? {}
      : { upstash: { email, apiKey, databaseId } }),
  });

  const app = await buildApp({
    auth,
    matches,
    predictions,
    chat,
    ask,
    summaries,
    voice,
    push,
    status,
    webOrigin: env.WEB_ORIGIN,
    edgeKey: env.EDGE_KEY,
    logger: true,
  });
  await app.listen({ port: env.PORT, host: '0.0.0.0' });

  return async () => {
    clearInterval(settling);
    await app.close();
    publisher?.close();
    llmStore?.close();
    presence?.close();
  };
}
