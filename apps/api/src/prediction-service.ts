import {
  bucketForRuns,
  type LeaderboardResponse,
  type LeaderboardScope,
  type MyPredictionsResponse,
  type Prediction,
  PREDICTION_BUCKETS,
  type PredictionBucket,
  type PredictionRequest,
  type ServerMessage,
} from '@krikbuzz/contracts';
import { type EngineBall, type MatchEngine } from '@krikbuzz/engine';
import { ApiError } from './errors.js';
import type { MatchService } from './match-service.js';
import type { OverKey, PredictionRecord, Store } from './store.js';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const BOARD_SIZE = 50;
const CACHE_MS = 1000;

export interface PredictionServiceOptions {
  matches: MatchService;
  store: Store;
  /** Sends a result to the hubs, which pass it on to their fans. */
  publish?: ((matchId: string, message: ServerMessage) => Promise<void>) | undefined;
  now?: () => number;
}

interface Pending extends OverKey {
  /** The crowd split has been published. */
  announced?: boolean;
}

interface MatchPicks {
  pending: Map<string, Pending>;
  /** Serialises settlement, so each result is published once. */
  queue: Promise<unknown>;
  boards: Map<LeaderboardScope, { at: number; value: Promise<LeaderboardResponse> }>;
}

const keyOf = ({ editionId, innings, over }: OverKey): string => `${editionId}/${innings}/${over}`;
const editionNumber = (editionId: string): number => Number(editionId.slice(editionId.lastIndexOf(':') + 1));

/** The delivery due now; undefined before the first one. */
function latest(engine: MatchEngine, head: number): EngineBall | undefined {
  return engine.balls(head, head)[0];
}

/** Whether the over's first delivery has been bowled, or never can be. */
function started(last: EngineBall | undefined, { innings, over }: PredictionRequest): boolean {
  if (!last || innings > last.innings) return false;
  if (innings < last.innings) return true;
  return last.inningsEnd === true || over <= last.over;
}

/**
 * Picks, their settlement and the leaderboards. The result of an over is read back from the deterministic
 * engine, so it can be settled at any later time (decision 21).
 */
export class PredictionService {
  private readonly matches = new Map<string, MatchPicks>();
  private readonly now: () => number;

