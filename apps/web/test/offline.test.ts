import 'fake-indexeddb/auto';
import type { InningsSummary } from '@krikbuzz/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSummaries, saveSummaries, wipeMatch } from '../src/lib/db';
import { createLiveMatch } from '../src/lib/live-match';
import { maySkip, onScreen, readPayload } from '../src/lib/notify';

const summary = (n: number, innings: 1 | 2): InningsSummary => ({
  editionId: `demo:1:${n}`,
  innings,
  summary: `Edition ${n}, innings ${innings}.`,
  highlights: ['one', 'two', 'three'],
});

const offlineMatch = () =>
  createLiveMatch('demo', {
    fetchBalls: () => Promise.reject(new Error('offline')),
    fetchMatches: () => Promise.reject(new Error('offline')),
    openSocket: () => () => undefined,
    now: () => 1_000_000,
  });

beforeEach(() => wipeMatch('demo'));

describe('saved summaries', () => {
  it('keeps the newest four, by edition number rather than text', async () => {
    await saveSummaries('demo', [
      summary(9, 1),
      summary(9, 2),
      summary(10, 1),
      summary(10, 2),
      summary(11, 1),
    ]);
    const kept = (await loadSummaries('demo')).map((s) => `${s.editionId}/${s.innings}`);
    expect(kept).toEqual(['demo:1:11/1', 'demo:1:10/2', 'demo:1:10/1', 'demo:1:9/2']);
  });

  it('are there again with no network (decision 29)', async () => {
    const first = offlineMatch();
    first.addSummaries([summary(3, 1)]);
    await vi.waitFor(async () => {
      expect(await loadSummaries('demo')).toHaveLength(1);
    });

    const reopened = offlineMatch();
    reopened.start();
    await vi.waitFor(() => {
      expect(reopened.store.getState().summaries['demo:1:3/1']).toEqual(summary(3, 1));
    });
    reopened.stop();
  });
});

describe('match alerts in the service worker', () => {
  const payload = readPayload(
    JSON.stringify({ matchId: 'demo', title: 't', body: 'b', tag: 'krikbuzz:demo', url: '/match/demo' }),
  )!;
  const page = (path: string, visibilityState: DocumentVisibilityState = 'visible') => ({
    url: `https://app.test${path}`,
    visibilityState,
  });

  it('is skipped only while that match is on screen', () => {
    expect(onScreen(payload, [page('/match/demo?tab=chat')])).toBe(true);
    expect(onScreen(payload, [page('/match/demo', 'hidden')])).toBe(false);
    expect(onScreen(payload, [page('/match/jai-che'), page('/')])).toBe(false);
    expect(onScreen({ ...payload, always: true }, [page('/match/demo')])).toBe(false);
  });

  it('is never skipped on Apple devices, which drop a worker that stays silent', () => {
    expect(maySkip('https://web.push.apple.com/abc')).toBe(false);
    expect(maySkip('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
  });

  it('ignores a message it cannot read', () => {
    expect(readPayload(undefined)).toBeUndefined();
    expect(readPayload('{}')).toBeUndefined();
    expect(readPayload(JSON.stringify({ ...payload, url: 'https://evil.test' }))).toBeUndefined();
  });
});
