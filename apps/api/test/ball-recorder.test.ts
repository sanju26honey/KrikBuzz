import type { Ball } from '@krikbuzz/contracts';
import { defaultMatches } from '@krikbuzz/engine';
import { describe, expect, it } from 'vitest';
import { BallRecorder } from '../src/ball-recorder.js';
import { MatchService } from '../src/match-service.js';
import type { Store } from '../src/store.js';
import { createMemoryStore } from './memory-store.js';

const EPOCH = 1_000_000;
const INTERVAL = 2500;

function setup(options: { keep?: number; epochMs?: number; store?: Store } = {}) {
  let now = options.epochMs ?? EPOCH;
  const store = options.store ?? createMemoryStore();
  const saved = new Map<number, Ball>();
  const spied: Store = {
    ...store,
    saveBalls: async (balls) => {
      await store.saveBalls(balls);
      for (const ball of balls) if (ball.matchId === 'demo') saved.set(ball.seq, ball);
    },
  };
  const matches = new MatchService({
    matches: defaultMatches({ epochMs: options.epochMs ?? EPOCH, intervalMs: INTERVAL }),
    store: spied,
    now: () => now,
  });
  const recorder = new BallRecorder({
    matches,
    store: spied,
    now: () => now,
    ...(options.keep === undefined ? {} : { keep: options.keep }),
  });
  /** Moves the clock to the moment `seq` is bowled. */
  const at = (seq: number) => {
    now = (options.epochMs ?? EPOCH) + seq * INTERVAL;
  };
  return { store, matches, recorder, saved, at };
}

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe('saving balls', () => {
  it('writes an over at a time, exactly as the API serves them', async () => {
    const { recorder, saved, at, matches, store } = setup();
    at(4);
    await recorder.tick();
    expect(saved.size).toBe(0);

    at(5);
    await recorder.tick();
    expect([...saved.keys()]).toEqual(range(0, 5));
    expect(saved.get(5)).toEqual(matches.balls('demo', { since: 4 }).balls[0]);
    expect(await store.lastBall('jai-che', 5)).toEqual({ seq: 5, ts: EPOCH + 5 * INTERVAL });
  });

  it('fills what it missed in batches, with no gap', async () => {
    const { recorder, saved, at } = setup();
    at(1200);
    await recorder.tick();
    expect(saved.size).toBe(500);
    await recorder.tick();
    await recorder.tick();
    expect([...saved.keys()]).toEqual(range(0, 1200));
  });

  it('carries on after a restart from the last ball it stored', async () => {
    const first = setup();
    first.at(11);
    await first.recorder.tick();

    const second = setup({ store: first.store });
    second.at(23);
    await second.recorder.tick();
    expect([...second.saved.keys()]).toEqual(range(12, 23));
  });

  it('starts over when the match was re-seeded', async () => {
    const first = setup();
    first.at(100);
    await first.recorder.tick();

    const second = setup({ store: first.store, epochMs: EPOCH + 1_000_000 });
    second.at(11);
    await second.recorder.tick();
    expect([...second.saved.keys()]).toEqual(range(0, 11));
  });

  it('keeps only the newest balls, so the database cannot fill up', async () => {
    const { recorder, saved, at, store } = setup({ keep: 100 });
    at(1000);
    await recorder.tick();
    expect([...saved.keys()]).toEqual(range(901, 1000));

    at(2100);
    await recorder.tick();
    expect(await store.lastBall('demo', 2000)).toBeUndefined();
  });

  it('retries the same balls after the database fails', async () => {
    const store = createMemoryStore();
    let down = true;
    const flaky: Store = {
      ...store,
      saveBalls: (balls) => (down ? Promise.reject(new Error('down')) : store.saveBalls(balls)),
    };
    const { recorder, saved, at } = setup({ store: flaky });
    at(5);
    await expect(recorder.tick()).rejects.toThrow('down');
    down = false;
    await recorder.tick();
    expect([...saved.keys()]).toEqual(range(0, 5));
  });
});
