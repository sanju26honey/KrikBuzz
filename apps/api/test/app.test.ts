import {
  AuthResponse,
  BallsResponse,
  ErrorResponse,
  LIMITS,
  MatchesResponse,
  SimulateResponse,
} from '@krikbuzz/contracts';
import { defaultMatches } from '@krikbuzz/engine';
import { describe, expect, it } from 'vitest';
import { buildApp, LOGINS_PER_QUARTER_HOUR, SIGNUPS_PER_HOUR } from '../src/app.js';
import { Auth } from '../src/auth.js';
import { ChatService } from '../src/chat-service.js';
import { MatchService } from '../src/match-service.js';
import { PredictionService } from '../src/prediction-service.js';
import { llmServices } from './llm-services.js';
import { createMemoryStore } from './memory-store.js';

const INTERVAL = 2500;
const ADMIN = { email: 'admin@krikbuzz.test', password: 'correct-horse-battery' };
const FAN = { email: 'fan@krikbuzz.test', password: 'password123', name: 'Fan' };

async function setup({ edgeKey }: { edgeKey?: string } = {}) {
  let now = 100 * INTERVAL;
  const store = createMemoryStore();
  const auth = new Auth({ store, jwtSecret: 'x'.repeat(32), adminEmail: ADMIN.email });
  await auth.seedAdmin(ADMIN.email, ADMIN.password);
  const service = () =>
    new MatchService({
      matches: defaultMatches({ epochMs: 0, intervalMs: INTERVAL }),
      store,
      now: () => now,
    });
  const matches = service();
  await matches.load();
  const predictions = new PredictionService({ matches, store, now: () => now });
  const app = await buildApp({
    auth,
    matches,
    predictions,
    chat: new ChatService({ matches, store, now: () => now }),
    edgeKey,
    ...llmServices(matches, store, () => now),
    now: () => now,
  });

  const post = (url: string, payload: object, headers: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url, payload, headers });
  const get = (url: string) => app.inject({ method: 'GET', url });
  const token = async (email: string, password: string) =>
    AuthResponse.parse((await post('/api/auth/login', { email, password })).json()).token;
  const admin = async () => ({ authorization: `Bearer ${await token(ADMIN.email, ADMIN.password)}` });
  const balls = async (query: string, id = 'demo') =>
    BallsResponse.parse((await get(`/api/matches/${id}/balls${query}`)).json());

  return {
    app,
    post,
    get,
    admin,
    balls,
    service,
    advance: (count: number) => {
      now += count * INTERVAL;
    },
  };
}

const code = (body: unknown) => ErrorResponse.parse(body).error.code;

describe('health and auth', () => {
  it('health is ok', async () => {
    const t = await setup();
    expect((await t.get('/api/health')).json()).toEqual({ status: 'ok' });
  });

  it('signs up and logs in', async () => {
    const t = await setup();
    const signup = await t.post('/api/auth/signup', FAN);
    expect(signup.statusCode).toBe(200);
    expect(AuthResponse.parse(signup.json()).user).toMatchObject({ email: FAN.email, role: 'fan' });
    const login = await t.post('/api/auth/login', { email: 'FAN@krikbuzz.test', password: FAN.password });
    expect(AuthResponse.parse(login.json()).user.name).toBe('Fan');
  });

  it('refuses a taken email, the admin email, a throwaway domain and a wrong password', async () => {
    const t = await setup();
    await t.post('/api/auth/signup', FAN);
    expect((await t.post('/api/auth/signup', FAN)).statusCode).toBe(409);
    expect((await t.post('/api/auth/signup', { ...FAN, email: ADMIN.email })).statusCode).toBe(409);
    expect((await t.post('/api/auth/signup', { ...FAN, email: 'a@mailinator.com' })).statusCode).toBe(400);
    const wrong = await t.post('/api/auth/login', { email: FAN.email, password: 'nope' });
    expect([wrong.statusCode, code(wrong.json())]).toEqual([401, 'unauthorized']);
    expect((await t.post('/api/auth/login', { email: 'x@y.test', password: 'nope' })).statusCode).toBe(401);
  });

  it('refuses a name the chat would block', async () => {
    const t = await setup();
    const res = await t.post('/api/auth/signup', { ...FAN, name: 'you suck' });
    expect(res.statusCode).toBe(422);
  });

  it('limits sign-in attempts on one email', async () => {
    const t = await setup();
    const guess = () => t.post('/api/auth/login', { email: 'x@y.test', password: 'nope' });
    for (let n = 0; n < LOGINS_PER_QUARTER_HOUR; n++) expect((await guess()).statusCode).toBe(401);
    expect((await guess()).statusCode).toBe(429);
  });

  it('limits signups per hour from one address', async () => {
    const t = await setup();
    const signup = (n: number) => t.post('/api/auth/signup', { ...FAN, email: `fan${n}@krikbuzz.test` });
    for (let n = 0; n < SIGNUPS_PER_HOUR; n++) expect((await signup(n)).statusCode).toBe(200);
    const next = await signup(SIGNUPS_PER_HOUR);
    expect([next.statusCode, code(next.json())]).toEqual([429, 'rate_limited']);
    t.advance(3_600_000 / INTERVAL);
    expect((await signup(SIGNUPS_PER_HOUR)).statusCode).toBe(200);
    // Each signup is a real bcrypt hash.
  }, 60_000);

  it('answers bad input with the error shape', async () => {
    const t = await setup();
    const res = await t.post('/api/auth/signup', { email: 'no' });
    expect([res.statusCode, code(res.json())]).toEqual([400, 'bad_request']);
    expect(code((await t.get('/api/nothing')).json())).toBe('not_found');
  });

  it('with an edge key, only serves the Worker (health excepted)', async () => {
    const t = await setup({ edgeKey: 'k'.repeat(16) });
    expect((await t.get('/api/health')).statusCode).toBe(200);
    expect((await t.get('/api/matches')).statusCode).toBe(403);
    const res = await t.app.inject({ url: '/api/matches', headers: { 'x-edge-key': 'k'.repeat(16) } });
    expect(res.statusCode).toBe(200);
  });
});

