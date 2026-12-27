import { AuthResponse, SimulateResponse, type TimelineEntry } from '@krikbuzz/contracts';
import { createEventPublisher, subscribeTimelines } from '@krikbuzz/core';
import { createDb, runMigrations } from '@krikbuzz/db';
import { defaultMatches } from '@krikbuzz/engine';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { Auth } from '../src/auth.js';
import { ChatService } from '../src/chat-service.js';
import { createDbStore } from '../src/db-store.js';
import { MatchService } from '../src/match-service.js';
import { llmServices } from './llm-services.js';
import { PredictionService } from '../src/prediction-service.js';

const { DATABASE_URL, REDIS_URL } = process.env;

// Real Postgres and Redis: service containers in CI, or your own when their URLs are exported.
describe.skipIf(!DATABASE_URL || !REDIS_URL)('against Postgres and Redis', () => {
  it('signs up, stores an override and delivers it to a subscriber', async () => {
    await runMigrations(DATABASE_URL!);
    const { db, close } = createDb(DATABASE_URL!);
    const publisher = createEventPublisher(REDIS_URL!);
    const store = createDbStore(db);
    const run = Date.now();
    // A fresh epoch id keeps reruns from seeing each other's overrides.
    const configs = defaultMatches().map((m) => ({ ...m, epochId: run % 1_000_000_000 }));
    const email = `admin-${run}@krikbuzz.test`;
    const auth = new Auth({ store, jwtSecret: 'x'.repeat(32), adminEmail: email });
    await auth.seedAdmin(email, 'correct-horse-battery');
    await auth.seedAdmin(email, 'correct-horse-battery');
    const matches = new MatchService({ matches: configs, store, publisher });
    await matches.load();
    const predictions = new PredictionService({ matches, store, publish: publisher.send });
    const app = await buildApp({
      auth,
      matches,
      predictions,
      chat: new ChatService({ matches, store, publish: publisher.send }),
      ...llmServices(matches, store),
    });

    const received: TimelineEntry[][] = [];
    const forwarded: string[] = [];
    const stop = subscribeTimelines(
      REDIS_URL!,
      configs,
      (matchId, entries) => {
        if (matchId === 'demo') received.push(entries);
      },
      (_matchId, message) => {
        forwarded.push(message);
      },
    );

    const fan = { email: `fan-${run}@krikbuzz.test`, password: 'password123', name: 'Fan' };
    const signup = () => app.inject({ method: 'POST', url: '/api/auth/signup', payload: fan });
    expect((await signup()).statusCode).toBe(200);
    expect((await signup()).statusCode).toBe(409);

    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email, password: 'correct-horse-battery' },
    });
    const { token } = AuthResponse.parse(login.json());
    const simulate = await app.inject({
      method: 'POST',
      url: '/api/matches/demo/simulate',
      headers: { authorization: `Bearer ${token}` },
      payload: { action: 'inject', kind: 'wicket' },
    });
    const { fromSeq } = SimulateResponse.parse(simulate.json());

    const expected = [{ kind: 'inject', fromSeq, inject: 'wicket' }];
    await vi.waitFor(() => {
      expect(received.at(-1)).toEqual(expected);
    });
    expect(await store.loadTimeline('demo', configs[0]!.epochId)).toEqual(expected);

    // The ball queries too; an earlier run's rows under the same match are written over.
    const balls = matches.balls('demo', { since: 0, until: 12 }).balls;
    await store.saveBalls(balls);
    await store.saveBalls(balls);
    expect(await store.lastBall('demo', 12)).toEqual({ seq: 12, ts: balls.at(-1)!.hubTs });
    await store.deleteBalls('demo', 12);
    expect(await store.lastBall('demo', 12)).toBeUndefined();

    // The prediction queries, run on the real database.
    const user = await store.findUserByEmail(fan.email);
    const key = { editionId: `demo:${configs[0]!.epochId}:1`, innings: 1 as const, over: 5 };
    const pick = { ...key, userId: user!.id, matchId: 'demo' };
    expect(await store.savePrediction({ ...pick, bucket: '0-5' })).toBe(true);
    expect(await store.savePrediction({ ...pick, bucket: '11+' })).toBe(true);
    expect(await store.unsettledOvers('demo')).toContainEqual(key);
    expect(await store.overPicks(key)).toEqual({ '11+': 1 });
    expect(await store.settleOver(key, '11+', new Date())).toBe(1);
    expect(await store.settleOver(key, '0-5', new Date())).toBe(0);
    expect(await store.savePrediction({ ...pick, bucket: '0-5' })).toBe(false);
    expect((await store.userPredictions(user!.id, key.editionId))[0]).toMatchObject({ points: 10 });
    // Summaries: the first one written for an innings stays.
    const written = {
      editionId: key.editionId,
      innings: 1 as const,
      summary: 's',
      highlights: ['a', 'b', 'c'],
    };
    await store.saveSummary({ ...written, provider: 'fake:echo' });
    await store.saveSummary({ ...written, summary: 'later', provider: 'fake:echo' });
    expect(await store.findSummary(key.editionId, 1)).toEqual(written);
    expect(await store.findSummary(key.editionId, 2)).toBeUndefined();

    const mineOnly = { userId: user!.id, name: 'Fan', points: 10, correct: 1 };
    expect(await store.standings('demo', { editionId: key.editionId }, 50)).toEqual([mineOnly]);
    expect(await store.standings('demo', { since: new Date(run - 1000) }, 50)).toContainEqual(mineOnly);

    const voided = { ...key, over: 6 };
    await store.savePrediction({ ...pick, ...voided, bucket: '0-5' });
    expect(await store.settleOver(voided, null, new Date())).toBe(1);
    expect((await store.userPredictions(user!.id, key.editionId))[1]).toMatchObject({
      points: null,
      voided: true,
    });

    const near = { ...key, over: 7 };
    await store.savePrediction({ ...pick, ...near, bucket: '6-10' });
    expect(await store.settleOver(near, '11+', new Date())).toBe(1);
    expect((await store.userPredictions(user!.id, key.editionId))[2]).toMatchObject({ points: 3 });

    // The chat queries.
    const said = await store.saveChat({ matchId: 'demo', userId: user!.id, text: `hello ${run}` });
    const found = { id: said.id, name: 'Fan', text: `hello ${run}`, retracted: false };
    expect(await store.findChat(said.id)).toMatchObject(found);
    expect((await store.chatPage('demo', 1))[0]).toMatchObject(found);
    expect((await store.chatPage('demo', 50, said.id)).map((c) => c.id)).not.toContain(said.id);
    await store.addReport(said.id, user!.id);
    await store.addReport(said.id, user!.id);
    expect(await store.retractChat(said.id)).toBe(true);
    expect(await store.retractChat(said.id)).toBe(false);
    expect((await store.findChat(said.id))?.retracted).toBe(true);
    expect((await store.chatPage('demo', 50)).map((c) => c.id)).not.toContain(said.id);

    await publisher.send('demo', { type: 'leaderboard', editionId: key.editionId, entries: [] });
    await vi.waitFor(() => {
      expect(forwarded).toHaveLength(1);
    });

    stop();
    publisher.close();
    await app.close();
    await close();
  }, 30_000);
});
