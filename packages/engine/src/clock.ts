import type { TimelineEntry } from '@krikbuzz/contracts';

/** Deliveries from `fromSeq` are due at `ms`, then every `intervalMs`. `ms` is Infinity while paused. */
interface Segment {
  fromSeq: number;
  ms: number;
  intervalMs: number;
}

/** Maps delivery numbers to wall-clock time under the admin's pause and speed changes. */
export class Clock {
  private readonly segments: Segment[];

  constructor(epochMs: number, intervalMs: number, timeline: readonly TimelineEntry[] = []) {
    this.segments = [{ fromSeq: 0, ms: epochMs, intervalMs }];
    for (const entry of timeline) {
      const { fromSeq } = entry;
      const current = this.intervalAt(fromSeq);
      if (entry.kind === 'pause') this.segments.push({ fromSeq, ms: Infinity, intervalMs: current });
      else if (entry.kind === 'resume') {
        this.segments.push({ fromSeq, ms: entry.atMs, intervalMs: current });
      } else if (entry.kind === 'speed') {
        this.segments.push({ fromSeq, ms: this.timeOf(fromSeq), intervalMs: entry.intervalMs });
      }
    }
  }

  timeOf(seq: number): number {
    const s = this.segmentAt(seq);
    return s.ms + (seq - s.fromSeq) * s.intervalMs;
  }

  intervalAt(seq: number): number {
    return this.segmentAt(seq).intervalMs;
  }

  /** The delivery due at `now`, or -1 before the epoch. */
  seqAt(now: number): number {
    let end = Infinity;
    for (let i = this.segments.length - 1; i >= 0; i--) {
      const s = this.segments[i];
      // A later entry with the same `fromSeq` replaces this one.
      if (!s || s.fromSeq >= end) continue;
      if (s.ms <= now) return Math.min(end - 1, s.fromSeq + Math.floor((now - s.ms) / s.intervalMs));
      end = s.fromSeq;
    }
    return -1;
  }

  private segmentAt(seq: number): Segment {
    for (let i = this.segments.length - 1; i >= 0; i--) {
      const s = this.segments[i];
      if (s && s.fromSeq <= seq) return s;
    }
    const first = this.segments[0];
    if (!first) throw new Error('clock has no segments');
    return first;
  }
}
