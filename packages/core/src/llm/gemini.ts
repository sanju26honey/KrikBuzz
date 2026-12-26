import { checkStatus, type Fetch, sseData } from './http.js';
import type { LlmProvider } from './types.js';

const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
/** Gemini 3 cannot switch thinking off, and it counts against the token limit. */
const THINKING_ROOM = 512;

interface Chunk {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[];
}

const textOf = (chunk: Chunk): string =>
  (chunk.candidates?.[0]?.content?.parts ?? [])
    .filter((part) => !part.thought)
    .map((part) => part.text ?? '')
    .join('');

/** The least thinking each generation accepts; older models reject the setting altogether. */
function thinking(model: string): object {
  if (!model.startsWith('gemini-3')) return {};
  return { thinkingConfig: { thinkingLevel: model.startsWith('gemini-3.8') ? 'LOW' : 'MINIMAL' } };
}

export function geminiProvider(apiKey: string, model: string, fetcher: Fetch = fetch): LlmProvider {
  const name = `gemini:${model}`;
  return {
    name,
    async complete({ system, prompt, maxTokens, json }, { signal, onToken }) {
      const method = onToken ? 'streamGenerateContent?alt=sse' : 'generateContent';
      const response = await fetcher(`${BASE}/${encodeURIComponent(model)}:${method}`, {
        method: 'POST',
        signal,
        // In a header, so the key never shows up in a logged URL.
        headers: { 'x-goog-api-key': apiKey, 'content-type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            maxOutputTokens: maxTokens + THINKING_ROOM,
            ...thinking(model),
            ...(json ? { responseMimeType: 'application/json' } : {}),
          },
        }),
      });
      checkStatus(name, response);
      if (!onToken) return textOf((await response.json()) as Chunk);
      let text = '';
      for await (const data of sseData(response)) {
        const piece = textOf(data as Chunk);
        if (!piece) continue;
        text += piece;
        onToken(piece);
      }
      return text;
    },
  };
}
