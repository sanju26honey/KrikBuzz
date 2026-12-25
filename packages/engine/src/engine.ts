import type { MatchState } from '@krikbuzz/contracts';
import { deliver, editionId, type EngineBall } from './delivery.js';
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

  constructor(readonly config: MatchConfig) {
    this.cursor = { next: 0, state: newEdition(config, 1, 0) };
  }

  /** The delivery due at `now`, or -1 before the epoch. */
  seqAt(now: number): number {
    return Math.max(-1, Math.floor((now - this.config.epochMs) / this.config.intervalMs));
  }

  timeOf(seq: number): number {
    return this.config.epochMs + seq * this.config.intervalMs;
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
      status: s.inningsOver ? 'innings_break' : 'live',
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
    const { ball, state } = deliver(this.config, this.cursor.state, seq);
    if (state.startSeq === seq) this.starts[state.n - 1] = seq;
    this.cursor = { next: seq + 1, state };
    return ball;
  }
}
