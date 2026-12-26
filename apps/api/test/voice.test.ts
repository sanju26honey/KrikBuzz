import { ErrorResponse, VoiceAskResponse } from '@krikbuzz/contracts';
import { fakeTranscriber, LlmError, type Transcriber } from '@krikbuzz/core';
import { defaultMatches } from '@krikbuzz/engine';
import { describe, expect, it, vi } from 'vitest';
import { buildApp, MAX_RECORDING_BYTES } from '../src/app.js';
import { Auth } from '../src/auth.js';
import { ChatService } from '../src/chat-service.js';
import { MatchService } from '../src/match-service.js';
import { PredictionService } from '../src/prediction-service.js';
import { VoiceService } from '../src/voice-service.js';
import { llmServices } from './llm-services.js';
import { createMemoryStore } from './memory-store.js';

async function setup(transcriber: Transcriber | null = fakeTranscriber(), rpd = 100) {
  let now = 100 * 2500;
  const clock = () => now;
  const store = createMemoryStore();
  const auth = new Auth({ store, jwtSecret: 'x'.repeat(32) });
  const matches = new MatchService({ matches: defaultMatches({ epochMs: 0 }), store, now: clock });
  await matches.load();
  const { ask, summaries } = llmServices(matches, store, clock);
  const voice = new VoiceService({
    matches,
    ask,
    transcriber: transcriber ?? undefined,
    limits: { rpm: 100, rpd },
    now: clock,
  });
  const app = await buildApp({
    auth,
    matches,
    predictions: new PredictionService({ matches, store, now: clock }),
    chat: new ChatService({ matches, store, now: clock }),
    ask,
    summaries,
    voice,
    now: clock,
  });
  const { token } = await auth.signup({ email: 'a@krikbuzz.test', password: 'password123', name: 'A' });
  const post = ({
    body = Buffer.from('sound'),
    type = 'audio/webm;codecs=opus',
    headers = { authorization: `Bearer ${token}` },
    matchId = 'demo',
  } = {}) =>
    app.inject({
      method: 'POST',
      url: `/api/matches/${matchId}/ask/voice`,
      headers: { ...headers, 'content-type': type },
      payload: body,
    });
  return {
    post,
    wait: (ms: number) => {
      now += ms;
    },
  };
}

const reason = (response: { json: () => unknown }) => ErrorResponse.parse(response.json()).error;

describe('voice ask', () => {
  it('answers what was heard, as Ask would', async () => {
    const hears = fakeTranscriber('  Who is batting?  ');
    const spy = vi.spyOn(hears, 'transcribe');
    const t = await setup(hears);
    const response = await t.post();
    expect(response.statusCode).toBe(200);
    const { question, answer } = VoiceAskResponse.parse(response.json());
    expect(question).toBe('Who is batting?');
    expect(answer.length).toBeGreaterThan(0);
    expect(spy.mock.calls[0]![0].type).toBe('audio/webm;codecs=opus');
  });

  it('takes a recording larger than other request bodies, up to 1 MB', async () => {
    const t = await setup();
    expect((await t.post({ body: Buffer.alloc(200_000, 1), type: 'audio/mp4' })).statusCode).toBe(200);
    expect((await t.post({ body: Buffer.alloc(MAX_RECORDING_BYTES + 1, 1) })).statusCode).toBe(413);
  });

  it('needs a sign-in, a known match and audio', async () => {
    const t = await setup();
    expect((await t.post({ headers: { authorization: '' } })).statusCode).toBe(401);
    expect((await t.post({ matchId: 'nope' })).statusCode).toBe(404);
    expect((await t.post({ type: 'application/json', body: Buffer.from('{}') })).statusCode).toBe(400);
    expect((await t.post({ body: Buffer.alloc(0) })).statusCode).toBe(400);
  });

  it('says so when nothing was heard or the service fails', async () => {
    expect(reason(await (await setup(fakeTranscriber(' '))).post()).message).toContain("couldn't make");
    const failing: Transcriber = {
      name: 'x:y',
      transcribe: () => Promise.reject(new LlmError('x answered 500', 500)),
    };
    const response = await (await setup(failing)).post();
    expect(response.statusCode).toBe(400);
    expect(reason(response).message).toContain("couldn't make");
  });

  it('stops at the budget and the per-fan limit', async () => {
    const spent = await setup(fakeTranscriber(), 1);
    expect((await spent.post()).statusCode).toBe(200);
    expect((await spent.post()).statusCode).toBe(429);
    const eager = await setup();
    for (let i = 0; i < 5; i++) expect((await eager.post()).statusCode).toBe(200);
    expect((await eager.post()).statusCode).toBe(429);
  });

  it('gives each fan a daily share of the transcriptions', async () => {
    const t = await setup();
    for (let i = 0; i < 20; i++) {
      expect((await t.post()).statusCode).toBe(200);
      t.wait(61_000);
    }
    expect(reason(await t.post()).message).toContain('for today');
  });

  it('is unavailable without a key', async () => {
    const response = await (await setup(null)).post();
    expect(response.statusCode).toBe(404);
    expect(reason(response).message).toContain('not available');
  });
});
