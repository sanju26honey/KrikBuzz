import { ChatHistoryResponse, ChatResponse, ErrorResponse, type ServerMessage } from '@krikbuzz/contracts';
import { defaultMatches } from '@krikbuzz/engine';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { Auth } from '../src/auth.js';
import { ChatService } from '../src/chat-service.js';
import { MatchService } from '../src/match-service.js';
import { blockedReason, isAbusive } from '../src/moderation.js';
import { PredictionService } from '../src/prediction-service.js';
import { llmServices } from './llm-services.js';
import { createMemoryStore } from './memory-store.js';

const URL = '/api/matches/demo/chat';

async function setup() {
  let now = 1_000_000;
  const clock = () => now;
  const store = createMemoryStore(clock);
  const auth = new Auth({ store, jwtSecret: 'x'.repeat(32) });
  const matches = new MatchService({ matches: defaultMatches({ epochMs: 0 }), store, now: clock });
  await matches.load();
  const events: ServerMessage[] = [];
  const review = vi.fn(isAbusive);
  // What the report tests retract has to get past the send first.
  const screen = vi.fn(() => Promise.resolve(false));
  const chat = new ChatService({
    matches,
    store,
    review,
    screen,
    now: clock,
    publish: (_matchId, message) => {
      events.push(message);
      return Promise.resolve();
    },
  });
  const predictions = new PredictionService({ matches, store, now: clock });
  const app = await buildApp({
    auth,
    matches,
    predictions,
    chat,
    ...llmServices(matches, store, clock),
    now: clock,
  });

  const fan = async (name: string) => {
    const user = { email: `${name}@krikbuzz.test`, password: 'password123', name };
    const { token } = await auth.signup(user);
    return { authorization: `Bearer ${token}` };
  };
  return {
    app,
    chat,
    events,
    review,
    screen,
    fan,
    say: (headers: Record<string, string>, text: string) =>
      app.inject({ method: 'POST', url: URL, payload: { text }, headers }),
    report: (headers: Record<string, string>, id: string, match = 'demo') =>
      app.inject({ method: 'POST', url: `/api/matches/${match}/chat/${id}/report`, headers }),
    history: async (query = '') =>
      ChatHistoryResponse.parse((await app.inject({ url: `${URL}${query}` })).json()),
    wait: (ms: number) => {
      now += ms;
    },
  };
}

const idOf = (response: { json: () => unknown }) => ChatResponse.parse(response.json()).message.id;
const code = (response: { json: () => unknown }) => ErrorResponse.parse(response.json()).error.code;

describe('chat', () => {
  it('needs a sign-in to write, not to read', async () => {
    const t = await setup();
    expect((await t.say({}, 'hello')).statusCode).toBe(401);
    expect((await t.app.inject({ url: URL })).statusCode).toBe(200);
    expect((await t.app.inject({ url: '/api/matches/nope/chat' })).statusCode).toBe(404);
  });

  it('trims, stores, publishes and returns the message', async () => {
    const t = await setup();
    const asha = await t.fan('asha');
    const response = await t.say(asha, '  SIXXX 🔥  ');
    const { message } = ChatResponse.parse(response.json());
    expect(message).toMatchObject({ matchId: 'demo', name: 'asha', text: 'SIXXX 🔥' });
    expect(t.events).toEqual([{ type: 'chat', message }]);
    expect((await t.history()).messages).toEqual([message]);
  });

  it('says which ball was in play, and keeps saying it in the next replay', async () => {
    const t = await setup();
    await t.say(await t.fan('asha'), 'what a shot');
    const [first] = (await t.history()).messages;
    expect(first?.at).toMatchObject({ editionId: expect.stringContaining('demo:') as string, innings: 2 });
    t.wait(3_600_000);
    expect((await t.history()).messages[0]?.at).toEqual(first?.at);
  });

  it('refuses empty, oversized and filtered text', async () => {
    const t = await setup();
    const asha = await t.fan('asha');
    for (const text of ['   ', 'a'.repeat(281), 'what the fuuuck', 'see www.example.com']) {
      expect((await t.say(asha, text)).statusCode).toBe(
        text.startsWith('what') || text.startsWith('see') ? 422 : 400,
      );
    }
    expect((await t.history()).messages).toEqual([]);
    expect(t.events).toEqual([]);
  });

  it('blocks what the screen flags with 422, storing and publishing nothing', async () => {
    const t = await setup();
    const asha = await t.fan('asha');
    t.screen.mockResolvedValueOnce(true);
    const response = await t.say(asha, 'you are all useless');
    expect([response.statusCode, code(response)]).toEqual([422, 'moderated']);
    expect((await t.history()).messages).toEqual([]);
    expect(t.events).toEqual([]);
    expect((await t.say(asha, 'sorry')).statusCode).toBe(200);
  });

  it('pages back from the oldest message held', async () => {
    const t = await setup();
    const asha = await t.fan('asha');
    for (let i = 1; i <= 55; i++) {
      t.wait(2100);
      expect((await t.say(asha, `ball ${i}`)).statusCode).toBe(200);
    }
    const latest = await t.history();
    expect(latest.messages.map((m) => m.text)).toEqual(Array.from({ length: 50 }, (_, i) => `ball ${i + 6}`));
    expect(latest.more).toBe(true);
    const older = await t.history(`?before=${latest.messages[0]!.id}`);
    expect(older.messages.map((m) => m.text)).toEqual(['ball 1', 'ball 2', 'ball 3', 'ball 4', 'ball 5']);
    expect(older.more).toBe(false);
  });

  it('stops a flood from one fan', async () => {
    const t = await setup();
    const asha = await t.fan('asha');
    for (let i = 0; i < 5; i++) expect((await t.say(asha, 'go')).statusCode).toBe(200);
    expect(code(await t.say(asha, 'go'))).toBe('rate_limited');
    t.wait(10_000);
    expect((await t.say(asha, 'go')).statusCode).toBe(200);
  });

  it('slows everyone down in a spike and lets go afterwards', async () => {
    const t = await setup();
    for (let i = 0; i < 25; i++) await t.say(await t.fan(`fan${i}`), 'OUT!');
    expect(t.events.at(-1)).toEqual({ type: 'slow_mode', seconds: 3 });
    expect((await t.history()).slowSeconds).toBe(3);
    const asha = await t.fan('asha');
    expect((await t.say(asha, 'one')).statusCode).toBe(200);
    expect((await t.say(asha, 'two')).statusCode).toBe(429);
    t.wait(3000);
    expect((await t.say(asha, 'two')).statusCode).toBe(200);
    t.wait(10_000);
    await t.chat.tick();
    expect(t.events.at(-1)).toEqual({ type: 'slow_mode', seconds: 0 });
  });
});

