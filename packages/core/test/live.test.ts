import { describe, expect, it } from 'vitest';
import { geminiProvider, groqProvider, groqTranscriber } from '../src/index.js';

// Real calls that spend quota: only through `pnpm test:live`, with the keys exported (decision 63).
const { LIVE_LLM, GROQ_API_KEY, GEMINI_API_KEY } = process.env;

const request = { system: 'Answer in one word.', prompt: 'What colour is grass?', maxTokens: 20, draft: '' };

/** Mono 16-bit PCM at 16 kHz, all zeros. */
function silentWav(samples: number): Uint8Array {
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16_000, 24);
  wav.writeUInt32LE(32_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  return wav;
}

describe.skipIf(!LIVE_LLM)('real providers', () => {
  it.skipIf(!GROQ_API_KEY)(
    'Groq answers',
    async () => {
      const provider = groqProvider(GROQ_API_KEY!, 'openai/gpt-oss-20b');
      expect(await provider.complete(request, { signal: AbortSignal.timeout(10_000) })).toMatch(/green/i);
    },
    15_000,
  );

  it.skipIf(!GROQ_API_KEY)(
    'Whisper takes a recording',
    async () => {
      const transcriber = groqTranscriber(GROQ_API_KEY!, 'whisper-large-v3-turbo');
      // A second of silence: only that the call is accepted and answered with text is checked.
      const text = await transcriber.transcribe(
        { data: silentWav(16_000), type: 'audio/wav' },
        AbortSignal.timeout(10_000),
      );
      expect(typeof text).toBe('string');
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
