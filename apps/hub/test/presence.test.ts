import { PRESENCE_MS } from '@krikbuzz/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { presenceReporter } from '../src/presence.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('presence', () => {
  it('writes on the first and last viewer, and renews before the mark lapses', async () => {
    vi.useFakeTimers({ now: 0 });
    const set = vi.fn(() => Promise.resolve());
    const presence = { set, watched: () => Promise.resolve(false), close: () => undefined };
    let watched = new Set<string>();
    const reporter = presenceReporter(presence, 'hub-a', () => watched);

    await reporter.check();
    expect(set).not.toHaveBeenCalled();
    watched = new Set(['demo']);
    await reporter.check();
    await reporter.check();
    expect(set.mock.calls).toEqual([['demo', 'hub-a', true]]);
    vi.setSystemTime(PRESENCE_MS / 2);
    await reporter.check();
    expect(set).toHaveBeenCalledTimes(2);
    watched = new Set();
    await reporter.check();
    await reporter.check();
    expect(set.mock.calls.at(-1)).toEqual(['demo', 'hub-a', false]);
    expect(set).toHaveBeenCalledTimes(3);
    reporter.stop();
  });
});
