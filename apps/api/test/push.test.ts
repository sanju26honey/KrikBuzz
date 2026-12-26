import { createECDH, randomBytes } from 'node:crypto';
import { ErrorResponse, type PushPayload, PushSubscribeResponse } from '@krikbuzz/contracts';
import { defaultMatches, type EngineBall, MatchEngine } from '@krikbuzz/engine';
import { describe, expect, it, vi } from 'vitest';
import { generateVAPIDKeys } from 'web-push';
import { buildApp } from '../src/app.js';
import { Auth } from '../src/auth.js';
import { ChatService } from '../src/chat-service.js';
import { MatchService } from '../src/match-service.js';
import { PredictionService } from '../src/prediction-service.js';
import { eventsOf } from '../src/push/events.js';
import {
  BUZZ_GAP_MS,
  isPushEndpoint,
  MAX_PER_ADDRESS,
  PushService,
  type Send,
  SUBSCRIPTION_MS,
} from '../src/push/service.js';
import { webPushSender } from '../src/push/web-push.js';
import { llmServices } from './llm-services.js';
import { createMemoryStore } from './memory-store.js';

const INTERVAL = 2500;
const engine = new MatchEngine(defaultMatches({ epochMs: 0 })[0]!);
const played = engine.balls(0, 1500);
const eventful = (b: EngineBall) => eventsOf(engine, b).length > 0;
/** The first delivery worth a notification, far enough in to start following before it. */
const firstNews = played.find((b) => b.seq > 2 && eventful(b))!;

const KEYS = { p256dh: createECDH('prime256v1').generateKeys('base64url'), auth: 'a'.repeat(22) };
const IP = '203.0.113.7';
const PHONE = 'https://fcm.googleapis.com/fcm/send/phone';
const subscription = (endpoint = PHONE) => ({ endpoint, keys: KEYS });

async function setup(send?: Send) {
  let now = (firstNews.seq - 1) * INTERVAL;
  const clock = () => now;
  const store = createMemoryStore();
  const auth = new Auth({ store, jwtSecret: 'x'.repeat(32) });
  const matches = new MatchService({ matches: defaultMatches({ epochMs: 0 }), store, now: clock });
  await matches.load();
  const sent: { endpoint: string; payload: PushPayload; at: number }[] = [];
  const sender = vi.fn<Send>(
    send ??
      (({ endpoint }, payload) => {
        sent.push({ endpoint, payload, at: now });
        return Promise.resolve();
      }),
  );
  const service = () => new PushService({ matches, store, send: sender, publicKey: 'public', now: clock });
  const push = service();
  return {
    push,
    service,
    store,
    matches,
    auth,
    sent,
    sender,
    clock,
    /** Ticks once a delivery up to `ms`, as the API does once a second. */
    run: async (ms: number, ticking = push) => {
      while (now < ms) {
        now = Math.min(ms, now + INTERVAL);
        await ticking.tick();
        await ticking.idle();
      }
    },
  };
}

describe('events', () => {
  it('are wickets, sixes, milestones and the end of an innings', () => {
    const kinds = new Set(played.flatMap((b) => eventsOf(engine, b).map((e) => e.kind)));
    expect([...kinds].sort()).toEqual(expect.arrayContaining(['fifty', 'innings_end', 'six', 'wicket']));
    for (const ball of played.filter((b) => b.wicket)) {
      expect(eventsOf(engine, ball).map((e) => e.kind)).toContain('wicket');
    }
    const plain = played.find((b) => b.runs === 1 && !b.wicket && !b.inningsEnd)!;
    expect(eventsOf(engine, plain).filter((e) => e.kind !== 'fifty' && e.kind !== 'hundred')).toEqual([]);
  });

  it('reports each fifty once, on the ball that reaches it', () => {
    const ball = played.find((b) => eventsOf(engine, b).some((e) => e.kind === 'fifty'))!;
    const after = engine.stateAt(ball.seq - 1).batters.find((b) => b.name === ball.batter)!.runs + ball.runs;
    expect(after).toBeGreaterThanOrEqual(50);
    expect(after - ball.runs).toBeLessThan(50);
  });
});

