import {
  AuthResponse,
  bucketForRuns,
  pointsFor,
  ErrorResponse,
  LeaderboardResponse,
  MyPredictionsResponse,
  PredictionResponse,
  PREDICTION_BUCKETS,
  type PredictionBucket,
  type ServerMessage,
} from '@krikbuzz/contracts';
import { defaultMatches, MatchEngine } from '@krikbuzz/engine';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { Auth } from '../src/auth.js';
import { ChatService } from '../src/chat-service.js';
import { MatchService } from '../src/match-service.js';
import { PredictionService } from '../src/prediction-service.js';
import { llmServices } from './llm-services.js';
import { createMemoryStore } from './memory-store.js';

const INTERVAL = 2500;
const URL = '/api/matches/demo/predictions';
const ADMIN = { email: 'admin@krikbuzz.test', password: 'correct-horse-battery' };
const config = defaultMatches({ epochMs: 0, intervalMs: INTERVAL })[0]!;
/** The same deliveries the API makes, to know the right answers. */
const truth = new MatchEngine(config);

/** Runs in an over of edition 1, and the seq of its first and last delivery. */
function over(innings: 1 | 2, n: number) {
  const balls = truth.balls(0, 600).filter((b) => b.editionId === 'demo:1:1' && b.innings === innings);
  const own = balls.filter((b) => b.over === n);
  const runs = own.reduce((sum, b) => sum + b.runs + b.extras, 0);
  return { runs, bucket: bucketForRuns(runs), first: own[0]!.seq, last: own.at(-1)!.seq };
}
const wrong = (bucket: PredictionBucket) => PREDICTION_BUCKETS.find((b) => b !== bucket)!;
/** The first delivery of innings 1, and the one that ends it. */
const firstInningsEnd = truth.balls(0, 600).find((b) => b.inningsEnd)!.seq;

async function setup() {
  let now = 0;
  const clock = () => now;
  const store = createMemoryStore();
  const settleOver = store.settleOver.bind(store);
  let hook: (() => Promise<void>) | undefined;
  store.settleOver = async (...args) => {
    await hook?.();
    return settleOver(...args);
  };
  const auth = new Auth({ store, jwtSecret: 'x'.repeat(32), adminEmail: ADMIN.email });
  await auth.seedAdmin(ADMIN.email, ADMIN.password);
  const events: ServerMessage[] = [];
  const start = async () => {
    const matches = new MatchService({ matches: [config], store, now: clock });
    await matches.load();
    const predictions = new PredictionService({
      matches,
      store,
      publish: (_matchId, message) => {
        events.push(message);
        return Promise.resolve();
      },
      now: clock,
    });
    await predictions.load();
    return {
      predictions,
      app: await buildApp({
        auth,
        matches,
        predictions,
        chat: new ChatService({ matches, store, now: clock }),
        ...llmServices(matches, store, clock),
        now: clock,
      }),
    };
  };
  let { app, predictions } = await start();

  const fan = async (name: string) => {
    const user = { email: `${name}@krikbuzz.test`, password: 'password123', name };
    // Straight to Auth: the signup route allows only 5 an hour.
    const { token } = await auth.signup(user);
    return { authorization: `Bearer ${token}` };
  };
  const predict = (headers: Record<string, string>, payload: object) =>
    app.inject({ method: 'POST', url: URL, payload, headers });
  const mine = async (headers: Record<string, string>) =>
    MyPredictionsResponse.parse((await app.inject({ url: URL, headers })).json()).predictions;
  const board = async (query = '') =>
    LeaderboardResponse.parse((await app.inject({ url: `/api/matches/demo/leaderboard${query}` })).json());
  const admin = async (payload: object) => {
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: ADMIN });
    const headers = { authorization: `Bearer ${AuthResponse.parse(login.json()).token}` };
    return app.inject({ method: 'POST', url: '/api/matches/demo/simulate', payload, headers });
  };

  return {
    fan,
    predict,
    mine,
    board,
    admin,
    events,
    tick: () => predictions.tick(),
    duringSettle: (run: () => Promise<void>) => {
      hook = run;
    },
    /** Makes delivery `seq` the latest one. */
    at: (seq: number) => {
      now = seq * INTERVAL;
    },
    restart: async () => {
      ({ app, predictions } = await start());
    },
  };
}

const code = (body: unknown) => ErrorResponse.parse(body).error.code;

