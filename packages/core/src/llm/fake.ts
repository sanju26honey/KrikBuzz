import { LlmError, type LlmProvider, type LlmRequest } from './types.js';

export type FakeReply = (request: LlmRequest) => string | Promise<string>;

/** A stand-in that needs no key. It answers with the template's draft unless told otherwise. */
export function fakeProvider(model = 'echo', reply: FakeReply = (r) => r.draft): LlmProvider {
  return {
    name: `fake:${model}`,
    async complete(request, { signal, onToken }) {
      signal.throwIfAborted();
      const aborted = new Promise<never>((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          reject(new LlmError(`fake:${model} timed out`));
        });
      });
      const text = await Promise.race([Promise.resolve().then(() => reply(request)), aborted]);
      if (onToken) for (const word of text.split(/(?<= )/)) onToken(word);
      return text;
    },
  };
}

/** For `reply`: refuse as a real provider does when out of quota. */
export const rateLimited = (retryAfterMs?: number) => (): never => {
  throw new LlmError('rate limited', 429, retryAfterMs);
};

/** For `reply`: never answer, so the caller's timeout has to. */
export const hang = (): Promise<string> => new Promise<string>(() => undefined);
