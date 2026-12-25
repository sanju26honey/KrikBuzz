import { z } from 'zod';

const Env = z.object({
  /** Where admin overrides arrive from; without it the hub runs the plain clock. */
  REDIS_URL: z.url({ protocol: /^rediss?$/ }).optional(),
  PORT: z.coerce.number().int().min(0).max(65_535).default(8081),
  /** Shared by every process that simulates a match; defaults to the engine's fixed epoch. */
  MATCH_EPOCH_MS: z.coerce.number().int().nonnegative().optional(),
  MATCH_INTERVAL_MS: z.coerce.number().int().min(50).max(3000).optional(),
});

export function loadEnv(source: NodeJS.ProcessEnv = process.env) {
  return Env.parse(source);
}
