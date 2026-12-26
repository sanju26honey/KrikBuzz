/** What `/status` and the API's `/metrics` report (decisions 26, 33, 37). */
import { HubStatus, type StatusResponse } from '@krikbuzz/contracts';
import { Histogram, type LlmChain, type Metric, prometheus } from '@krikbuzz/core';
import type { MatchService } from './match-service.js';
import type { PushService } from './push/service.js';

const HUB_TIMEOUT_MS = 1500;
/** However often `/status` is asked, each hub is asked at most this often. */
const HUB_CACHE_MS = 2000;
const UPSTASH_CACHE_MS = 5 * 60_000;
/** The free plan's commands a month (section 14a). */
export const UPSTASH_MONTHLY_LIMIT = 500_000;

export interface UpstashAccount {
  email: string;
  apiKey: string;
  databaseId: string;
}

export interface StatusOptions {
  matches: MatchService;
  chain: LlmChain;
  push?: PushService | undefined;
  hubs: readonly { name: string; url: string }[];
  edgeKey?: string | undefined;
  upstash?: UpstashAccount | undefined;
  fetcher?: typeof fetch;
  now?: () => number;
}

export class StatusService {
  private readonly now: () => number;
  private readonly fetcher: typeof fetch;
  private readonly startedAt: number;
  private readonly requests = new Map<string, { route: string; status: string; count: number }>();
  private readonly duration = new Histogram();
  private hubs?: { at: number; value: Promise<StatusResponse['hubs']> };
  private upstash?: { at: number; value: Promise<StatusResponse['api']['upstash']> };

  constructor(private readonly options: StatusOptions) {
    this.now = options.now ?? Date.now;
    this.fetcher = options.fetcher ?? fetch;
    this.startedAt = this.now();
  }

  /** Counts one finished request. */
  observe(route: string, status: number, ms: number): void {
    const key = `${route} ${status}`;
    const held = this.requests.get(key);
    if (held) held.count += 1;
    else this.requests.set(key, { route, status: String(status), count: 1 });
    this.duration.record(ms);
  }

  async status(): Promise<StatusResponse> {
    const [hubs, upstash] = await Promise.all([this.askHubs(), this.askUpstash()]);
    const { matches, chain, push } = this.options;
    return {
      api: {
        uptimeSeconds: Math.floor((this.now() - this.startedAt) / 1000),
        matches: matches.list().map(({ id }) => ({ id, seq: matches.engine(id).seqAt(this.now()) })),
        llm: chain.stats(),
        push: push?.stats() ?? null,
        upstash,
      },
      hubs,
    };
  }

  /** The API's own figures; each hub serves its own `/metrics`. */
  async metrics(): Promise<string> {
    const { api } = await this.status();
    const gauge = (name: string, help: string, value: number): Metric => ({
      name,
      help,
      type: 'gauge',
      samples: [[{}, value]],
    });
    const perProvider = (name: string, help: string, key: 'answered' | 'failed' | 'overBudget'): Metric => ({
      name,
      help,
      type: 'counter',
      samples: api.llm.map((p) => [{ provider: p.provider }, p[key]]),
    });
    return prometheus([
      gauge('krikbuzz_api_uptime_seconds', 'Seconds since the API started.', api.uptimeSeconds),
      {
        name: 'krikbuzz_api_requests_total',
        help: 'Requests answered, by route and status.',
        type: 'counter',
        samples: [...this.requests.values()].map(({ route, status, count }) => [{ route, status }, count]),
      },
      {
        name: 'krikbuzz_api_request_ms',
        help: 'Time to answer a request.',
        type: 'histogram',
        samples: [[{}, this.duration]],
      },
      perProvider('krikbuzz_llm_answered_total', 'LLM calls that gave a usable answer.', 'answered'),
      perProvider('krikbuzz_llm_failed_total', 'LLM calls that failed or were unusable.', 'failed'),
      perProvider('krikbuzz_llm_over_budget_total', 'Calls skipped, budget spent.', 'overBudget'),
      ...(api.push
        ? [
            gauge('krikbuzz_push_subscriptions', 'Match alerts switched on.', api.push.subscriptions),
            gauge('krikbuzz_push_sent', 'Notifications delivered since start.', api.push.sent),
            gauge('krikbuzz_push_failed', 'Notifications not delivered since start.', api.push.failed),
          ]
        : []),
      ...(api.upstash
        ? [gauge('krikbuzz_upstash_commands_month', 'Upstash commands this month.', api.upstash.commands)]
        : []),
    ]);
  }

  private askHubs(): Promise<StatusResponse['hubs']> {
    if (this.hubs && this.now() - this.hubs.at < HUB_CACHE_MS) return this.hubs.value;
    const { edgeKey } = this.options;
    const value = Promise.all(
      this.options.hubs.map(async ({ name, url }) => {
        try {
          const response = await this.fetcher(new URL('/status', url), {
            headers: edgeKey === undefined ? {} : { 'x-edge-key': edgeKey },
            signal: AbortSignal.timeout(HUB_TIMEOUT_MS),
          });
          if (!response.ok) return { name, status: null };
          return { name, status: HubStatus.parse(await response.json()) };
        } catch {
          return { name, status: null };
        }
      }),
    );
    this.hubs = { at: this.now(), value };
    return value;
  }

  private askUpstash(): Promise<StatusResponse['api']['upstash']> {
    const account = this.options.upstash;
    if (!account) return Promise.resolve(null);
    if (this.upstash && this.now() - this.upstash.at < UPSTASH_CACHE_MS) return this.upstash.value;
    const value = this.commands(account);
    this.upstash = { at: this.now(), value };
    return value;
  }

  private async commands({ email, apiKey, databaseId }: UpstashAccount) {
    try {
      const response = await this.fetcher(
        `https://api.upstash.com/v2/redis/stats/${encodeURIComponent(databaseId)}`,
        {
          headers: { authorization: `Basic ${Buffer.from(`${email}:${apiKey}`).toString('base64')}` },
          signal: AbortSignal.timeout(HUB_TIMEOUT_MS),
        },
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = (await response.json()) as { total_monthly_requests?: unknown };
      const commands = body.total_monthly_requests;
      if (typeof commands !== 'number' || !Number.isInteger(commands) || commands < 0) {
        throw new Error('no monthly total in the answer');
      }
      return { commands, limit: UPSTASH_MONTHLY_LIMIT };
    } catch (error) {
      console.warn(`upstash usage: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }
}
