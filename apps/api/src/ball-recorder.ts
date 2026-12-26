import type { MatchService } from './match-service.js';
import type { Store } from './store.js';

/** One over of legal balls: what is written at a time (decision 35). */
const OVER = 6;
/** Most balls in one insert, so filling a long gap does not stall the other ticks. */
const BATCH = 500;
/**
 * Newest deliveries kept per match, about 5.8 days at 2.5 s a ball. Three matches then stay near half of the
 * database's free 500 MB; older balls can still be regenerated from the seed.
 */
const KEEP = 200_000;
/** How far play moves on between two deletes of old balls. */
const PRUNE_EVERY = 1000;

export interface BallRecorderOptions {
  matches: MatchService;
  store: Store;
  now?: () => number;
  keep?: number;
}

interface Progress {
  /** The last `seq` in the database. */
  saved: number;
  prunedAt: number;
}

/**
 * Writes every bowled ball to the database. Nothing has to run while the ball is bowled: after a restart or a
 * sleep, the engine gives the same balls again and the gap is filled.
 */
export class BallRecorder {
  private readonly progress = new Map<string, Progress>();
  private readonly now: () => number;
  private readonly keep: number;
  private busy = false;

  constructor(private readonly options: BallRecorderOptions) {
    this.now = options.now ?? Date.now;
    this.keep = options.keep ?? KEEP;
  }

  /** Writes at most one batch per match. */
  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const { id } of this.options.matches.list()) await this.record(id);
    } finally {
      this.busy = false;
    }
  }

  private async record(matchId: string): Promise<void> {
    const { store, matches } = this.options;
    const engine = matches.engine(matchId);
    const head = engine.seqAt(this.now());
    if (head < 0) return;
    let progress = this.progress.get(matchId);
    if (!progress) {
      const last = await store.lastBall(matchId, head);
      // A stored ball from another time belongs to before a re-seed (decision 70): write over it.
      const saved = last && last.ts === engine.timeOf(last.seq) ? last.seq : -1;
      progress = { saved, prunedAt: -PRUNE_EVERY };
      this.progress.set(matchId, progress);
    }
    const from = Math.max(progress.saved, head - this.keep) + 1;
    if (head - from + 1 < OVER) return;
    const to = Math.min(head, from + BATCH - 1);
    await store.saveBalls(
      engine.balls(from, to).map((ball) => ({ ...ball, hubTs: engine.timeOf(ball.seq) })),
    );
    progress.saved = to;
    if (to >= this.keep && to - progress.prunedAt >= PRUNE_EVERY) {
      await store.deleteBalls(matchId, to - this.keep);
      progress.prunedAt = to;
    }
  }
}
