import { Governor, type ProviderLimits } from './governor.js';
import { LlmError, type LlmProvider, type LlmRequest } from './types.js';

const CALL_TIMEOUT_MS = 3000;
const DEADLINE_MS = 7000;
const RETRY_AFTER_MS = 60_000;
/** A bad key or a retired model will not fix itself soon. */
const MISCONFIGURED_MS = 10 * 60_000;
const FAILURES_TO_OPEN = 3;
const FAILING_MS = 30_000;

export interface ChainEntry {
  provider: LlmProvider;
  limits: ProviderLimits;
}

export interface LlmChainOptions {
  governor?: Governor;
  now?: () => number;
  /** For one attempt. */
  timeoutMs?: number;
}

export interface RunOptions<T> {
  /** Turns the text into a value; throwing moves on to the next provider. */
  parse: (text: string) => T;
  /** For the whole chain. */
  deadlineMs?: number;
  /** The part of each day's budget this caller may use. */
  share?: number;
  onToken?: ((text: string) => void) | undefined;
  /** Tokens already passed on belong to a failed attempt and must be dropped. */
  onReset?: (() => void) | undefined;
}

export interface LlmResult<T> {
  value: T;
  provider: string;
}

export interface ProviderStats {
  provider: string;
  answered: number;
  failed: number;
  /** Skipped because its budget was spent. */
  overBudget: number;
}

interface Breaker {
  openUntil: number;
  failures: number;
}

/** Tries each provider in order. It never throws for a provider's sake: undefined means "use the template". */
export class LlmChain {
  private readonly breakers = new Map<string, Breaker>();
  private readonly counts = new Map<string, ProviderStats>();
  private readonly governor: Governor;
  private readonly now: () => number;
  private readonly timeoutMs: number;

  constructor(
    private readonly entries: readonly ChainEntry[],
    options: LlmChainOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.governor = options.governor ?? new Governor(undefined, this.now);
    this.timeoutMs = options.timeoutMs ?? CALL_TIMEOUT_MS;
  }

  /** Calls so far, per provider in the chain's order. */
  stats(): ProviderStats[] {
    return this.entries.map(({ provider }) => ({ ...this.count(provider.name) }));
  }

  private count(provider: string): ProviderStats {
    let count = this.counts.get(provider);
    if (!count) this.counts.set(provider, (count = { provider, answered: 0, failed: 0, overBudget: 0 }));
    return count;
  }

  async run<T>(request: LlmRequest, options: RunOptions<T>): Promise<LlmResult<T> | undefined> {
    const deadline = this.now() + (options.deadlineMs ?? DEADLINE_MS);
    for (const entry of this.entries) {
      const result = await this.attempt(entry, request, options, deadline);
      if (result) return result;
      if (this.now() >= deadline) break;
    }
    return undefined;
  }

  /** One provider: the call and, after a passing fault, one retry. */
  private async attempt<T>(
    { provider, limits }: ChainEntry,
    request: LlmRequest,
    { parse, share, onToken, onReset }: RunOptions<T>,
    deadline: number,
  ): Promise<LlmResult<T> | undefined> {
    const { name } = provider;
    let breaker = this.breakers.get(name);
    if (!breaker) this.breakers.set(name, (breaker = { openUntil: 0, failures: 0 }));

    for (let tries = 0; tries < 2; tries++) {
      const left = deadline - this.now();
      if (left <= 0 || breaker.openUntil > this.now()) return undefined;
      if (!(await this.governor.take(name, limits, share))) {
        this.count(name).overBudget += 1;
        return undefined;
      }

      // An object, so the callback's write is seen by the type checker.
      const sent = { tokens: false };
      let text: string;
      try {
        text = await provider.complete(request, {
          signal: AbortSignal.timeout(Math.min(this.timeoutMs, left)),
          onToken:
            onToken &&
            ((piece) => {
              sent.tokens = true;
              onToken(piece);
            }),
        });
      } catch (error) {
        this.count(name).failed += 1;
        if (sent.tokens) onReset?.();
        console.warn(`llm: ${name}: ${error instanceof Error ? error.message : String(error)}`);
        const status = error instanceof LlmError ? error.status : undefined;
        if (status === 429) {
          breaker.openUntil = this.now() + ((error as LlmError).retryAfterMs ?? RETRY_AFTER_MS);
          return undefined;
        }
        if (status !== undefined && status >= 400 && status < 500 && status !== 408) {
          if (status === 401 || status === 403 || status === 404) {
            breaker.openUntil = this.now() + MISCONFIGURED_MS;
          }
          return undefined;
        }
        breaker.failures += 1;
        if (breaker.failures >= FAILURES_TO_OPEN) breaker.openUntil = this.now() + FAILING_MS;
        continue;
      }
      breaker.failures = 0;
      try {
        const value = parse(text);
        this.count(name).answered += 1;
        return { value, provider: name };
      } catch {
        this.count(name).failed += 1;
        // An answer we cannot use: asking the same model again would rarely help.
        if (sent.tokens) onReset?.();
        console.warn(`llm: ${name}: unusable answer`);
        return undefined;
      }
    }
    return undefined;
  }
}
