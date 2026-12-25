import { LIMITS, ServerMessage, WS_CLOSE, type WsQuery } from '@krikbuzz/contracts';
import { defaultMatches, MatchEngine } from '@krikbuzz/engine';
import { describe, expect, it } from 'vitest';
import { BACKLOG_PAUSE_BYTES, type Client, Hub, SLOW_CONSUMER_BYTES } from '../src/index.js';

const INTERVAL = 2500;
const matches = defaultMatches({ epochMs: 0, intervalMs: INTERVAL });

class FakeClient implements Client {
  readonly messages: ServerMessage[] = [];
  readonly topics = new Set<string>();
  buffered = 0;
  closed?: number;

  send(message: string): void {
    this.messages.push(ServerMessage.parse(JSON.parse(message)));
  }
  bufferedBytes(): number {
    return this.buffered;
  }
  subscribe(topic: string): void {
    this.topics.add(topic);
  }
  close(code: number): void {
    this.closed = code;
  }
  seqs(): number[] {
    return this.messages.flatMap((m) => (m.type === 'ball' ? [m.seq] : []));
  }
}

function setup(startSeq = 100) {
  let now = startSeq * INTERVAL;
  const clients: FakeClient[] = [];
  const hub = new Hub({
    matches,
    now: () => now,
    publish: (topic, message) => {
      for (const c of clients) if (c.topics.has(topic)) c.send(message);
    },
  });
  return {
    hub,
    connect(query: WsQuery | null, buffered = 0) {
      const client = new FakeClient();
      client.buffered = buffered;
      clients.push(client);
      hub.open(client, query);
      return client;
    },
    advance(balls: number) {
      now += balls * INTERVAL;
      hub.tick();
    },
  };
}

const seqRange = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe('catch-up', () => {
  it('no since: snapshot, the last 12 balls, then live', () => {
    const t = setup();
    const c = t.connect({ matchId: 'demo' });
    expect(c.messages[0]).toMatchObject({ type: 'snapshot', state: { seq: 100 } });
    t.advance(1);
    t.advance(1);
    expect(c.seqs()).toEqual(seqRange(89, 102));
  });

  it('since=N: every ball after N, once, in order, into the live stream', () => {
    const t = setup();
    const c = t.connect({ matchId: 'demo', since: 40 });
    t.advance(3);
    expect(c.seqs()).toEqual(seqRange(41, 103));
  });

  it('a since one ball ahead of this hub waits instead of repeating', () => {
    const t = setup();
    const c = t.connect({ matchId: 'demo', since: 101 });
    t.advance(1);
    t.advance(1);
    t.advance(1);
    expect(c.seqs()).toEqual([102, 103]);
  });

  it('caps the backlog at 5,000 balls and says what it left out', () => {
    const t = setup(6000);
    const c = t.connect({ matchId: 'demo', since: -1 });
    expect(c.messages[1]).toEqual({ type: 'backlog_truncated', fromSeq: 0, toSeq: 1000 });
    expect(c.seqs()).toEqual(seqRange(6000 - LIMITS.wsBacklogMax + 1, 6000));
  });

  it('pauses while the socket is full and resumes without a gap', () => {
    const t = setup();
    const c = t.connect({ matchId: 'demo', since: 0 }, BACKLOG_PAUSE_BYTES + 1);
    t.advance(5);
    expect(c.seqs()).toEqual([]);
    c.buffered = 0;
    t.hub.drain(c);
    t.advance(1);
    expect(c.seqs()).toEqual(seqRange(1, 106));
  });

  it('after 3 idle hours, gives the balls continuous generation would have', () => {
    const t = setup();
    const jump = (3 * 3600 * 1000) / INTERVAL;
    t.advance(jump);
    const c = t.connect({ matchId: 'demo' });
    const continuous = new MatchEngine(matches[0]!);
    for (let seq = 0; seq <= 100 + jump - 12; seq++) continuous.balls(seq, seq);
    const expected = continuous.balls(100 + jump - 11, 100 + jump);
    const received = c.messages.filter((m) => m.type === 'ball').map(({ hubTs: _, ...ball }) => ball);
    expect(received).toEqual(expected);
  });
});

describe('connections', () => {
  it('closes unknown matches and bad queries with 4000', () => {
    const t = setup();
    expect(t.connect({ matchId: 'nope' }).closed).toBe(WS_CLOSE.badRequest);
    expect(t.connect(null).closed).toBe(WS_CLOSE.badRequest);
    expect(t.hub.connections).toBe(0);
  });

  it('closes a live client that stops reading with 4008', () => {
    const t = setup();
    const c = t.connect({ matchId: 'demo' });
    c.buffered = SLOW_CONSUMER_BYTES + 1;
    t.advance(1);
    expect(c.closed).toBe(WS_CLOSE.slowConsumer);
    expect(t.hub.connections).toBe(0);
  });

  it('lobby gets every match now and after each ball', () => {
    const t = setup();
    const c = t.connect({ matchId: 'lobby' });
    t.advance(1);
    const lobby = c.messages.filter((m) => m.type === 'lobby');
    expect(lobby).toHaveLength(2);
    expect(lobby[1]?.matches.map((m) => m.id)).toEqual(['demo', 'jai-che', 'kol-del']);
  });

  it('pings every client', () => {
    const t = setup();
    const c = t.connect({ matchId: 'demo' });
    t.hub.ping();
    expect(c.messages.at(-1)?.type).toBe('ping');
  });
});
