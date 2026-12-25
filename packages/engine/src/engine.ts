import type { MatchState, TimelineEntry } from '@krikbuzz/contracts';
import { Clock } from './clock.js';
import { deliver, editionId, type EngineBall, type Override } from './delivery.js';
import type { MatchConfig } from './matches.js';
import { battingTeam, bowlingTeam, type EditionState, newEdition, score } from './state.js';

/**
 * The deterministic, clock-driven simulation of one match. Any two instances with the same config give the
 * same ball for the same `seq`; nothing has to run while nobody watches.
 */
export class MatchEngine {
  /** Start `seq` of every edition seen so far; `starts[0]` is edition 1. */
  private readonly starts: number[] = [0];
  /** Where the last generation stopped, so live ticking costs one delivery. */
  private cursor: { next: number; state: EditionState };

  private clock: Clock;
  private timeline: readonly TimelineEntry[] = [];
  private overrides = new Map<number, Override>();

  constructor(readonly config: MatchConfig) {
    this.clock = new Clock(config.epochMs, config.intervalMs);
    this.cursor = { next: 0, state: newEdition(config, 1, 0) };
  }

  /** The delivery due at `now`, or -1 before the epoch. */
  seqAt(now: number): number {
    return this.clock.seqAt(now);
  }

  /** When `seq` is due; Infinity while the match is paused before it. */
  timeOf(seq: number): number {
    return this.clock.timeOf(seq);
  }

  intervalAt(seq: number): number {
    return this.clock.intervalAt(seq);
  }

  /**
   * Replaces the admin overrides. Returns the first `seq` whose ball or timing may have changed, so callers can
   * drop what they cached from there on; undefined when nothing changed.
   */
  setTimeline(entries: readonly TimelineEntry[]): number | undefined {
    const next = [...entries].sort((a, b) => a.fromSeq - b.fromSeq);
    const same = (a?: TimelineEntry, b?: TimelineEntry) => JSON.stringify(a) === JSON.stringify(b);
    let i = 0;
    while (i < next.length && same(next[i], this.timeline[i])) i++;
    if (i === next.length && i === this.timeline.length) return undefined;
    const changedFrom = Math.min(next[i]?.fromSeq ?? Infinity, this.timeline[i]?.fromSeq ?? Infinity);

    this.timeline = next;
    this.clock = new Clock(this.config.epochMs, this.config.intervalMs, next);
    this.overrides = new Map();
    for (const entry of next) {
      if (entry.kind !== 'reset' && entry.kind !== 'inject') continue;
      const override = this.overrides.get(entry.fromSeq) ?? {};
      this.overrides.set(entry.fromSeq, {
        ...override,
        ...(entry.kind === 'reset' ? { reset: true } : { inject: entry.inject }),
      });
    }

    while (this.starts.length > 1 && (this.starts.at(-1) ?? 0) >= changedFrom) this.starts.pop();
    if (this.cursor.next > changedFrom) {
      const start = this.starts.at(-1) ?? 0;
      this.cursor = { next: start, state: newEdition(this.config, this.starts.length, start) };
    }
    return changedFrom;
  }

  /** Balls `from`..`to`, both inclusive. */
  balls(from: number, to: number): EngineBall[] {
    const out: EngineBall[] = [];
    const first = Math.max(0, from);
    if (to < first) return out;
    this.seek(first);
    while (this.cursor.next <= to) out.push(this.step());
    return out;
  }

  /** The deliveries of edition `n` (1-based) up to and including `to`. */
  editionBalls(n: number, to: number): EngineBall[] {
    // Folding to `to` records where every edition up to there starts.
    if (n > this.starts.length) this.balls(to, to);
    const start = this.starts[n - 1];
    if (start === undefined) return [];
    const id = editionId(this.config, n);
    const out: EngineBall[] = [];
    const end = Math.min(to, (this.starts[n] ?? Infinity) - 1);
    if (end < start) return out;
    this.seek(start);
    while (this.cursor.next <= end) {
      const ball = this.step();
      if (ball.editionId !== id) break;
      out.push(ball);
    }
    return out;
  }

  /** The score and players after delivery `seq` (-1: before the first ball). */
  stateAt(seq: number): MatchState {
    if (seq >= 0) {
      this.seek(seq);
      this.step();
    }
    const s = seq >= 0 ? this.cursor.state : newEdition(this.config, 1, 0);
    const batting = battingTeam(s);
    const bowling = bowlingTeam(s);
    const ref = ({ id, name, short }: typeof batting) => ({ id, name, short });
    const bowlerIndex = s.bowler === -1 ? s.previousBowler : s.bowler;
    const bowlerLine = s.bowlers[bowlerIndex];
    return {
      matchId: this.config.id,
      editionId: editionId(this.config, s.n),
      seq,
      innings: s.innings,
      battingTeam: ref(batting),
      bowlingTeam: ref(bowling),
      score: score(s),
      ...(s.firstInnings === undefined ? {} : { firstInnings: { ...s.firstInnings } }),
      batters: [s.striker, s.nonStriker].map((i) => ({
        name: batting.players[i]?.name ?? '',
        ...(s.batters[i] ?? { runs: 0, balls: 0, fours: 0, sixes: 0 }),
        onStrike: i === s.striker,
      })),
      ...(bowlerLine === undefined
        ? {}
        : { bowler: { name: bowling.players[bowlerIndex]?.name ?? '', ...bowlerLine } }),
      recent: [...s.recent],
      freeHitNext: s.freeHit,
      status: this.timeOf(seq + 1) === Infinity ? 'paused' : s.inningsOver ? 'innings_break' : 'live',
    };
  }

  /** Leaves the cursor about to bowl `seq`. */
  private seek(seq: number): void {
    // Only the start seq of each edition is kept: an edition's opening state is derived from it.
    let edition = this.starts.length - 1;
    while (edition > 0 && (this.starts[edition] ?? 0) > seq) edition--;
    const start = this.starts[edition] ?? 0;
    const { next, state } = this.cursor;
    if (next > seq || state.startSeq < start) {
      this.cursor = { next: start, state: newEdition(this.config, edition + 1, start) };
    }
    while (this.cursor.next < seq) this.step();
  }

  private step(): EngineBall {
    const seq = this.cursor.next;
    const { ball, state } = deliver(this.config, this.cursor.state, seq, this.overrides.get(seq));
    if (state.startSeq === seq) this.starts[state.n - 1] = seq;
    this.cursor = { next: seq + 1, state };
    return ball;
  }
}
