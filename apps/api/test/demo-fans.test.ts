import { defaultMatches } from '@krikbuzz/engine';
import { describe, expect, it } from 'vitest';
import { DemoFans } from '../src/demo-fans.js';
import { MatchService } from '../src/match-service.js';
import { PredictionService } from '../src/prediction-service.js';
import { createMemoryStore } from './memory-store.js';

describe('demo fans', () => {
  it('fills chat and both leaderboards of every match, once', async () => {
    const epochMs = Date.UTC(2026, 11, 25);
    // Ten overs into the first edition.
    const now = () => epochMs + 60 * 2500;
    const store = createMemoryStore(now);
    const matches = new MatchService({ matches: defaultMatches({ epochMs }), store, now });
    const predictions = new PredictionService({ matches, store, now });
    const seed = () => new DemoFans({ matches, predictions, store, now }).seed();

    await seed();
    const boards = await predictions.leaderboard('demo', 'week');
    await seed();

    for (const { id } of matches.list()) {
      expect(await store.chatPage(id, 100)).toHaveLength(12);
      for (const scope of ['match', 'week'] as const) {
        expect((await predictions.leaderboard(id, scope)).entries.length).toBeGreaterThan(3);
      }
    }
    expect((await predictions.leaderboard('demo', 'week')).entries).toEqual(boards.entries);
  });
});
