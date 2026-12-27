import { AskResponse, ErrorResponse, type ServerMessage, SummariesResponse } from '@krikbuzz/contracts';
import { fakeProvider, type FakeReply, LlmChain, rateLimited } from '@krikbuzz/core';
import { defaultMatches, MatchEngine } from '@krikbuzz/engine';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { Auth } from '../src/auth.js';
import { ChatService } from '../src/chat-service.js';
import { loadEnv } from '../src/env.js';
import { AskService } from '../src/llm/ask-service.js';
import { CommentaryService } from '../src/llm/commentary-service.js';
import { fastAnswer } from '../src/llm/facts.js';
import { providerChain } from '../src/llm/providers.js';
import { llmReviewer } from '../src/llm/reviewer.js';
import { SummaryService } from '../src/llm/summary-service.js';
import { MatchService } from '../src/match-service.js';
import { PredictionService } from '../src/prediction-service.js';
import { VoiceService } from '../src/voice-service.js';
import { createMemoryStore } from './memory-store.js';

const INTERVAL = 2500;
const engine = new MatchEngine(defaultMatches({ epochMs: 0 })[0]!);
const played = engine.balls(0, 700);
const firstWicket = played.find((b) => b.seq > 5 && b.wicket)!;
const firstInningsEnd = played.find((b) => b.inningsEnd)!;

async function setup(reply?: FakeReply) {
  let now = 40 * INTERVAL;
  const clock = () => now;
  const store = createMemoryStore();
  const auth = new Auth({ store, jwtSecret: 'x'.repeat(32) });
  const matches = new MatchService({ matches: defaultMatches({ epochMs: 0 }), store, now: clock });
  await matches.load();
  const model = vi.fn(reply ?? ((r) => r.draft));
  const chain = new LlmChain([{ provider: fakeProvider('test', model), limits: { rpm: 1000, rpd: 1000 } }], {
    now: clock,
  });
  const events: ServerMessage[] = [];
  const publish = (_matchId: string, message: ServerMessage) => {
    events.push(message);
    return Promise.resolve();
  };
  const summaries = new SummaryService({ matches, store, chain, publish, now: clock });
  const ask = new AskService({ matches, summaries, chain, now: clock });
  const watched = vi.fn((matchId: string) => Promise.resolve(matchId === 'demo'));
  const commentary = new CommentaryService({ matches, summaries, chain, watched, publish, now: clock });
  const app = await buildApp({
    auth,
    matches,
    predictions: new PredictionService({ matches, store, now: clock }),
    chat: new ChatService({ matches, store, now: clock }),
    ask,
    summaries,
    voice: new VoiceService({ matches, ask, now: clock }),
    now: clock,
  });
  const { token } = await auth.signup({ email: 'a@krikbuzz.test', password: 'password123', name: 'A' });
  const headers = { authorization: `Bearer ${token}` };
  return {
    app,
    events,
    model,
    store,
    watched,
    commentary,
    headers,
    post: (question: string, query = '') =>
      app.inject({ method: 'POST', url: `/api/matches/demo/ask${query}`, payload: { question }, headers }),
    at: (seq: number) => {
      now = seq * INTERVAL;
    },
    wait: (ms: number) => {
      now += ms;
    },
  };
}

const answerOf = (response: { json: () => unknown }) => AskResponse.parse(response.json()).answer;

