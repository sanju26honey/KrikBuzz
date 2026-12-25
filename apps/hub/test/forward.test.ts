import { defaultMatches } from '@krikbuzz/engine';
import { describe, expect, it } from 'vitest';
import { Hub, matchTopic } from '../src/hub.js';

describe('API events', () => {
  it('go to the fans of a match it knows, unchanged', () => {
    const sent: [string, string][] = [];
    const hub = new Hub({
      matches: defaultMatches(),
      publish: (topic, message) => sent.push([topic, message]),
    });
    hub.forward('demo', '{"type":"leaderboard"}');
    hub.forward('nope', '{}');
    expect(sent).toEqual([[matchTopic('demo'), '{"type":"leaderboard"}']]);
  });
});
