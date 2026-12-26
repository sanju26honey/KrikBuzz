/** What `/status` reports (decisions 26, 33, 37). Times are in milliseconds. */
import { z } from 'zod';
import { MatchId, Seq } from './common.js';

const Count = z.number().int().nonnegative();

export const LatencySummary = z.object({ count: Count, p50: z.number(), p99: z.number() });
export type LatencySummary = z.infer<typeof LatencySummary>;

export const HubStatus = z.object({
  hubId: z.string(),
  uptimeSeconds: Count,
  /** Open sockets, the lobby's included. */
  connections: Count,
  matches: z.array(z.object({ id: MatchId, seq: z.number().int(), viewers: Count })),
  ballsPublished: Count,
  slowConsumersClosed: Count,
  refusedByIpCap: Count,
  /** Where admin overrides and API events come from. */
  events: z.enum(['connected', 'down', 'off']),
  latency: z.object({
    /** A: the ball's due time to its publish on this hub. */
    tick: LatencySummary,
    /** B: half the ping round trip to fans. */
    network: LatencySummary,
    /** C: receive to paint, reported by fans. */
    paint: LatencySummary,
  }),
});
export type HubStatus = z.infer<typeof HubStatus>;

export const StatusResponse = z.object({
  api: z.object({
    uptimeSeconds: Count,
    matches: z.array(z.object({ id: MatchId, seq: Seq })),
    llm: z.array(z.object({ provider: z.string(), answered: Count, failed: Count, overBudget: Count })),
    /** null without VAPID keys. */
    push: z.object({ subscriptions: Count, sent: Count, failed: Count }).nullable(),
    /** Commands this month from the Upstash usage API; null when it is not set up or did not answer. */
    upstash: z.object({ commands: Count, limit: Count }).nullable(),
  }),
  hubs: z.array(
    z.object({
      name: z.string(),
      /** null when the hub did not answer. */
      status: HubStatus.nullable(),
    }),
  ),
});
export type StatusResponse = z.infer<typeof StatusResponse>;