describe('predicting', () => {
  it('needs a sign-in, a real match and a sensible body', async () => {
    const t = await setup();
    const pick = { innings: 1, over: 3, bucket: '0-5' };
    expect((await t.predict({}, pick)).statusCode).toBe(401);
    const headers = await t.fan('asha');
    expect((await t.predict(headers, { ...pick, over: 21 })).statusCode).toBe(400);
    expect((await t.predict(headers, { ...pick, bucket: '12' })).statusCode).toBe(400);
  });

  it('takes any over not yet started, and the last pick counts', async () => {
    const t = await setup();
    const headers = await t.fan('asha');
    t.at(over(1, 2).first - 1);
    const first = await t.predict(headers, { innings: 1, over: 2, bucket: '0-5' });
    expect(PredictionResponse.parse(first.json()).prediction).toEqual({
      editionId: 'demo:1:1',
      innings: 1,
      over: 2,
      bucket: '0-5',
      points: null,
      status: 'open',
    });
    expect((await t.predict(headers, { innings: 1, over: 2, bucket: '11+' })).statusCode).toBe(200);
    expect((await t.predict(headers, { innings: 2, over: 20, bucket: '11+' })).statusCode).toBe(200);
    expect((await t.mine(headers)).map((p) => [p.innings, p.over, p.bucket])).toEqual([
      [1, 2, '11+'],
      [2, 20, '11+'],
    ]);
  });

  it('locks at the first delivery of the over', async () => {
    const t = await setup();
    const headers = await t.fan('asha');
    t.at(over(1, 2).first);
    const late = await t.predict(headers, { innings: 1, over: 2, bucket: '0-5' });
    expect([late.statusCode, code(late.json())]).toEqual([409, 'conflict']);
    expect((await t.predict(headers, { innings: 1, over: 1, bucket: '0-5' })).statusCode).toBe(409);
    expect((await t.predict(headers, { innings: 1, over: 3, bucket: '0-5' })).statusCode).toBe(200);
  });

  it('closes a whole innings once it has ended', async () => {
    const t = await setup();
    const headers = await t.fan('asha');
    t.at(firstInningsEnd);
    expect((await t.predict(headers, { innings: 1, over: 20, bucket: '0-5' })).statusCode).toBe(409);
    expect((await t.predict(headers, { innings: 2, over: 1, bucket: '0-5' })).statusCode).toBe(200);
  });
});

