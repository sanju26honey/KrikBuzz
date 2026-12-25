import type { TimelineEntry } from '@krikbuzz/contracts';
import { MatchEngine, type MatchConfig } from '@krikbuzz/engine';
import { RingBuffer } from './ring.js';

/** One match on this hub: its engine, its ring of serialised balls and the newest `seq` released. */
export class MatchFeed {
  readonly engine: MatchEngine;
  head: number;
  private readonly ring: RingBuffer;

  constructor(config: MatchConfig, now: number, ringSize: number) {
    this.engine = new MatchEngine(config);
    this.ring = new RingBuffer(ringSize);
    this.head = this.engine.seqAt(now);
    // Folds forward from the epoch now, so the first fan does not wait for it.
    this.engine.stateAt(this.head);
  }

  setTimeline(entries: readonly TimelineEntry[], now: number): void {
    const changedFrom = this.engine.setTimeline(entries);
    if (changedFrom === undefined) return;
    this.ring.clearFrom(changedFrom);
    // A hub that started on the plain clock may be ahead of a paused or slowed match.
    this.head = Math.min(this.head, this.engine.seqAt(now));
  }

  /** Releases every delivery due by `now` and returns them serialised, oldest first. */
  advance(now: number): string[] {
    const due = this.engine.seqAt(now);
    if (due <= this.head) return [];
    const fresh = this.engine.balls(this.head + 1, due).map((ball) => {
      const json = JSON.stringify({ ...ball, hubTs: now });
      this.ring.set(ball.seq, json);
      return json;
    });
    this.head = due;
    return fresh;
  }

  /** Moves the head without generating: nothing has to run while nobody watches. */
  skip(now: number): boolean {
    const due = this.engine.seqAt(now);
    if (due <= this.head) return false;
    this.head = due;
    return true;
  }

  /** Serialised balls `from`..`to` (inclusive, `to` ≤ head), from the ring or regenerated. */
  range(from: number, to: number): string[] {
    const out: string[] = [];
    for (let seq = Math.max(0, from); seq <= to; seq++) {
      const hit = this.ring.get(seq);
      if (hit !== undefined) {
        out.push(hit);
        continue;
      }
      // Generate the rest in one go; a replayed ball is stamped with the time it was due.
      for (const ball of this.engine.balls(seq, to)) {
        out.push(this.ring.get(ball.seq) ?? JSON.stringify({ ...ball, hubTs: this.engine.timeOf(ball.seq) }));
      }
      break;
    }
    return out;
  }
}
