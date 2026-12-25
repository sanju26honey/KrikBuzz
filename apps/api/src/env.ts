import { z } from 'zod';

const Env = z
  .object({
    PORT: z.coerce.number().int().min(0).max(65_535).default(8080),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    /** Carries admin overrides to the hubs; without it only this process sees them. */
    REDIS_URL: z.url({ protocol: /^rediss?$/ }).optional(),
    JWT_SECRET: z.string().min(32),
    ADMIN_EMAIL: z.string().trim().toLowerCase().pipe(z.email()).optional(),
    ADMIN_PASSWORD: z.string().min(12).max(72).optional(),
    /** The web app's origin, allowed by CORS. */
    WEB_ORIGIN: z.url().optional(),
    /** Set in production: only requests carrying it (from the Worker) are served. */
    EDGE_KEY: z.string().min(16).optional(),
    MATCH_EPOCH_MS: z.coerce.number().int().nonnegative().optional(),
    MATCH_INTERVAL_MS: z.coerce.number().int().min(50).max(3000).optional(),
  })
  .refine((e) => (e.ADMIN_EMAIL === undefined) === (e.ADMIN_PASSWORD === undefined), {
    error: 'set both ADMIN_EMAIL and ADMIN_PASSWORD, or neither',
  });
export type Env = z.infer<typeof Env>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = Env.safeParse(source);
  if (!result.success) throw new Error(`Invalid environment:\n${z.prettifyError(result.error)}`);
  return result.data;
}
