import { describe, expect, it } from 'vitest';
import { geminiProvider, groqProvider } from '../src/index.js';

// Real calls that spend quota: only through `pnpm test:live`, with the keys exported (decision 63).
const { LIVE_LLM, GROQ_API_KEY, GEMINI_API_KEY } = process.env;

const request = { system: 'Answer in one word.', prompt: 'What colour is grass?', maxTokens: 20, draft: '' };

describe.skipIf(!LIVE_LLM)('real providers', () => {
  it.skipIf(!GROQ_API_KEY)(
    'Groq answers',
    async () => {
      const provider = groqProvider(GROQ_API_KEY!, 'openai/gpt-oss-20b');
      expect(await provider.complete(request, { signal: AbortSignal.timeout(10_000) })).toMatch(/green/i);
    },
    15_000,
  );

  it.skipIf(!GEMINI_API_KEY)(
    'Gemini answers, streamed',
    async () => {
      const provider = geminiProvider(GEMINI_API_KEY!, 'gemini-3.5-flash-lite');
      const text = await provider.complete(request, {
        signal: AbortSignal.timeout(10_000),
        onToken: () => undefined,
      });
      expect(text).toMatch(/green/i);
    },
    15_000,
  );
});
