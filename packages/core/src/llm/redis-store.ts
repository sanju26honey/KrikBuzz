import { connect } from '../redis.js';
import { memoryCache, type TtlCache } from './cache.js';
import { type Counters, memoryCounters } from './governor.js';

/** Governor counters and LLM caches in Redis; this process's memory stands in while Redis is away. */
export function redisLlmStore(url: string): { counters: Counters; cache: TtlCache; close: () => void } {
  const redis = connect(url, 500);
  const spare = { counters: memoryCounters(), cache: memoryCache() };
  return {
    counters: {
      async add(key, delta, ttlSeconds) {
        try {
          const replies = await redis.multi().incrby(key, delta).expire(key, ttlSeconds).exec();
          const total = replies?.[0]?.[1];
          if (typeof total === 'number') return total;
        } catch {
          // Counted here instead.
        }
        return spare.counters.add(key, delta, ttlSeconds);
      },
    },
    cache: {
      async get(key) {
        try {
          return (await redis.get(key)) ?? undefined;
        } catch {
          return spare.cache.get(key);
        }
      },
      async set(key, value, ttlSeconds) {
        try {
          await redis.set(key, value, 'EX', ttlSeconds);
        } catch {
          await spare.cache.set(key, value, ttlSeconds);
        }
      },
    },
    close: () => {
      redis.disconnect();
    },
  };
}
