import { LlmError } from './types.js';

export type Fetch = typeof fetch;

/** Throws an `LlmError` for any answer but 2xx. The body is not quoted: it can echo the prompt. */
export function checkStatus(name: string, response: Response): void {
  if (response.ok) return;
  const seconds = Number(response.headers.get('retry-after') ?? NaN);
  throw new LlmError(
    `${name} answered ${response.status}`,
    response.status,
    Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined,
  );
}

/** The JSON of each `data:` line of a server-sent event stream. */
export async function* sseData(response: Response): AsyncGenerator {
  if (!response.body) return;
  const decoder = new TextDecoder();
  let held = '';
  for await (const chunk of response.body as ReadableStream<Uint8Array>) {
    held += decoder.decode(chunk, { stream: true });
    const lines = held.split('\n');
    held = lines.pop() ?? '';
    for (const line of lines) {
      const data = parseData(line);
      if (data !== undefined) yield data;
    }
  }
  const last = parseData(held + decoder.decode());
  if (last !== undefined) yield last;
}

function parseData(line: string): unknown {
  if (!line.startsWith('data:')) return undefined;
  const text = line.slice(5).trim();
  if (text === '' || text === '[DONE]') return undefined;
  return JSON.parse(text) as unknown;
}