describe('ask', () => {
  it('returns {answer}, from the model for an open question', async () => {
    const t = await setup(() => ' Pune look strong. ');
    const response = await t.post('Who is winning this?');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ answer: 'Pune look strong.' });
    const [request] = t.model.mock.calls[0]!;
    expect(request.prompt).toContain('Who is winning this?');
    expect(request.prompt).toContain('Recent deliveries');
    expect(request.maxTokens).toBe(300);
  });

  it('needs a sign-in, a known match and a sensible question', async () => {
    const t = await setup();
    const url = '/api/matches/demo/ask';
    expect((await t.app.inject({ method: 'POST', url, payload: { question: 'hi' } })).statusCode).toBe(401);
    expect((await t.post('  ')).statusCode).toBe(400);
    expect((await t.post('a'.repeat(301))).statusCode).toBe(400);
    const nope = await t.app.inject({
      method: 'POST',
      url: '/api/matches/nope/ask',
      payload: { question: 'score?' },
      headers: t.headers,
    });
    expect(nope.statusCode).toBe(404);
  });

  it('answers everyday questions without a model or a limit', async () => {
    const t = await setup();
    for (let i = 0; i < 30; i++) expect((await t.post("What's the score?")).statusCode).toBe(200);
    expect(answerOf(await t.post('Who is batting?'))).toMatch(/^Batting for .*on strike/);
    expect(t.model).not.toHaveBeenCalled();
  });

  it('matches only whole plain questions on the fast path', () => {
    const state = engine.stateAt(40);
    for (const fast of [
      'score?',
      'What is the current score',
      "who's batting?",
      'run rate?',
      "Who's bowling?",
      'required run rate',
      'How many do they need?',
      'target',
    ]) {
      expect(
        fastAnswer(fast, state, () => played),
        fast,
      ).toBeDefined();
    }
    for (const open of ['why did the score stall?', 'who is batting best today', 'how many sixes so far']) {
      expect(
        fastAnswer(open, state, () => played),
        open,
      ).toBeUndefined();
    }
  });

  it('allows 10 a minute and 100 a day', async () => {
    const t = await setup();
    for (let i = 0; i < 10; i++) expect((await t.post(`question ${i}`)).statusCode).toBe(200);
    const refused = await t.post('one more');
    expect(ErrorResponse.parse(refused.json()).error.code).toBe('rate_limited');
    for (let minute = 1; minute < 10; minute++) {
      t.wait(60_000);
      for (let i = 0; i < 10; i++) expect((await t.post(`question ${minute}-${i}`)).statusCode).toBe(200);
    }
    t.wait(60_000);
    expect((await t.post('tomorrow?')).statusCode).toBe(429);
  });

  it('caches an answer for the same question within a few balls', async () => {
    const t = await setup(() => 'cached');
    await t.post('Who is winning?');
    await t.post('who is WINNING');
    expect(t.model).toHaveBeenCalledTimes(1);
    t.wait(6 * INTERVAL);
    await t.post('who is winning');
    expect(t.model).toHaveBeenCalledTimes(2);
  });

  it('still answers, without an error, when the model refuses', async () => {
    const t = await setup(rateLimited());
    const response = await t.post('Who is winning?');
    expect(response.statusCode).toBe(200);
    expect(answerOf(response)).toContain('Here is where it stands');
  });

  it('streams tokens and then the whole answer', async () => {
    const t = await setup(() => 'two words');
    const response = await t.post('Who is winning?', '?stream=1');
    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.body).toBe(
      'event: token\ndata: {"text":"two "}\n\n' +
        'event: token\ndata: {"text":"words"}\n\n' +
        'event: done\ndata: {"answer":"two words"}\n\n',
    );
    const fast = await t.post('score?', '?stream=1');
    expect(fast.body.startsWith('event: done\n')).toBe(true);
  });
});

describe('innings summaries', () => {
  const get = async (t: Awaited<ReturnType<typeof setup>>) =>
    SummariesResponse.parse((await t.app.inject({ url: '/api/matches/demo/summaries' })).json()).summaries;

  it('are written when first opened, then kept', async () => {
    const t = await setup(() => '{"summary":"A fine knock.","highlights":["one","two","three"]}');
    expect(await get(t)).toEqual([]);
    t.at(firstInningsEnd.seq + 3);
    const [summary] = await get(t);
    expect(summary).toMatchObject({ innings: 1, summary: 'A fine knock.' });
    await get(t);
    expect(t.model).toHaveBeenCalledTimes(1);
    expect(await t.store.findSummary(summary!.editionId, 1)).toEqual(summary);
    expect(t.events).toEqual([{ type: 'innings_summary', ...summary }]);
  });

  it('fall back to the template, unsaved, and try the model again later', async () => {
    const t = await setup(() => 'not json');
    t.at(firstInningsEnd.seq + 3);
    const [summary] = await get(t);
    const { runs, wickets } = firstInningsEnd.score;
    expect(summary!.summary).toContain(`${runs}/${wickets}`);
    expect(summary!.highlights).toHaveLength(3);
    expect(await t.store.findSummary(summary!.editionId, 1)).toBeUndefined();
    await get(t);
    expect(t.model).toHaveBeenCalledTimes(1);
    t.wait(11 * 60_000);
    await get(t);
    expect(t.model.mock.calls.length).toBeGreaterThan(1);
  });

  it('name the winner of a finished chase', async () => {
    const t = await setup(rateLimited());
    const end = played.filter((b) => b.inningsEnd)[1]!;
    t.at(end.seq + 1);
    const chase = (await get(t)).find((s) => s.innings === 2 && s.editionId === end.editionId);
    expect(chase!.summary).toMatch(/won by \d+ (run|wicket)|finished level/);
  });
});

describe('grounded answers', () => {
  it('names the leaders of the match without a model', async () => {
    const t = await setup();
    expect(answerOf(await t.post('Who is the top scorer?'))).toMatch(/is the top scorer with \d+ from/);
    expect(answerOf(await t.post('Who has the most wickets?'))).toMatch(/most wickets|taken a wicket/);
    expect(t.model).not.toHaveBeenCalled();
  });

  it('refuses a model answer holding a figure the data does not', async () => {
    const t = await setup(() => 'They have 987 runs.');
    expect(answerOf(await t.post('How is this going?'))).toContain('Here is where it stands');
  });
});