describe('push service', () => {
  it('accepts only the browsers’ push services', () => {
    expect(isPushEndpoint(PHONE)).toBe(true);
    expect(isPushEndpoint('https://web.push.apple.com/abc')).toBe(true);
    expect(isPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc')).toBe(true);
    expect(isPushEndpoint('https://wns2-pn1p.notify.windows.com/w/?token=abc')).toBe(true);
    expect(isPushEndpoint('http://fcm.googleapis.com/fcm/send/x')).toBe(false);
    expect(isPushEndpoint('https://fcm.googleapis.com.evil.test/x')).toBe(false);
    expect(isPushEndpoint('https://fcm.googleapis.com:8443/x')).toBe(false);
    expect(isPushEndpoint('https://169.254.169.254/latest')).toBe(false);
  });

  it('refuses a key nothing can be encrypted for, and too many from one address', async () => {
    const t = await setup();
    const bad = { endpoint: PHONE, keys: { ...KEYS, p256dh: 'B'.repeat(87) } };
    await expect(t.push.subscribe({ matchId: 'demo', subscription: bad }, null, IP)).rejects.toThrow('key');
    const device = (i: number) => ({ matchId: 'demo', subscription: subscription(`${PHONE}${i}`) });
    for (let i = 0; i < MAX_PER_ADDRESS; i++) await t.push.subscribe(device(i), null, IP);
    await expect(t.push.subscribe(device(-1), null, IP)).rejects.toThrow('this network');
    // Renewing one of its own, and another address, still work.
    await t.push.subscribe(device(0), null, IP);
    await t.push.subscribe(device(-1), null, '203.0.113.8');
  });

  it('sends the first news at once, then at most one buzz in 3 minutes, folding the rest', async () => {
    const t = await setup();
    await t.push.subscribe({ matchId: 'demo', subscription: subscription() }, null, IP);
    await t.run(firstNews.seq * INTERVAL + 20 * 60_000);

    const [first, second] = t.sent;
    expect(first!.at).toBe(firstNews.seq * INTERVAL);
    expect(first!.payload.body).toBe(eventsOf(engine, firstNews)[0]!.text);
    expect(second!.payload.body).toMatch(/ in \d+ min!/);
    expect(second!.payload.title).toMatch(/^[A-Z]+ \d+\/\d+$/);
    for (let i = 1; i < t.sent.length; i++) {
      expect(t.sent[i]!.at - t.sent[i - 1]!.at).toBeGreaterThanOrEqual(BUZZ_GAP_MS);
    }
    expect(new Set(t.sent.map((s) => s.payload.tag))).toEqual(new Set(['krikbuzz:demo']));
  });

  it('keeps one gap per device across matches', async () => {
    const t = await setup();
    await t.push.subscribe({ matchId: 'demo', subscription: subscription() }, null, IP);
    await t.push.subscribe({ matchId: 'jai-che', subscription: subscription() }, null, IP);
    await t.run(t.clock() + 15 * 60_000);
    expect(new Set(t.sent.map((s) => s.payload.matchId))).toEqual(new Set(['demo', 'jai-che']));
    for (let i = 1; i < t.sent.length; i++) {
      expect(t.sent[i]!.at - t.sent[i - 1]!.at).toBeGreaterThanOrEqual(BUZZ_GAP_MS);
    }
  });

  it('says once that alerts are stopping after an hour, then forgets the device', async () => {
    const t = await setup();
    const start = t.clock();
    const { expiresAt } = await t.push.subscribe({ matchId: 'demo', subscription: subscription() }, null, IP);
    expect(expiresAt).toBe(start + SUBSCRIPTION_MS);
    await t.run(start + SUBSCRIPTION_MS + 2 * BUZZ_GAP_MS);
    const stopping = t.sent.filter((s) => s.payload.always);
    expect(stopping).toHaveLength(1);
    expect(stopping[0]!.payload.url).toBe('/match/demo?alerts=renew');
    expect(t.sent.at(-1)).toBe(stopping[0]);
    expect(await t.store.listPushSubscriptions()).toEqual([]);
  });

  it('stays on for another hour when renewed', async () => {
    const t = await setup();
    const start = t.clock();
    await t.push.subscribe({ matchId: 'demo', subscription: subscription() }, null, IP);
    await t.run(start + 50 * 60_000);
    await t.push.subscribe({ matchId: 'demo', subscription: subscription() }, null, IP);
    await t.run(start + 100 * 60_000);
    expect(t.sent.some((s) => s.payload.always)).toBe(false);
    expect(t.sent.at(-1)!.at).toBeGreaterThan(start + SUBSCRIPTION_MS);
  });

  it('stops when turned off', async () => {
    const t = await setup();
    await t.push.subscribe({ matchId: 'demo', subscription: subscription() }, null, IP);
    await t.push.unsubscribe('demo', PHONE);
    await t.run(t.clock() + 10 * 60_000);
    expect(t.sent).toEqual([]);
    expect(await t.store.listPushSubscriptions()).toEqual([]);
  });

  it.each([404, 410])('prunes a subscription the push service answers %i for', async (statusCode) => {
    const t = await setup(() => Promise.reject(Object.assign(new Error('gone'), { statusCode })));
    await t.push.subscribe({ matchId: 'demo', subscription: subscription() }, null, IP);
    await t.run(t.clock() + 10 * 60_000);
    expect(t.sender).toHaveBeenCalledTimes(1);
    expect(await t.store.listPushSubscriptions()).toEqual([]);
  });

  it('keeps the subscription through a passing failure', async () => {
    const t = await setup(() => Promise.reject(Object.assign(new Error('busy'), { statusCode: 503 })));
    await t.push.subscribe({ matchId: 'demo', subscription: subscription() }, null, IP);
    await t.run(t.clock() + 10 * 60_000);
    expect(t.sender.mock.calls.length).toBeGreaterThan(1);
    expect(await t.store.listPushSubscriptions()).toHaveLength(1);
  });

  it('follows its subscriptions again after a restart', async () => {
    const t = await setup();
    await t.push.subscribe({ matchId: 'demo', subscription: subscription() }, null, IP);
    const restarted = t.service();
    await restarted.load();
    await t.run(t.clock() + 10 * 60_000, restarted);
    expect(t.sent.length).toBeGreaterThan(0);
  });
});

describe('push routes', () => {
  async function app(enabled = true) {
    const t = await setup();
    const predictions = new PredictionService({ matches: t.matches, store: t.store, now: t.clock });
    const server = await buildApp({
      auth: t.auth,
      matches: t.matches,
      predictions,
      chat: new ChatService({ matches: t.matches, store: t.store, now: t.clock }),
      ...llmServices(t.matches, t.store, t.clock),
      push: enabled ? t.push : undefined,
      now: t.clock,
    });
    const post = (url: string, payload: object, headers: Record<string, string> = {}) =>
      server.inject({ method: 'POST', url, payload, headers });
    return { ...t, server, post };
  }

  it('gives the key and takes a subscription without a sign-in', async () => {
    const t = await app();
    expect((await t.server.inject('/api/push/key')).json()).toEqual({ publicKey: 'public' });
    const body = { matchId: 'demo', subscription: subscription() };
    const response = await t.post('/api/push/subscribe', body);
    expect(PushSubscribeResponse.parse(response.json()).expiresAt).toBe(t.clock() + SUBSCRIPTION_MS);
    expect((await t.store.listPushSubscriptions())[0]!.userId).toBeNull();
    const off = await t.post('/api/push/unsubscribe', { matchId: 'demo', endpoint: PHONE });
    expect(off.json()).toEqual({ ok: true });
  });

  it('links a signed-in fan and refuses a bad token', async () => {
    const t = await app();
    const { token, user } = await t.auth.signup({
      email: 'a@krikbuzz.test',
      password: 'password123',
      name: 'A',
    });
    const body = { matchId: 'demo', subscription: subscription() };
    await t.post('/api/push/subscribe', body, { authorization: `Bearer ${token}` });
    expect((await t.store.listPushSubscriptions())[0]!.userId).toBe(user.id);
    const bad = await t.post('/api/push/subscribe', body, { authorization: 'Bearer nonsense' });
    expect(bad.statusCode).toBe(401);
  });

  it('refuses an unknown match and an endpoint that is not a push service', async () => {
    const t = await app();
    const unknown = await t.post('/api/push/subscribe', { matchId: 'nope', subscription: subscription() });
    expect(unknown.statusCode).toBe(404);
    const inward = await t.post('/api/push/subscribe', {
      matchId: 'demo',
      subscription: subscription('https://localhost/admin'),
    });
    expect(ErrorResponse.parse(inward.json()).error.code).toBe('bad_request');
  });

  it('answers 404 without VAPID keys', async () => {
    const t = await app(false);
    expect((await t.server.inject('/api/push/key')).statusCode).toBe(404);
  });
});

describe('web push', () => {
  it('encrypts and signs for the push service', async () => {
    // The real library, which a mocked sender would never load; nothing listens on the port.
    const keys = generateVAPIDKeys();
    const send = webPushSender({ ...keys, subject: 'mailto:test@krikbuzz.invalid' });
    const browser = createECDH('prime256v1');
    const subscription = {
      endpoint: 'https://127.0.0.1:1/push',
      keys: { p256dh: browser.generateKeys('base64url'), auth: randomBytes(16).toString('base64url') },
    };
    const payload = { matchId: 'demo', title: 't', body: 'b', tag: 'x', url: '/match/demo' };
    await expect(send(subscription, payload)).rejects.toThrow('ECONNREFUSED');
  });
});
