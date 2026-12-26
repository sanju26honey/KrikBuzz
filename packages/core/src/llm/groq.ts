import { checkStatus, type Fetch, sseData } from './http.js';
import type { LlmProvider } from './types.js';

const URL = 'https://api.groq.com/openai/v1/chat/completions';
/** gpt-oss reasons before answering, and that may count against the token limit. */
const REASONING_ROOM = 512;

interface Chunk {
  choices?: { message?: { content?: string | null }; delta?: { content?: string | null } }[];
}

export function groqProvider(apiKey: string, model: string, fetcher: Fetch = fetch): LlmProvider {
  const name = `groq:${model}`;
  const reasons = model.includes('gpt-oss');
  return {
    name,
    async complete({ system, prompt, maxTokens, json }, { signal, onToken }) {
      const response = await fetcher(URL, {
        method: 'POST',
        signal,
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: prompt },
          ],
          max_completion_tokens: maxTokens + (reasons ? REASONING_ROOM : 0),
          ...(reasons ? { reasoning_effort: 'low', include_reasoning: false } : {}),
          ...(json ? { response_format: { type: 'json_object' } } : {}),
          ...(onToken ? { stream: true } : {}),
        }),
      });
      checkStatus(name, response);
      if (!onToken) {
        const body = (await response.json()) as Chunk;
        return body.choices?.[0]?.message?.content ?? '';
      }
      let text = '';
      for await (const data of sseData(response)) {
        const piece = (data as Chunk).choices?.[0]?.delta?.content;
        if (!piece) continue;
        text += piece;
        onToken(piece);
      }
      return text;
    },
  };
}
