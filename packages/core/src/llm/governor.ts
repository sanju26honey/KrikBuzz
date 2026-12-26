export interface ProviderLimits {
  rpm: number;
  rpd: number;
}

/** Counters that expire. `add` returns the new total. */
export interface Counters {
  add(key: string, delta: number, ttlSeconds: number): Promise<number>;
}

export function memoryCounters(now: () => number = Date.now): Counters {
  const held = new Map<string, { value: number; expiresAt: number }>();
  return {
    add(key, delta, ttlSeconds) {
      const time = now();
      for (const [k, v] of held) if (v.expiresAt <= time) held.delete(k);
      const entry = held.get(key) ?? { value: 0, expiresAt: time + ttlSeconds * 1000 };
      entry.value += delta;
      held.set(key, entry);
      return Promise.resolve(entry.value);
    },
  };
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** The gatekeeper before every LLM call: per-minute and per-day budgets for each provider and model. */
export class Governor {
  constructor(
    private readonly counters: Counters = memoryCounters(),
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Books one call, or returns false when the budget is spent. `share` below 1 leaves the rest of the day's
   * budget to more important callers.
   */
  async take(name: string, { rpm, rpd }: ProviderLimits, share = 1): Promise<boolean> {
    const time = this.now();
    const minute = `gov:${name}:rpm:${Math.floor(time / MINUTE)}`;
    const day = `gov:${name}:rpd:${Math.floor(time / DAY)}`;
    if ((await this.counters.add(minute, 1, 120)) <= rpm) {
      if ((await this.counters.add(day, 1, 2 * 24 * 60 * 60)) <= Math.floor(rpd * share)) return true;
      // A refused call costs nothing, or low-priority refusals would eat the budget of the others.
      await this.counters.add(day, -1, 2 * 24 * 60 * 60);
    }
    await this.counters.add(minute, -1, 120);
    return false;
  }
}
