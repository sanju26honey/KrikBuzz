import { HubStatus } from '@krikbuzz/contracts';
import { defaultMatches } from '@krikbuzz/engine';
import { describe, expect, it } from 'vitest';
import { type Client, Hub } from '../src/index.js';
import { hubMetrics } from '../src/metrics.js';

const fan = (sent: string[] = []): Client => ({
  send: (m) => void sent.push(m),
  bufferedBytes: () => 0,
  subscribe: () => {},
  close: () => {},
});

function setup() {
  let now = 100_000;
  const hub = new Hub({
    matches: defaultMatches({ epochMs: 0, intervalMs: 1000 }),
    now: () => now,
    publish: () => {},
  });
  return {
    hub,
    at: (ms: number) => {
      now = ms;
    },
  };
}

describe('hub figures', () => {
  it('counts viewers and times each live ball from when it was due', () => {
    const t = setup();
    t.hub.open(fan(), { matchId: 'demo' });
    t.at(101_007);
    t.hub.tick();
    const status = t.hub.status();
    expect(status.connections).toBe(1);
    expect(status.matches[0]).toEqual({ id: 'demo', seq: 101, viewers: 1 });
    expect(status.ballsPublished).toBe(1);
    expect(status.latency.tick).toEqual({ count: 1, p50: 7, p99: 7 });
  });

  it('takes one round trip per ping and one paint time per sampled live ball', () => {
    const t = setup();
    const client = fan();
    // Joins at ball 100.
    t.hub.open(client, { matchId: 'demo' });
    const pong = (ts: number) => {
      t.hub.message(client, JSON.stringify({ type: 'pong', ts }));
    };
    const ack = (seq: number, paintMs: number) => {
      t.hub.message(client, JSON.stringify({ type: 'ack', seq, paintMs }));
    };
    pong(-1);
    t.at(120_000);
    t.hub.tick();
    t.hub.ping();
    t.at(120_008);
    pong(5);
    pong(120_000);
    pong(120_000);
    expect(t.hub.status().latency.network).toEqual({ count: 1, p50: 4, p99: 4 });

    // Not a sampled ball, not bowled yet, and bowled before the fan joined.
    ack(119, 3);
    ack(140, 3);
    ack(100, 3);
    expect(t.hub.status().latency.paint.count).toBe(0);
    ack(120, 6);
    ack(120, 6);
    expect(t.hub.status().latency.paint).toEqual({ count: 1, p50: 6, p99: 6 });
  });

  it('writes them for Prometheus', () => {
    const t = setup();
    t.hub.open(fan(), { matchId: 'demo' });
    t.at(101_000);
    t.hub.tick();
    const status = HubStatus.parse({ hubId: 'a', events: 'off', refusedByIpCap: 0, ...t.hub.status() });
    const text = hubMetrics(t.hub, status);
    expect(text).toContain('krikbuzz_hub_connections{hub="a"} 1\n');
    expect(text).toContain('krikbuzz_hub_viewers{hub="a",match="demo"} 1\n');
    expect(text).toContain('# TYPE krikbuzz_hub_tick_to_publish_ms histogram\n');
    expect(text).toContain('krikbuzz_hub_tick_to_publish_ms_bucket{hub="a",le="0"} 1\n');
    expect(text).toContain('krikbuzz_hub_tick_to_publish_ms_count{hub="a"} 1\n');
  });
});
