import {
  type BallsQuery,
  type BallsResponse,
  LIMITS,
  type MatchSummary,
  type SimulateRequest,
  type SimulateResponse,
  type TimelineEntry,
} from '@krikbuzz/contracts';
import type { TimelinePublisher } from '@krikbuzz/core';
import { type MatchConfig, MatchEngine } from '@krikbuzz/engine';
import { ApiError } from './errors.js';
import type { Store } from './store.js';

/** `demo` must keep bowling at least one ball every 3 s (decision 52). */
const DEMO_ID = 'demo';
const DEMO_MAX_INTERVAL_MS = 3000;
/** Overrides take effect this many balls ahead, so the hubs apply them on the same ball. */
const LEAD_BALLS = 2;

interface Match {
  engine: MatchEngine;
  timeline: TimelineEntry[];
  /** Serialises admin changes, so each one is planned against the one before. */
  queue: Promise<unknown>;
}

export interface MatchServiceOptions {
  matches: MatchConfig[];
  store: Store;
  publisher?: TimelinePublisher | undefined;
  now?: () => number;
}

export class MatchService {
  private readonly matches = new Map<string, Match>();
  private readonly now: () => number;

  constructor(private readonly options: MatchServiceOptions) {
    this.now = options.now ?? Date.now;
    for (const config of options.matches) {
      this.matches.set(config.id, {
        engine: new MatchEngine(config),
        timeline: [],
        queue: Promise.resolve(),
      });
    }
  }

  /** Loads each match's stored overrides and hands them to the hubs again. */
  async load(): Promise<void> {
    for (const [id, match] of this.matches) {
      const { config } = match.engine;
      await this.options.store.ensureMatch(config);
      match.timeline = await this.options.store.loadTimeline(id, config.epochId);
      match.engine.setTimeline(match.timeline);
      // Folds forward from the epoch now, so the first request does not wait for it.
      match.engine.stateAt(match.engine.seqAt(this.now()));
      try {
        await this.options.publisher?.publish(id, config.epochId, match.timeline);
      } catch (error) {
        // Redis being down must not stop the API from starting.
        console.error(`could not publish the timeline of ${id}`, error);
      }
    }
  }

  /** The match's simulation; 404 for an unknown id. */
  engine(matchId: string): MatchEngine {
    return this.match(matchId).engine;
  }

  list(): MatchSummary[] {
    const now = this.now();
    return [...this.matches.values()].map(({ engine }) => {
      const state = engine.stateAt(engine.seqAt(now));
      const { id, title, teamA, teamB } = engine.config;
      const ref = (team: typeof teamA) => ({ id: team.id, name: team.name, short: team.short });
      return {
        id,
        title,
        teamA: ref(teamA),
        teamB: ref(teamB),
        status: state.status,
        intervalMs: engine.intervalAt(state.seq + 1),
        state,
      };
    });
  }

  balls(matchId: string, { since, until }: BallsQuery): BallsResponse {
    const { engine } = this.match(matchId);
    const head = Math.min(engine.seqAt(this.now()), until ?? Infinity);
    // `since=0` is a caller with nothing yet: it gets the newest page, not the oldest.
    const from = since === 0 ? Math.max(1, head - LIMITS.ballsPageMax + 1) : since + 1;
    const to = Math.min(head, from + LIMITS.ballsPageMax - 1);
    const balls = engine.balls(from, to).map((ball) => ({ ...ball, hubTs: engine.timeOf(ball.seq) }));
    return { balls, ...(to < head ? { truncated: true, nextSince: to } : {}) };
  }

  simulate(matchId: string, request: SimulateRequest, userId: string): Promise<SimulateResponse> {
    const match = this.match(matchId);
    const run = match.queue.then(() => this.apply(matchId, match, request, userId));
    match.queue = run.catch(() => undefined);
    return run;
  }

  private async apply(
    matchId: string,
    match: Match,
    request: SimulateRequest,
    userId: string,
  ): Promise<SimulateResponse> {
    const { entry, fromSeq } = this.plan(matchId, match, request);
    if (entry) {
      const { epochId } = match.engine.config;
      await this.options.store.appendTimeline(matchId, epochId, entry, userId);
      match.timeline = [...match.timeline, entry];
      match.engine.setTimeline(match.timeline);
      await this.options.publisher?.publish(matchId, epochId, match.timeline);
    }
    return { ok: true, fromSeq };
  }

  /** The entry a request adds, if it changes anything, and the first delivery it applies to. */
  private plan(
    matchId: string,
    { engine, timeline }: Match,
    request: SimulateRequest,
  ): { entry?: TimelineEntry; fromSeq: number } {
    const now = this.now();
    const lastPauseOrResume = timeline.findLast((e) => e.kind === 'pause' || e.kind === 'resume');
    const pausedFrom = lastPauseOrResume?.kind === 'pause' ? lastPauseOrResume.fromSeq : undefined;
    // Never before an earlier entry (history must not change), nor past the ball a pause is holding.
    const latest = Math.max(0, ...timeline.map((e) => e.fromSeq));
    const ahead = Math.max(engine.seqAt(now) + LEAD_BALLS, latest);
    const fromSeq = pausedFrom === undefined ? ahead : Math.max(pausedFrom, latest);

    switch (request.action) {
      case 'start':
      case 'resume': {
        if (pausedFrom === undefined) return { fromSeq };
        // Exactly where it paused, even if injections are queued later, or a delivery would never be due.
        const atMs = now + LEAD_BALLS * engine.intervalAt(pausedFrom);
        return { entry: { kind: 'resume', fromSeq: pausedFrom, atMs }, fromSeq: pausedFrom };
      }
      case 'pause':
        if (matchId === DEMO_ID) throw new ApiError('conflict', 'the demo match cannot be paused');
        if (pausedFrom !== undefined) return { fromSeq: pausedFrom };
        return { entry: { kind: 'pause', fromSeq }, fromSeq };
      case 'speed':
        if (matchId === DEMO_ID && request.intervalMs > DEMO_MAX_INTERVAL_MS) {
          throw new ApiError('conflict', 'the demo match needs at least one ball every 3 s');
        }
        return { entry: { kind: 'speed', fromSeq, intervalMs: request.intervalMs }, fromSeq };
      case 'reset':
      case 'inject': {
        // One reset or injection per delivery, so a second click is not swallowed by the first.
        const taken = timeline.findLast((e) => e.kind === 'reset' || e.kind === 'inject')?.fromSeq ?? -1;
        const at = Math.max(fromSeq, taken + 1);
        const entry: TimelineEntry =
          request.action === 'reset'
            ? { kind: 'reset', fromSeq: at }
            : { kind: 'inject', fromSeq: at, inject: request.kind };
        return { entry, fromSeq: at };
      }
    }
  }

  private match(matchId: string): Match {
    const match = this.matches.get(matchId);
    if (!match) throw new ApiError('not_found', 'no such match');
    return match;
  }
}