describe('reports', () => {
  it('retract an abusive message for everyone after one review', async () => {
    const t = await setup();
    const [asha, ravi, meera] = [await t.fan('asha'), await t.fan('ravi'), await t.fan('meera')];
    const id = idOf(await t.say(asha, 'you are an idiot'));
    const [first, second] = await Promise.all([t.report(ravi, id), t.report(meera, id)]);
    expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
    expect(t.review).toHaveBeenCalledTimes(1);
    expect(t.events.filter((e) => e.type === 'chat_retract')).toEqual([{ type: 'chat_retract', id }]);
    expect((await t.history()).messages).toEqual([]);
  });

  it('keep a clean message, without reviewing it twice', async () => {
    const t = await setup();
    const [asha, ravi, meera] = [await t.fan('asha'), await t.fan('ravi'), await t.fan('meera')];
    const id = idOf(await t.say(asha, 'what a catch'));
    await t.report(ravi, id);
    await t.report(meera, id);
    expect(t.review).toHaveBeenCalledTimes(1);
    expect((await t.history()).messages).toHaveLength(1);
  });

  it('are limited, and refused for your own or an unknown message', async () => {
    const t = await setup();
    const [asha, ravi] = [await t.fan('asha'), await t.fan('ravi')];
    const id = idOf(await t.say(asha, 'what a catch'));
    expect((await t.report({}, id)).statusCode).toBe(401);
    expect((await t.report(asha, id)).statusCode).toBe(400);
    expect((await t.report(ravi, '999')).statusCode).toBe(404);
    expect((await t.report(ravi, id, 'nope')).statusCode).toBe(404);
    for (let i = 0; i < 3; i++) expect((await t.report(ravi, id)).statusCode).toBe(200);
    expect((await t.report(ravi, id)).statusCode).toBe(429);
  });
});

describe('the filters', () => {
  it('catch disguised words and leave cricket talk alone', () => {
    for (const bad of ['Sh1t!', '$hit!', '$h!t', 'BHENCHOD', 'join at bit.ly/x', 'spam.co.in']) {
      expect(blockedReason(bad), bad).toBeDefined();
    }
    for (const fine of [
      'what a shot.In the gap',
      'nice bowling.me too',
      'Scunthorpe',
      'classic shot!',
      '6-10 this over',
      '130 for 3. Lovely.',
    ]) {
      expect(blockedReason(fine), fine).toBeUndefined();
    }
  });

  it('judge abuse and personal details on review', async () => {
    expect(await isAbusive('kill yourself')).toBe(true);
    expect(await isAbusive('call me on 98765 43210')).toBe(true);
    expect(await isAbusive('that was a rubbish shot')).toBe(false);
    expect(await isAbusive('182 for 6 in 20 overs')).toBe(false);
  });
});