describe('settlement and leaderboard', () => {
  it('gives 10 points for the right bucket, settling when the leaderboard is read', async () => {
    const t = await setup();
    const [asha, bala] = [await t.fan('asha'), await t.fan('bala')];
    const two = over(1, 2);
    t.at(two.first - 1);
    await t.predict(asha, { innings: 1, over: 2, bucket: two.bucket });
    await t.predict(bala, { innings: 1, over: 2, bucket: wrong(two.bucket) });

    t.at(two.last - 1);
    expect((await t.board()).entries).toEqual([]);
    expect((await t.mine(asha))[0]?.status).toBe('locked');

    t.at(two.last);
    const board = await t.board();
    expect(board).toMatchObject({ scope: 'match', editionId: 'demo:1:1' });
    expect(board.entries.map((e) => [e.rank, e.name, e.points, e.correct])).toEqual([
      [1, 'asha', 10, 1],
      [2, 'bala', pointsFor(wrong(two.bucket), two.bucket), 0],
    ]);
    expect((await t.board()).entries).toEqual(board.entries);
    expect((await t.mine(asha))[0]).toMatchObject({ status: 'won', points: 10 });
    const points = pointsFor(wrong(two.bucket), two.bucket);
    expect((await t.mine(bala))[0]).toMatchObject({ status: points ? 'won' : 'lost', points });
  });

  it('shares a rank on a tie, listing whoever got there first', async () => {
    const t = await setup();
    const [asha, bala, chitra] = [await t.fan('asha'), await t.fan('bala'), await t.fan('chitra')];
    t.at(0);
    await t.predict(bala, { innings: 1, over: 2, bucket: over(1, 2).bucket });
    await t.predict(asha, { innings: 1, over: 3, bucket: over(1, 3).bucket });
    await t.predict(chitra, { innings: 1, over: 3, bucket: wrong(over(1, 3).bucket) });
    t.at(over(1, 3).last);
    expect((await t.board()).entries.map((e) => [e.rank, e.name])).toEqual([
      [1, 'bala'],
      [1, 'asha'],
      [3, 'chitra'],
    ]);
  });

  it('voids an over the innings cut short', async () => {
    const t = await setup();
    const asha = await t.fan('asha');
    t.at(over(1, 2).first - 1);
    await t.predict(asha, { innings: 1, over: 2, bucket: '0-5' });
    await t.predict(asha, { innings: 1, over: 4, bucket: '0-5' });
    // Takes effect two balls ahead, part-way through over 2.
    await t.admin({ action: 'inject', kind: 'innings_end' });
    // Soon after: the chase of so small a total would end the match.
    t.at(over(1, 2).first + 3);
    await t.tick();
    expect((await t.mine(asha)).map((p) => [p.over, p.status, p.points])).toEqual([
      [2, 'void', null],
      [4, 'void', null],
    ]);
    expect((await t.board()).entries).toEqual([]);
  });

  it('voids an over a reset cut off, and keeps the week across editions', async () => {
    const t = await setup();
    const asha = await t.fan('asha');
    const two = over(1, 2);
    t.at(0);
    await t.predict(asha, { innings: 1, over: 2, bucket: two.bucket });
    await t.predict(asha, { innings: 1, over: 4, bucket: '0-5' });
    t.at(two.last);
    await t.tick();
    await t.admin({ action: 'reset' });
    t.at(two.last + 5);
    await t.tick();

    const now = await t.board();
    expect(now.editionId).toBe('demo:1:2');
    expect(now.entries).toEqual([]);
    const week = await t.board('?scope=week');
    expect(week.entries.map((e) => [e.name, e.points])).toEqual([['asha', 10]]);
    // What happened to the last edition's picks is still shown.
    expect((await t.mine(asha)).map((p) => [p.editionId, p.over, p.status])).toEqual([
      ['demo:1:1', 2, 'won'],
      ['demo:1:1', 4, 'void'],
    ]);
  });

  it('keeps a pick made in a new edition while the old one is still settling', async () => {
    const t = await setup();
    const asha = await t.fan('asha');
    const two = over(1, 2);
    t.at(0);
    await t.predict(asha, { innings: 1, over: 2, bucket: two.bucket });
    t.at(two.last);
    let late = false;
    t.duringSettle(async () => {
      if (late) return;
      late = true;
      await t.admin({ action: 'reset' });
      t.at(two.last + 5);
      await t.predict(asha, { innings: 2, over: 9, bucket: '0-5' });
    });
    await t.tick();
    const fresh = (await t.mine(asha)).find((p) => p.over === 9);
    expect(fresh).toMatchObject({ editionId: 'demo:1:2', status: 'open' });
  });

  it('settles picks left over from before a restart', async () => {
    const t = await setup();
    const asha = await t.fan('asha');
    const two = over(1, 2);
    t.at(0);
    await t.predict(asha, { innings: 1, over: 2, bucket: two.bucket });
    await t.restart();
    t.at(two.last);
    await t.tick();
    expect((await t.mine(asha))[0]?.status).toBe('won');
  });

  it('announces the crowd split at lock, then the result and the leaderboard, once each', async () => {
    const t = await setup();
    const [asha, bala] = [await t.fan('asha'), await t.fan('bala')];
    const two = over(1, 2);
    t.at(0);
    await t.predict(asha, { innings: 1, over: 2, bucket: '0-5' });
    await t.predict(bala, { innings: 1, over: 2, bucket: '11+' });
    await t.tick();
    expect(t.events).toEqual([]);

    t.at(two.first);
    await t.tick();
    await t.tick();
    expect(t.events).toEqual([
      {
        type: 'prediction_window',
        editionId: 'demo:1:1',
        innings: 1,
        over: 2,
        open: false,
        locksAtSeq: two.first,
        crowdSplit: { '0-5': 0.5, '6-10': 0, '11+': 0.5 },
      },
    ]);

    t.events.length = 0;
    t.at(two.last);
    await t.tick();
    await t.tick();
    expect(t.events.map((e) => e.type)).toEqual(['prediction_result', 'leaderboard']);
    expect(t.events[0]).toEqual({
      type: 'prediction_result',
      editionId: 'demo:1:1',
      innings: 1,
      over: 2,
      runs: two.runs,
      bucket: two.bucket,
      void: false,
    });
  });
});