describe('matches and balls', () => {
  it('lists the three live matches', async () => {
    const t = await setup();
    const { matches } = MatchesResponse.parse((await t.get('/api/matches')).json());
    expect(matches.map((m) => [m.id, m.status, m.state?.seq])).toEqual([
      ['demo', 'live', 100],
      ['jai-che', 'live', 100],
      ['kol-del', 'live', 100],
    ]);
  });

  it('gives every ball after since, up to now', async () => {
    const t = await setup();
    const { balls, truncated } = await t.balls('?since=90');
    expect(balls.map((b) => b.seq)).toEqual([91, 92, 93, 94, 95, 96, 97, 98, 99, 100]);
    expect(truncated).toBeUndefined();
    expect((await t.balls('?since=90&until=92')).balls.map((b) => b.seq)).toEqual([91, 92]);
    expect((await t.balls('?since=500')).balls).toEqual([]);
  });

  it('cuts a long page at 5,000 and says where to carry on', async () => {
    const t = await setup();
    t.advance(6000);
    const page = await t.balls('?since=1');
    expect(page.balls).toHaveLength(LIMITS.ballsPageMax);
    expect(page).toMatchObject({ truncated: true, nextSince: 5001 });
    expect((await t.balls('?since=5001')).balls.at(-1)?.seq).toBe(6100);
  });

  it('gives the newest 5,000 for since=0 or no since', async () => {
    const t = await setup();
    t.advance(6000);
    for (const query of ['?since=0', '']) {
      const { balls, truncated } = await t.balls(query);
      expect([balls[0]?.seq, balls.at(-1)?.seq, balls.length]).toEqual([1101, 6100, 5000]);
      expect(truncated).toBeUndefined();
    }
  });

  it('404s an unknown match and 400s a bad since', async () => {
    const t = await setup();
    expect((await t.get('/api/matches/nope/balls')).statusCode).toBe(404);
    expect((await t.get('/api/matches/demo/balls?since=-3')).statusCode).toBe(400);
  });
});

describe('simulate', () => {
  it('is for admins only', async () => {
    const t = await setup();
    const fan = AuthResponse.parse((await t.post('/api/auth/signup', FAN)).json());
    const url = '/api/matches/demo/simulate';
    expect((await t.post(url, { action: 'reset' })).statusCode).toBe(401);
    expect((await t.post(url, { action: 'reset' }, { authorization: 'Bearer junk' })).statusCode).toBe(401);
    const asFan = await t.post(url, { action: 'reset' }, { authorization: `Bearer ${fan.token}` });
    expect(asFan.statusCode).toBe(403);
  });

  it('injects ahead of the current ball, one delivery each, and survives a restart', async () => {
    const t = await setup();
    const headers = await t.admin();
    const inject = async () =>
      SimulateResponse.parse(
        (await t.post('/api/matches/demo/simulate', { action: 'inject', kind: 'six' }, headers)).json(),
      ).fromSeq;
    expect([await inject(), await inject()]).toEqual([102, 103]);
    t.advance(5);
    const { balls } = await t.balls('?since=101&until=103');
    expect(balls.map((b) => b.runs)).toEqual([6, 6]);

    const restarted = t.service();
    await restarted.load();
    expect(restarted.balls('demo', { since: 101, until: 103 }).balls).toEqual(balls);
  });

  it('pauses and resumes another match', async () => {
    const t = await setup();
    const headers = await t.admin();
    const send = (action: string) => t.post('/api/matches/jai-che/simulate', { action }, headers);
    expect((await send('pause')).json()).toEqual({ ok: true, fromSeq: 102 });
    t.advance(50);
    expect((await t.balls('?since=99', 'jai-che')).balls.map((b) => b.seq)).toEqual([100, 101]);
    const { matches } = MatchesResponse.parse((await t.get('/api/matches')).json());
    expect(matches[1]?.status).toBe('paused');
    expect((await send('resume')).json()).toEqual({ ok: true, fromSeq: 102 });
    t.advance(3);
    expect((await t.balls('?since=101', 'jai-che')).balls.map((b) => b.seq)).toEqual([102, 103]);
  });

  it('skips no delivery when injections are queued during a pause', async () => {
    const t = await setup();
    const headers = await t.admin();
    const send = async (payload: object) =>
      SimulateResponse.parse((await t.post('/api/matches/jai-che/simulate', payload, headers)).json())
        .fromSeq;
    const six = { action: 'inject', kind: 'six' };
    expect(await send({ action: 'pause' })).toBe(102);
    expect([await send(six), await send(six)]).toEqual([102, 103]);
    expect(await send({ action: 'resume' })).toBe(102);
    t.advance(5);
    const { balls } = await t.balls('?since=101', 'jai-che');
    expect(balls.map((b) => b.seq)).toEqual([102, 103, 104, 105]);
    expect(balls.map((b) => b.runs).slice(0, 2)).toEqual([6, 6]);
  });

  it('keeps demo running', async () => {
    const t = await setup();
    const headers = await t.admin();
    const url = '/api/matches/demo/simulate';
    expect((await t.post(url, { action: 'pause' }, headers)).statusCode).toBe(409);
    expect((await t.post(url, { action: 'speed', intervalMs: 3001 }, headers)).statusCode).toBe(409);
    expect((await t.post(url, { action: 'speed', intervalMs: 500 }, headers)).statusCode).toBe(200);
  });
});
