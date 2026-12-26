export interface TtlCache {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
}

const MAX_ENTRIES = 1000;

export function memoryCache(now: () => number = Date.now): TtlCache {
  const held = new Map<string, { value: string; expiresAt: number }>();
  return {
    get(key) {
      const hit = held.get(key);
      return Promise.resolve(hit && hit.expiresAt > now() ? hit.value : undefined);
    },
    set(key, value, ttlSeconds) {
      held.delete(key);
      held.set(key, { value, expiresAt: now() + ttlSeconds * 1000 });
      const [oldest] = held.keys();
      if (held.size > MAX_ENTRIES && oldest !== undefined) held.delete(oldest);
      return Promise.resolve();
    },
  };
}
