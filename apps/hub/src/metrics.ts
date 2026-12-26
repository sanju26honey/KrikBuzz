/** A hub's figures in the Prometheus text format. */
import type { HubStatus } from '@krikbuzz/contracts';
import { type Metric, prometheus } from '@krikbuzz/core';
import type { Hub } from './hub.js';

export function hubMetrics(hub: Hub, status: HubStatus): string {
  const labels = { hub: status.hubId };
  const gauge = (name: string, help: string, value: number): Metric => ({
    name,
    help,
    type: 'gauge',
    samples: [[labels, value]],
  });
  const counter = (name: string, help: string, value: number): Metric => ({
    name,
    help,
    type: 'counter',
    samples: [[labels, value]],
  });
  return prometheus([
    gauge('krikbuzz_hub_uptime_seconds', 'Seconds since the hub started.', status.uptimeSeconds),
    gauge('krikbuzz_hub_connections', 'Open WebSockets.', status.connections),
    gauge(
      'krikbuzz_hub_events_connected',
      'Whether admin overrides and API events are arriving.',
      status.events === 'connected' ? 1 : 0,
    ),
    {
      name: 'krikbuzz_hub_viewers',
      help: 'Sockets on a match.',
      type: 'gauge',
      samples: status.matches.map((m) => [{ ...labels, match: m.id }, m.viewers]),
    },
    {
      name: 'krikbuzz_hub_seq',
      help: 'Newest delivery released, per match.',
      type: 'gauge',
      samples: status.matches.map((m) => [{ ...labels, match: m.id }, m.seq]),
    },
    counter('krikbuzz_hub_balls_published_total', 'Live deliveries published.', status.ballsPublished),
    counter(
      'krikbuzz_hub_slow_consumers_closed_total',
      'Sockets closed for falling behind.',
      status.slowConsumersClosed,
    ),
    counter(
      'krikbuzz_hub_refused_by_ip_cap_total',
      'Sockets refused because one address had too many.',
      status.refusedByIpCap,
    ),
    {
      name: 'krikbuzz_hub_tick_to_publish_ms',
      help: 'From a delivery being due to its publish.',
      type: 'histogram',
      samples: [[labels, hub.latency.tick]],
    },
    {
      name: 'krikbuzz_hub_network_ms',
      help: 'Half the ping round trip to fans.',
      type: 'histogram',
      samples: [[labels, hub.latency.network]],
    },
    {
      name: 'krikbuzz_hub_paint_ms',
      help: 'Receive to paint, reported by fans.',
      type: 'histogram',
      samples: [[labels, hub.latency.paint]],
    },
  ]);
}
