import { z } from 'zod';

const Env = z.object({
  /** Where admin overrides arrive from; without it the hub runs the plain clock. */
  REDIS_URL: z.url({ protocol: /^rediss?$/ }).optional(),
  PORT: z.coerce.number().int().min(0).max(65_535).default(8081),
  /** The name `/status` and `/metrics` report; random when unset. */
  HUB_ID: z.string().min(1).max(40).optional(),
  /** Set in production: sockets, `/status` and `/metrics` need it (the router sends it). */
  EDGE_KEY: z.string().min(16).optional(),
  /** Sockets sending it skip the per-address cap (decision 61). */
  LOADTEST_KEY: z.string().min(16).optional(),
  /** The web app's origin; a socket from any other page is refused, one with no `Origin` is let in. */
  WEB_ORIGIN: z.url().optional(),
  /** Shared by every process that simulates a match; defaults to the engine's fixed epoch. */
  MATCH_EPOCH_MS: z.coerce.number().int().nonnegative().optional(),
  MATCH_INTERVAL_MS: z.coerce.number().int().min(50).max(3000).optional(),
});

export function loadEnv(source: NodeJS.ProcessEnv = process.env) {
  // A variable left blank in a host's dashboard counts as unset.
  return Env.parse(Object.fromEntries(Object.entries(source).filter(([, value]) => value !== '')));
}
