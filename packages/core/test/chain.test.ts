import { describe, expect, it, vi } from 'vitest';
import {
  type ChainEntry,
  fakeProvider,
  type FakeReply,
  Governor,
  hang,
  LlmChain,
  LlmError,
  memoryCounters,
  rateLimited,
} from '../src/index.js';

const request = { system: 's', prompt: 'p', maxTokens: 10, draft: 'draft' };
const parse = (text: string) => text;
const ROOMY = { rpm: 100, rpd: 1000 };

function setup(replies: Record<string, FakeReply>, limits = ROOMY) {
  let now = 1_000_000;
  const clock = () => now;
  const calls: string[] = [];
  const entries: ChainEntry[] = Object.entries(replies).map(([model, reply]) => ({
    provider: fakeProvider(model, (r) => {
      calls.push(model);
      return reply(r);
    }),
    limits,
  }));
  const governor = new Governor(memoryCounters(clock), clock);
  const chain = new LlmChain(entries, { governor, now: clock, timeoutMs: 20 });
  return {
    calls,
    chain,
    ask: async (share?: number) =>
      (await chain.run(request, { parse, ...(share === undefined ? {} : { share }) }))?.provider,
    wait: (ms: number) => {
      now += ms;
    },
  };
}

const say = () => 'hello';
const broken = (status?: number) => (): never => {
  throw new LlmError('broken', status);
};

describe('governor', () => {
  it('falls through to the next provider and then to nothing when 5 a day are spent', async () => {
    const t = setup({ groq: say, gemini: say }, { rpm: 100, rpd: 5 });
    const seen = [];
    for (let i = 0; i < 11; i++) seen.push(await t.ask());
    expect(seen).toEqual([
      ...Array<string>(5).fill('fake:groq'),
      ...Array<string>(5).fill('fake:gemini'),
      undefined,
    ]);
    t.wait(24 * 60 * 60 * 1000);
    expect(await t.ask()).toBe('fake:groq');
  });

  it('counts each minute separately', async () => {
    const t = setup({ groq: say }, { rpm: 2, rpd: 100 });
    expect([await t.ask(), await t.ask(), await t.ask()]).toEqual(['fake:groq', 'fake:groq', undefined]);
    t.wait(60_000);
    expect(await t.ask()).toBe('fake:groq');
  });

  it('keeps the rest of the day for others when a caller has only a share', async () => {
    const t = setup({ groq: say }, { rpm: 100, rpd: 4 });
    expect([await t.ask(0.5), await t.ask(0.5)]).toEqual(['fake:groq', 'fake:groq']);
    // Refusals must not use up the budget.
    for (let i = 0; i < 5; i++) expect(await t.ask(0.5)).toBeUndefined();
    expect([await t.ask(), await t.ask(), await t.ask()]).toEqual(['fake:groq', 'fake:groq', undefined]);
  });
});

describe('chain', () => {
  it('moves on from a 429 and stays away for retry-after', async () => {
    const t = setup({ groq: rateLimited(30_000), gemini: say });
    expect(await t.ask()).toBe('fake:gemini');
    expect(await t.ask()).toBe('fake:gemini');
    expect(t.calls).toEqual(['groq', 'gemini', 'gemini']);
    t.wait(30_000);
    await t.ask();
    expect(t.calls.at(-2)).toBe('groq');
  });

  it('retries a timeout once, then moves on', async () => {
    const t = setup({ slow: hang, gemini: say });
    expect(await t.ask()).toBe('fake:gemini');
    expect(t.calls).toEqual(['slow', 'slow', 'gemini']);
    // A third failure in a row opens the breaker.
    await t.ask();
    await t.ask();
    expect(t.calls.filter((c) => c === 'slow')).toHaveLength(3);
  });

  it('does not retry a refused request, and leaves a bad key alone for a while', async () => {
    const t = setup({ bad: broken(401), gemini: say });
    await t.ask();
    await t.ask();
    expect(t.calls).toEqual(['bad', 'gemini', 'gemini']);
  });

  it('ends quietly when every provider fails or answers rubbish', async () => {
    const t = setup({ down: broken(500), rubbish: () => 'not json' });
    const result = await t.chain.run(request, { parse: (s) => JSON.parse(s) as unknown });
    expect(result).toBeUndefined();
    expect(await new LlmChain([]).run(request, { parse })).toBeUndefined();
  });

  it('streams, and says when the tokens so far must be dropped', async () => {
    const half = fakeProvider('half');
    const entries: ChainEntry[] = [
      {
        provider: {
          name: half.name,
          complete: (_r, { onToken }) => {
            onToken?.('Half an ');
            return Promise.reject(new LlmError('cut off', 429));
          },
        },
        limits: ROOMY,
      },
      { provider: fakeProvider('whole', () => 'the whole answer'), limits: ROOMY },
    ];
    let shown = '';
    const onReset = vi.fn(() => (shown = ''));
    const result = await new LlmChain(entries).run(request, {
      parse,
      onReset,
      onToken: (t) => (shown += t),
    });
    expect(result?.value).toBe('the whole answer');
    expect(shown).toBe('the whole answer');
    expect(onReset).toHaveBeenCalledOnce();
  });
});
