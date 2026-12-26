import { describe, expect, it, vi } from 'vitest';
import { readAnswer } from '../src/lib/ask';

/** Splits the stream at awkward places, as a network does. */
const inPieces = (text: string, size = 7) =>
  new Response(
    new ReadableStream({
      start(controller) {
        const bytes = new TextEncoder().encode(text);
        for (let i = 0; i < bytes.length; i += size) controller.enqueue(bytes.slice(i, i + size));
        controller.close();
      },
    }),
  );

const event = (name: string, data: object) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

describe('the answer stream', () => {
  it('shows tokens as they come, drops them on reset and ends with the whole answer', async () => {
    const onText = vi.fn();
    const stream =
      event('token', { text: 'Wrong ' }) +
      event('reset', {}) +
      event('token', { text: 'Pune ₹ ' }) +
      event('done', { answer: 'Pune ₹ lead.' });
    expect(await readAnswer(inPieces(stream), onText)).toBe('Pune ₹ lead.');
    expect(onText.mock.calls.map(([t]) => t as string)).toEqual(['Wrong ', '', 'Pune ₹ ']);
  });

  it('fails when the stream stops short', async () => {
    await expect(readAnswer(inPieces(event('token', { text: 'a' })), vi.fn())).rejects.toThrow('cut off');
  });
});
