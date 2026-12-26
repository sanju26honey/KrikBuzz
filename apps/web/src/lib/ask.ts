/** `POST /ask?stream=1`: server-sent events, read from the response body as they arrive. */
import { AskStreamEvent, ErrorResponse } from '@krikbuzz/contracts';
import { ApiFailure } from './api';

const BASE = process.env.NEXT_PUBLIC_API_URL ?? '';
const TIMEOUT_MS = 15_000;

/** The events of one `event:` / `data:` block; anything else is ignored. */
function parseBlock(block: string): AskStreamEvent | undefined {
  const field = (name: string) =>
    block
      .split('\n')
      .find((line) => line.startsWith(`${name}: `))
      ?.slice(name.length + 2);
  const data = field('data');
  if (data === undefined) return undefined;
  const parsed = AskStreamEvent.safeParse({ event: field('event'), data: JSON.parse(data) as unknown });
  return parsed.success ? parsed.data : undefined;
}

/** Calls `onText` with the answer so far, and resolves with the whole one. */
export async function readAnswer(response: Response, onText: (text: string) => void): Promise<string> {
  if (!response.body) throw new Error('no answer');
  const decoder = new TextDecoder();
  let held = '';
  let shown = '';
  for await (const chunk of response.body as ReadableStream<Uint8Array>) {
    held += decoder.decode(chunk, { stream: true });
    const blocks = held.split('\n\n');
    held = blocks.pop() ?? '';
    for (const block of blocks) {
      const message = parseBlock(block);
      if (!message) continue;
      if (message.event === 'done') return message.data.answer;
      shown = message.event === 'reset' ? '' : shown + message.data.text;
      onText(shown);
    }
  }
  throw new Error('the answer was cut off');
}

export async function askMatch(
  matchId: string,
  token: string,
  question: string,
  onText: (text: string) => void,
): Promise<string> {
  const response = await fetch(`${BASE}/api/matches/${matchId}/ask?stream=1`, {
    method: 'POST',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ question }),
  });
  if (!response.ok) {
    const failure = ErrorResponse.safeParse(await response.json().catch(() => null));
    throw new ApiFailure(
      response.status,
      failure.success ? failure.data.error.message : 'That did not work. Try again.',
    );
  }
  return readAnswer(response, onText);
}
