import type { HubReactionsMsg } from '@krikbuzz/contracts';
import { describe, expect, it, vi } from 'vitest';
import { createReactionExchange } from '../src/index.js';

const { REDIS_URL } = process.env;

// A real Redis: the service container in CI, or the devbox when its URL is exported.
describe.skipIf(!REDIS_URL)('reaction exchange', () => {
  it('delivers one hub’s counts to another', async () => {
    const match = `test-${Date.now()}`;
    const heard: HubReactionsMsg[] = [];
    const a = createReactionExchange(REDIS_URL!, [match], () => undefined);
    const b = createReactionExchange(REDIS_URL!, [match], (_id, message) => heard.push(message));
    const message = { hubId: 'a', balls: [{ seq: 1, counts: { '🔥': 2, '😱': 0, '👏': 0 } }] };
    try {
      await vi.waitFor(async () => {
        await a.publish(match, message);
        expect(heard[0]).toEqual(message);
      });
    } finally {
      a.close();
      b.close();
    }
  });
});
