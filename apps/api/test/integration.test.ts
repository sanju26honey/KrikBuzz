import { AuthResponse, SimulateResponse, type TimelineEntry } from '@krikbuzz/contracts';
import { createTimelinePublisher, subscribeTimelines } from '@krikbuzz/core';
import { createDb, runMigrations } from '@krikbuzz/db';
import { defaultMatches } from '@krikbuzz/engine';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { Auth } from '../src/auth.js';
import { createDbStore } from '../src/db-store.js';
import { MatchService } from '../src/match-service.js';

const { DATABASE_URL, REDIS_URL } = process.env;

// Real Postgres and Redis: service containers in CI, or the devbox when its URLs are exported.
describe.skipIf(!DATABASE_URL || !REDIS_URL)('against Postgres and Redis', () => {
  it('signs up, stores an override and delivers it to a subscriber', async () => {
    await runMigrations(DATABASE_URL!);
    const { db, close } = createDb(DATABASE_URL!);
    const publisher = createTimelinePublisher(REDIS_URL!);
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
    const app = await buildApp({ auth, matches });

    const received: TimelineEntry[][] = [];
    const stop = subscribeTimelines(REDIS_URL!, configs, (matchId, entries) => {
      if (matchId === 'demo') received.push(entries);
    });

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

    stop();
    publisher.close();
    await app.close();
    await close();
  }, 30_000);
});
