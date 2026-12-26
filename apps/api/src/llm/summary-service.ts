import { InningsSummary, type ServerMessage } from '@krikbuzz/contracts';
import type { LlmChain } from '@krikbuzz/core';
import { z } from 'zod';
import type { MatchService } from '../match-service.js';
import type { Store } from '../store.js';
import { type FinishedInnings, finishedInnings, inningsSheet, templateSummary } from './facts.js';

const SUMMARY_TOKENS = 400;
/** A template summary is kept this long before the model is tried again. */
const TEMPLATE_MS = 10 * 60_000;
const MAX_HELD = 200;

const Reply = z.object({
  summary: z.string().trim().min(1).max(700),
  highlights: z.array(z.string().trim().min(1).max(200)).length(3),
});

const SYSTEM = [
  'You write the summary of one finished innings of a fictional T20 cricket match.',
  'Use only the scorecard given.',
  'Reply with a JSON object: {"summary": "two or three sentences", "highlights": ["...", "...", "..."]}.',
  'Exactly three highlights, one short sentence each.',
].join(' ');

export interface SummaryServiceOptions {
  matches: MatchService;
  store: Store;
  chain: LlmChain;
  publish?: ((matchId: string, message: ServerMessage) => Promise<void>) | undefined;
  now?: () => number;
}

interface Held {
  summary: InningsSummary;
  /** Unset for a model's summary, which is final. */
  until?: number;
}

const keyOf = (editionId: string, innings: number): string => `${editionId}/${innings}`;

/** Innings summaries (decision 18): written when first needed, then kept for good. */
export class SummaryService {
  private readonly held = new Map<string, Held>();
  private readonly pending = new Map<string, Promise<InningsSummary>>();
  private readonly now: () => number;

  constructor(private readonly options: SummaryServiceOptions) {
    this.now = options.now ?? Date.now;
  }

  /** The finished innings of the current and previous edition, oldest first. */
  async list(matchId: string): Promise<InningsSummary[]> {
    return Promise.all(this.finished(matchId).map((inn) => this.of(matchId, inn)));
  }

  /** Writes the summary of one innings if it has finished and has none yet. */
  async ensure(matchId: string, editionId: string, innings: 1 | 2): Promise<void> {
    const found = this.finished(matchId).find((i) => i.editionId === editionId && i.innings === innings);
    if (found) await this.of(matchId, found);
  }

  /** What has already been written about an edition; never calls a model. */
  async known(editionId: string): Promise<string[]> {
    const found = await Promise.all(
      ([1, 2] as const).map(
        async (innings) =>
          this.held.get(keyOf(editionId, innings))?.summary ?? this.stored(editionId, innings),
      ),
    );
    return found.flatMap((s) => (s ? [s.summary] : []));
  }

  private finished(matchId: string): FinishedInnings[] {
    const engine = this.options.matches.engine(matchId);
    const head = engine.seqAt(this.now());
    const { editionId } = engine.stateAt(head);
    const n = Number(editionId.slice(editionId.lastIndexOf(':') + 1));
    return [n - 1, n].filter((i) => i > 0).flatMap((i) => finishedInnings(engine, i, head));
  }

  private of(matchId: string, inn: FinishedInnings): Promise<InningsSummary> {
    const key = keyOf(inn.editionId, inn.innings);
    const held = this.held.get(key);
    if (held && (held.until ?? Infinity) > this.now()) return Promise.resolve(held.summary);
    let pending = this.pending.get(key);
    if (!pending) {
      pending = this.write(matchId, inn).finally(() => this.pending.delete(key));
      this.pending.set(key, pending);
    }
    return pending;
  }

  private async write(matchId: string, inn: FinishedInnings): Promise<InningsSummary> {
    const { editionId, innings } = inn;
    const stored = await this.stored(editionId, innings);
    if (stored) return this.keep({ summary: stored });

    const template = templateSummary(inn);
    const result = await this.options.chain.run(
      {
        system: SYSTEM,
        prompt: inningsSheet(inn),
        maxTokens: SUMMARY_TOKENS,
        json: true,
        draft: JSON.stringify({ summary: template.summary, highlights: template.highlights }),
      },
      { parse: (text) => Reply.parse(JSON.parse(text)) },
    );
    const summary = result ? { editionId, innings, ...result.value } : template;
    if (result) {
      try {
        await this.options.store.saveSummary({ ...summary, provider: result.provider });
      } catch (error) {
        console.error(`could not save the summary of ${editionId}`, error);
      }
    }
    try {
      await this.options.publish?.(matchId, { type: 'innings_summary', ...summary });
    } catch (error) {
      console.error(`could not publish the summary of ${editionId}`, error);
    }
    return this.keep({ summary, ...(result ? {} : { until: this.now() + TEMPLATE_MS }) });
  }

  private async stored(editionId: string, innings: 1 | 2): Promise<InningsSummary | undefined> {
    try {
      const row = await this.options.store.findSummary(editionId, innings);
      return row && InningsSummary.parse(row);
    } catch (error) {
      // The database being down must not take summaries with it.
      console.error(`could not read the summary of ${editionId}`, error);
      return undefined;
    }
  }

  private keep(entry: Held): InningsSummary {
    this.held.set(keyOf(entry.summary.editionId, entry.summary.innings), entry);
    const [oldest] = this.held.keys();
    if (this.held.size > MAX_HELD && oldest !== undefined) this.held.delete(oldest);
    return entry.summary;
  }
}
