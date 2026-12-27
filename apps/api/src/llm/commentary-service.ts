import type { ServerMessage } from '@krikbuzz/contracts';
import type { LlmChain } from '@krikbuzz/core';
import type { EngineBall } from '@krikbuzz/engine';
import { z } from 'zod';
import type { MatchService } from '../match-service.js';
import { ballSheet, grounded, wicketSheet } from './facts.js';
import type { SummaryService } from './summary-service.js';

/** After a stall only the newest deliveries are worth writing about. */
const MAX_CATCH_UP = 10;
/** A rewrite that arrives later than this is of no use to anyone. */
const DEADLINE_MS = 4000;
const LINE_TOKENS = 80;
const LINE_CHARS = 220;
/** Other balls are written together: one call an over keeps within the free rate limits. */
const BATCH = 6;
const BATCH_TOKENS = 500;
const BATCH_DEADLINE_MS = 6000;

const SYSTEM = [
  'You are an excitable TV cricket commentator calling a wicket as it falls.',
  'Write one or two short, punchy sentences, under 200 characters in all.',
  'Say who is out and how, then what it means using one or two of the figures given.',
  'Use only the names and numbers given: invent no shots, fielding details or history, and never credit a run out to the bowler.',
  'Do not start with the "bowler to batter" form. Reply with the line only, no quotes.',
].join(' ');

const BATCH_SYSTEM = [
  'You are a TV cricket commentator. Write one short line, under 120 characters, for each delivery listed.',
  'Use only the names and numbers given for that delivery: invent no shots, fielding details or history.',
  'Reply with a JSON object: {"lines": ["...", "..."]}, one line per delivery, in the order given.',
].join(' ');

const Lines = z.object({ lines: z.array(z.string()) });

export interface CommentaryServiceOptions {
  matches: MatchService;
  summaries: SummaryService;
  chain: LlmChain;
  /** Whether anyone is watching the match; without it nothing is written. */
  watched?: ((matchId: string) => Promise<boolean>) | undefined;
  publish?: ((matchId: string, message: ServerMessage) => Promise<void>) | undefined;
  /** The part of the day's LLM budget commentary may use, leaving the rest to Ask and summaries. */
  share?: number;
  now?: () => number;
}

/** The LLM work that follows play: commentary and innings summaries, for watched matches only. */
export class CommentaryService {
  /** The last delivery looked at, per match. */
  private readonly seen = new Map<string, number>();
  private readonly running = new Set<Promise<void>>();
  /** Deliveries waiting to be written together, per match. */
  private readonly pending = new Map<string, EngineBall[]>();
  private readonly now: () => number;

  constructor(private readonly options: CommentaryServiceOptions) {
    this.now = options.now ?? Date.now;
  }

  async tick(): Promise<void> {
    await Promise.all(this.options.matches.list().map(({ id }) => this.follow(id)));
  }

  /** Resolves once the work started so far is done. */
  async idle(): Promise<void> {
    await Promise.all(this.running);
  }

  private async follow(matchId: string): Promise<void> {
    const engine = this.options.matches.engine(matchId);
    const head = engine.seqAt(this.now());
    // Nothing from before this process started is rewritten.
    const last = this.seen.get(matchId) ?? head;
    this.seen.set(matchId, head);
    if (head <= last) return;
    const balls = engine.balls(Math.max(last + 1, head - MAX_CATCH_UP + 1), head);
    const waiting = [...(this.pending.get(matchId) ?? []), ...balls.filter((b) => !b.wicket)];
    // Presence is asked only when there is something to write, to spare Redis.
    const due = waiting.length >= BATCH || balls.some((b) => b.inningsEnd);
    this.pending.set(matchId, due ? [] : waiting);
    const notable = balls.filter((b) => b.wicket || b.inningsEnd);
    if ((!due && notable.length === 0) || !(await this.watched(matchId))) return;
    if (due && waiting.length > 0) this.start(this.writeLines(matchId, waiting));
    for (const ball of notable) {
      if (ball.wicket) this.start(this.rewrite(matchId, ball));
      if (ball.inningsEnd) {
        this.start(this.options.summaries.ensure(matchId, ball.editionId, ball.innings));
      }
    }
  }

  private async watched(matchId: string): Promise<boolean> {
    try {
      return (await this.options.watched?.(matchId)) ?? false;
    } catch {
      return false;
    }
  }

  private async rewrite(matchId: string, ball: EngineBall): Promise<void> {
    const result = await this.options.chain.run(
      {
        system: SYSTEM,
        prompt: wicketSheet(this.options.matches.engine(matchId), ball),
        maxTokens: LINE_TOKENS,
        draft: ball.commentary,
      },
      {
        deadlineMs: DEADLINE_MS,
        share: this.options.share ?? 0.5,
        parse: (text) => {
          const line = text.replace(/\s+/g, ' ').trim();
          if (!line || line.length > LINE_CHARS) throw new Error('not one line');
          return line;
        },
      },
    );
    if (!result || result.value === ball.commentary) return;
    await this.options.publish?.(matchId, { type: 'commentary', seq: ball.seq, text: result.value });
  }

  /** A line with a number that is not in its delivery's facts is dropped for the template. */
  private async writeLines(matchId: string, balls: EngineBall[]): Promise<void> {
    const sheets = balls.map(ballSheet);
    const result = await this.options.chain.run(
      {
        system: BATCH_SYSTEM,
        prompt: sheets.map((sheet, i) => `${i + 1}) ${sheet}`).join('\n'),
        maxTokens: BATCH_TOKENS,
        json: true,
        draft: JSON.stringify({ lines: balls.map((b) => b.commentary) }),
      },
      {
        deadlineMs: BATCH_DEADLINE_MS,
        share: this.options.share ?? 0.5,
        parse: (text) => {
          const { lines } = Lines.parse(JSON.parse(text));
          if (lines.length !== balls.length) throw new Error('not a line per delivery');
          return lines;
        },
      },
    );
    for (const [i, ball] of balls.entries()) {
      const line = result?.value[i]?.replace(/\s+/g, ' ').trim();
      if (!line || line === ball.commentary || line.length > LINE_CHARS) continue;
      if (!grounded(line, sheets[i] ?? '')) continue;
      await this.options.publish?.(matchId, { type: 'commentary', seq: ball.seq, text: line });
    }
  }

  private start(work: Promise<void>): void {
    const tracked: Promise<void> = work
      .catch((error: unknown) => {
        console.error('llm: background work failed', error);
      })
      .finally(() => this.running.delete(tracked));
    this.running.add(tracked);
  }
}
