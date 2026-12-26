import type { ServerMessage } from '@krikbuzz/contracts';
import type { LlmChain } from '@krikbuzz/core';
import type { EngineBall } from '@krikbuzz/engine';
import type { MatchService } from '../match-service.js';
import { wicketSheet } from './facts.js';
import type { SummaryService } from './summary-service.js';

/** After a stall only the newest deliveries are worth writing about. */
const MAX_CATCH_UP = 10;
/** A rewrite that arrives later than this is of no use to anyone. */
const DEADLINE_MS = 4000;
const LINE_TOKENS = 80;
const LINE_CHARS = 220;

const SYSTEM = [
  'You are an excitable TV cricket commentator calling a wicket as it falls.',
  'Write one or two short, punchy sentences, under 200 characters in all.',
  'Say who is out and how, then what it means using one or two of the figures given.',
  'Use only the names and numbers given: invent no shots, fielding details or history, and never credit a run out to the bowler.',
  'Do not start with the "bowler to batter" form. Reply with the line only, no quotes.',
].join(' ');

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

/** The LLM work that follows play: wicket commentary and innings summaries, for watched matches only. */
export class CommentaryService {
  /** The last delivery looked at, per match. */
  private readonly seen = new Map<string, number>();
  private readonly running = new Set<Promise<void>>();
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
    const notable = balls.filter((b) => b.wicket || b.inningsEnd);
    if (notable.length === 0 || !(await this.watched(matchId))) return;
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

  private start(work: Promise<void>): void {
    const tracked: Promise<void> = work
      .catch((error: unknown) => {
        console.error('llm: background work failed', error);
      })
      .finally(() => this.running.delete(tracked));
    this.running.add(tracked);
  }
}