  constructor(private readonly options: PredictionServiceOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Picks up what was still unsettled when the API last stopped. */
  async load(): Promise<void> {
    for (const { id } of this.options.matches.list()) {
      for (const over of await this.options.store.unsettledOvers(id)) {
        this.state(id).pending.set(keyOf(over), over);
      }
    }
  }

  async predict(matchId: string, userId: string, request: PredictionRequest): Promise<Prediction> {
    const { engine, head } = this.head(matchId);
    const last = latest(engine, head);
    if (last?.inningsEnd && last.innings === 2) {
      throw new ApiError('conflict', 'this match is over, the next one starts in a moment');
    }
    if (started(last, request)) throw new ApiError('conflict', 'that over has already started');
    const { editionId } = engine.stateAt(head);
    const key = { editionId, innings: request.innings, over: request.over };
    const saved = await this.options.store.savePrediction({ ...request, ...key, userId, matchId });
    if (!saved) throw new ApiError('conflict', 'that over is already settled');
    const { pending } = this.state(matchId);
    if (!pending.has(keyOf(key))) pending.set(keyOf(key), key);
    return { ...request, editionId, points: null, status: 'open' };
  }

  async mine(matchId: string, userId: string): Promise<MyPredictionsResponse> {
    // Before settling, so that an unknown match is a 404 and leaves nothing behind.
    this.options.matches.engine(matchId);
    await this.settle(matchId);
    const { engine, head } = this.head(matchId);
    const last = latest(engine, head);
    const { editionId } = engine.stateAt(head);
    // The previous edition too: the next one starts seconds after the last over is decided.
    const n = editionNumber(editionId);
    const ids = [...(n > 1 ? [`${matchId}:${engine.config.epochId}:${n - 1}`] : []), editionId];
    const rows = (
      await Promise.all(
        ids.map(async (id) =>
          (await this.options.store.userPredictions(userId, id)).map((row) => ({ ...row, editionId: id })),
        ),
      )
    ).flat();
    const status = (row: PredictionRecord & { editionId: string }): Prediction['status'] => {
      if (row.voided) return 'void';
      if (row.points !== null) return row.points > 0 ? 'won' : 'lost';
      return row.editionId !== editionId || started(last, row) ? 'locked' : 'open';
    };
    return {
      editionId,
      predictions: rows.map((row) => ({
        editionId: row.editionId,
        innings: row.innings,
        over: row.over,
        bucket: row.bucket,
        points: row.points,
        status: status(row),
      })),
    };
  }

  /** Settles anything finished first, so a reader never sees a stale board. */
  async leaderboard(matchId: string, scope: LeaderboardScope): Promise<LeaderboardResponse> {
    await this.settle(matchId);
    const { boards } = this.state(matchId);
    const hit = boards.get(scope);
    if (hit && this.now() - hit.at < CACHE_MS) return hit.value;
    const value = this.board(matchId, scope);
    boards.set(scope, { at: this.now(), value });
    value.catch(() => boards.delete(scope));
    return value;
  }

  /** Locks and settles whatever is due, in every match. Costs no database call when nothing is. */
  async tick(): Promise<void> {
    await Promise.all(this.options.matches.list().map(({ id }) => this.settle(id)));
  }

  private async board(matchId: string, scope: LeaderboardScope): Promise<LeaderboardResponse> {
    const { engine, head } = this.head(matchId);
    const { editionId } = engine.stateAt(head);
    const filter = scope === 'match' ? { editionId } : { since: new Date(this.now() - WEEK_MS) };
    const rows = await this.options.store.standings(matchId, filter, BOARD_SIZE);
    let rank = 0;
    const entries = rows.map((row, i) => {
      // Shared rank on a tie: 1, 1, 3.
      if (row.points !== rows[i - 1]?.points) rank = i + 1;
      return { rank, ...row };
    });
    return { scope, ...(scope === 'match' ? { editionId } : {}), entries };
  }

  private settle(matchId: string): Promise<void> {
    const state = this.state(matchId);
    const run = state.queue.then(() => this.settleDue(matchId, state));
    state.queue = run.catch(() => undefined);
    return run;
  }

  private async settleDue(matchId: string, { pending, boards }: MatchPicks): Promise<void> {
    if (pending.size === 0) return;
    const { engine, head } = this.head(matchId);
    const current = engine.stateAt(head).editionId;
    const editions = new Map<number, EngineBall[]>();
    let settled = false;

    // Only what was pending when `head` was read: a pick added meanwhile may be in a newer edition.
    for (const [key, over] of [...pending]) {
      const n = editionNumber(over.editionId);
      // A re-seeded match has new edition ids; picks from the old seeding can no longer be replayed.
      if (!over.editionId.startsWith(`${matchId}:${engine.config.epochId}:`)) continue;
      let balls = editions.get(n);
      if (!balls) editions.set(n, (balls = engine.editionBalls(n, head)));

      const own = balls.filter((b) => b.innings === over.innings && b.over === over.over);
      const first = own[0];
      const complete = own.some((b) => b.ball === 6);
      const cutShort =
        !complete &&
        (over.editionId !== current ||
          balls.some((b) => b.innings === over.innings && b.inningsEnd === true));

      if (first && !over.announced && !cutShort) {
        await this.announce(matchId, over, first.seq);
        over.announced = true;
      }
      if (!complete && !cutShort) continue;

      const runs = own.reduce((sum, b) => sum + b.runs + b.extras, 0);
      const winner: PredictionBucket | null = complete ? bucketForRuns(runs) : null;
      const at = engine.timeOf(own.at(-1)?.seq ?? balls.at(-1)?.seq ?? head);
      const count = await this.options.store.settleOver(over, winner, new Date(at));
      pending.delete(key);
      if (count === 0) continue;
      settled = true;
      await this.send(matchId, {
        type: 'prediction_result',
        editionId: over.editionId,
        innings: over.innings,
        over: over.over,
        ...(winner === null ? {} : { runs, bucket: winner }),
        void: winner === null,
      });
    }

    if (!settled) return;
    boards.clear();
    const { editionId = current, entries } = await this.board(matchId, 'match');
    await this.send(matchId, { type: 'leaderboard', editionId, entries });
  }

  private async announce(matchId: string, over: OverKey, locksAtSeq: number): Promise<void> {
    const picks = await this.options.store.overPicks(over);
    const total = Object.values(picks).reduce((sum, n) => sum + n, 0);
    if (total === 0) return;
    const share = (bucket: PredictionBucket) => (picks[bucket] ?? 0) / total;
    await this.send(matchId, {
      type: 'prediction_window',
      editionId: over.editionId,
      innings: over.innings,
      over: over.over,
      open: false,
      locksAtSeq,
      crowdSplit: Object.fromEntries(PREDICTION_BUCKETS.map((b) => [b, share(b)])) as Record<
        PredictionBucket,
        number
      >,
    });
  }

  /** A lost message only delays the screen: fans also fetch over REST. */
  private async send(matchId: string, message: ServerMessage): Promise<void> {
    try {
      await this.options.publish?.(matchId, message);
    } catch (error) {
      console.error(`could not publish ${message.type} of ${matchId}`, error);
    }
  }

  private head(matchId: string): { engine: MatchEngine; head: number } {
    const engine = this.options.matches.engine(matchId);
    return { engine, head: engine.seqAt(this.now()) };
  }

  private state(matchId: string): MatchPicks {
    let state = this.matches.get(matchId);
    if (!state) {
      state = { pending: new Map(), queue: Promise.resolve(), boards: new Map() };
      this.matches.set(matchId, state);
    }
    return state;
  }
}