describe('commentary', () => {
  it('is rewritten for a watched wicket only', async () => {
    const t = await setup(() => 'What a wicket!');
    t.at(firstWicket.seq - 1);
    await t.commentary.tick();
    t.at(firstWicket.seq);
    await t.commentary.tick();
    await t.commentary.idle();
    expect(t.events).toEqual([{ type: 'commentary', seq: firstWicket.seq, text: 'What a wicket!' }]);
    expect(t.model).toHaveBeenCalledTimes(1);
  });

  it('gives the model the figures behind the wicket', async () => {
    const t = await setup(() => 'Gone!');
    t.at(firstWicket.seq - 1);
    await t.commentary.tick();
    t.at(firstWicket.seq);
    await t.commentary.tick();
    await t.commentary.idle();
    const { prompt } = t.model.mock.calls[0]![0];
    expect(prompt).toContain(firstWicket.commentary);
    expect(prompt).toMatch(
      new RegExp(`Out: ${firstWicket.wicket!.playerOut}, \\d+ runs? from \\d+ balls?\\.`),
    );
    expect(prompt).toContain(`${firstWicket.score.runs}/${firstWicket.score.wickets} after`);
  });

  it('costs nothing while nobody watches', async () => {
    const t = await setup();
    t.watched.mockResolvedValue(false);
    for (let seq = 1; seq <= firstWicket.seq; seq++) {
      t.at(seq);
      await t.commentary.tick();
    }
    await t.commentary.idle();
    expect(t.model).not.toHaveBeenCalled();
    expect(t.events).toEqual([]);
  });

  it('writes the other balls six to a call, dropping a line with an invented figure', async () => {
    const t = await setup((r) => {
      if (!r.json) return 'Gone!';
      const lines = r.prompt
        .split('\n')
        .map((_, i) => (i === 0 ? 'He now has 987 runs!' : 'Lovely cricket.'));
      return JSON.stringify({ lines });
    });
    const own = played.filter((b) => b.seq >= 1 && !b.wicket).slice(0, 6);
    for (let seq = 0; seq <= own.at(-1)!.seq; seq++) {
      t.at(seq);
      await t.commentary.tick();
    }
    await t.commentary.idle();
    const written = t.events.flatMap((e) =>
      e.type === 'commentary' && e.text === 'Lovely cricket.' ? [e.seq] : [],
    );
    expect(written).toEqual(own.slice(1).map((b) => b.seq));
    expect(t.events.some((e) => e.type === 'commentary' && e.text.includes('987'))).toBe(false);
  });

  it('keeps the template line when the model fails', async () => {
    const t = await setup(rateLimited());
    t.at(firstWicket.seq - 1);
    await t.commentary.tick();
    t.at(firstWicket.seq);
    await t.commentary.tick();
    await t.commentary.idle();
    expect(t.events).toEqual([]);
  });

  it('writes the summary of a watched innings as it ends', async () => {
    const t = await setup();
    t.at(firstInningsEnd.seq - 1);
    await t.commentary.tick();
    t.at(firstInningsEnd.seq);
    await t.commentary.tick();
    await t.commentary.idle();
    expect(t.events.map((e) => e.type)).toContain('innings_summary');
  });
});

describe('report review', () => {
  it('asks the model only about what the word filter passes', async () => {
    const reply = vi.fn(() => '{"flagged":true}');
    const review = llmReviewer(
      new LlmChain([{ provider: fakeProvider('r', reply), limits: { rpm: 9, rpd: 9 } }]),
    );
    expect(await review('you idiot')).toBe(true);
    expect(reply).not.toHaveBeenCalled();
    expect(await review('something subtle')).toBe(true);
    expect(await llmReviewer(new LlmChain([]))('something subtle')).toBe(false);
  });
});

describe('provider chain from the environment', () => {
  const base = { DATABASE_URL: 'postgres://u:p@h/db', JWT_SECRET: 'x'.repeat(32) };
  const names = (env: NodeJS.ProcessEnv) =>
    providerChain(loadEnv({ ...base, ...env })).map((e) => e.provider.name);

  it('runs Groq then Gemini, a fake without keys, and nothing in production without keys', () => {
    expect(
      names({ GROQ_API_KEY: 'g', GROQ_MODELS: 'a, b', GEMINI_API_KEY: 'm', GEMINI_MODELS: 'c' }),
    ).toEqual(['groq:a', 'groq:b', 'gemini:c']);
    expect(names({})).toEqual(['fake:echo']);
    expect(names({ EDGE_KEY: 'e'.repeat(16) })).toEqual([]);
  });
});
