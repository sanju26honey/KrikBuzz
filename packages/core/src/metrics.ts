/** Latency histograms and the Prometheus text format (decisions 26 and 33). */
import type { LatencySummary } from '@krikbuzz/contracts';

const MAX_MS = 60_000;

/** Every millisecond up to 10, then 20% steps: percentiles stay within a fifth of the truth. */
const BOUNDS: readonly number[] = (() => {
  const bounds = Array.from({ length: 11 }, (_, ms) => ms);
  let last = 10;
  while (last < MAX_MS) bounds.push((last = Math.min(MAX_MS, Math.ceil(last * 1.2))));
  return bounds;
})();

export class Histogram {
  /** One more than the bounds: the last holds everything above them. */
  private readonly counts = new Array<number>(BOUNDS.length + 1).fill(0);
  private total = 0;
  private sum = 0;

  record(ms: number): void {
    const value = Math.max(0, ms);
    const at = BOUNDS.findIndex((bound) => value <= bound);
    const index = at === -1 ? BOUNDS.length : at;
    this.counts[index] = (this.counts[index] ?? 0) + 1;
    this.total += 1;
    this.sum += value;
  }

  /** The upper bound of the bucket holding that share of the samples; 0 with none. */
  quantile(q: number): number {
    const rank = Math.ceil(q * this.total);
    let seen = 0;
    for (let i = 0; i < BOUNDS.length; i++) {
      seen += this.counts[i] ?? 0;
      if (seen >= rank && seen > 0) return BOUNDS[i] ?? MAX_MS;
    }
    return this.total === 0 ? 0 : MAX_MS;
  }

  summary(): LatencySummary {
    return { count: this.total, p50: this.quantile(0.5), p99: this.quantile(0.99) };
  }

  /** Cumulative `_bucket`, `_sum` and `_count` samples. */
  samples(name: string, labels: Labels = {}): string[] {
    let seen = 0;
    const lines = BOUNDS.map((bound, i) => {
      seen += this.counts[i] ?? 0;
      return sample(`${name}_bucket`, { ...labels, le: String(bound) }, seen);
    });
    return [
      ...lines,
      sample(`${name}_bucket`, { ...labels, le: '+Inf' }, this.total),
      sample(`${name}_sum`, labels, this.sum),
      sample(`${name}_count`, labels, this.total),
    ];
  }
}

export type Labels = Record<string, string>;

function sample(name: string, labels: Labels, value: number): string {
  const inner = Object.entries(labels)
    .map(([key, v]) => `${key}="${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`)
    .join(',');
  return `${name}${inner ? `{${inner}}` : ''} ${value}`;
}

export interface Metric {
  name: string;
  help: string;
  type: 'counter' | 'gauge' | 'histogram';
  samples: [labels: Labels, value: number | Histogram][];
}

export const PROMETHEUS_TYPE = 'text/plain; version=0.0.4; charset=utf-8';

export function prometheus(metrics: readonly Metric[]): string {
  const lines = metrics.flatMap(({ name, help, type, samples }) => [
    `# HELP ${name} ${help}`,
    `# TYPE ${name} ${type}`,
    ...samples.flatMap(([labels, value]) =>
      value instanceof Histogram ? value.samples(name, labels) : [sample(name, labels, value)],
    ),
  ]);
  return `${lines.join('\n')}\n`;
}
