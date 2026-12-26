import { describe, expect, it, vi } from 'vitest';
import { geminiProvider, groqProvider, LlmError } from '../src/index.js';

const request = { system: 'sys', prompt: 'ask', maxTokens: 100, draft: 'never sent' };
const signal = new AbortController().signal;

const sse = (...events: unknown[]) =>
  new Response(events.map((e) => `data: ${JSON.stringify(e)}\r\n\r\n`).join('') + 'data: [DONE]\n\n');

function fetcher(response: Response) {
  return vi.fn<typeof fetch>(() => Promise.resolve(response));
}

const sent = (fake: ReturnType<typeof fetcher>) => {
  const [url, init] = fake.mock.calls[0]!;
  return { url: url as string, headers: init!.headers, body: init!.body as string };
};

describe('groq', () => {
  it('asks and reads the answer', async () => {
    const fake = fetcher(Response.json({ choices: [{ message: { content: 'yes' } }] }));
    const provider = groqProvider('key-1', 'openai/gpt-oss-20b', fake);
    expect(await provider.complete(request, { signal })).toBe('yes');
    const { url, headers, body } = sent(fake);
    expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(headers).toMatchObject({ authorization: 'Bearer key-1' });
    expect(JSON.parse(body)).toMatchObject({ model: 'openai/gpt-oss-20b', reasoning_effort: 'low' });
    expect(body).not.toContain('never sent');
  });

  it('streams tokens', async () => {
    const chunk = (content: string) => ({ choices: [{ delta: { content } }] });
    const provider = groqProvider('k', 'm', fetcher(sse(chunk('a '), chunk('b'))));
    const tokens: string[] = [];
    const text = await provider.complete(request, { signal, onToken: (t) => tokens.push(t) });
    expect([text, tokens]).toEqual(['a b', ['a ', 'b']]);
  });

  it('reports a 429 with its retry-after', async () => {
    const refusal = new Response('{}', { status: 429, headers: { 'retry-after': '7' } });
    const provider = groqProvider('k', 'm', fetcher(refusal));
    const error = await provider.complete(request, { signal }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LlmError);
    expect(error).toMatchObject({ status: 429, retryAfterMs: 7000 });
  });
});

describe('gemini', () => {
  const chunk = (...parts: object[]) => ({ candidates: [{ content: { parts } }] });

  it('keeps the key out of the URL and skips thoughts', async () => {
    const fake = fetcher(Response.json(chunk({ text: 'hmm', thought: true }, { text: 'yes' })));
    const provider = geminiProvider('key-2', 'gemini-3.5-flash-lite', fake);
    expect(await provider.complete({ ...request, json: true }, { signal })).toBe('yes');
    const { url, headers, body } = sent(fake);
    expect(url).not.toContain('key-2');
    expect(headers).toMatchObject({ 'x-goog-api-key': 'key-2' });
    expect(JSON.parse(body)).toMatchObject({
      generationConfig: { responseMimeType: 'application/json' },
    });
  });

  it('streams tokens', async () => {
    const fake = fetcher(sse(chunk({ text: 'a ' }), chunk({ text: 'b' })));
    const provider = geminiProvider('k', 'gemini-3.6-flash', fake);
    expect(await provider.complete(request, { signal, onToken: () => undefined })).toBe('a b');
    expect(sent(fake).url).toContain(':streamGenerateContent?alt=sse');
  });
});
