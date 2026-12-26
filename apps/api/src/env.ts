import { z } from 'zod';

const list = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((s) =>
      s
        .split(',')
        .map((m) => m.trim())
        .filter(Boolean),
    );
const budget = (fallback: number) => z.coerce.number().int().nonnegative().default(fallback);

const Env = z
  .object({
    PORT: z.coerce.number().int().min(0).max(65_535).default(8080),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    /** Carries admin overrides to the hubs; without it only this process sees them. */
    REDIS_URL: z.url({ protocol: /^rediss?$/ }).optional(),
    JWT_SECRET: z.string().min(32),
    ADMIN_EMAIL: z.string().trim().toLowerCase().pipe(z.email()).optional(),
    ADMIN_PASSWORD: z.string().min(12).max(72).optional(),
    /** The web app's origin, allowed by CORS; a pasted trailing slash or path is dropped. */
    WEB_ORIGIN: z
      .url()
      .transform((url) => new URL(url).origin)
      .optional(),
    /** Set in production: only requests carrying it (from the Worker) are served. */
    EDGE_KEY: z.string().min(16).optional(),
    /** LLM keys are optional; see `llm/providers.ts` for what happens without them. */
    GROQ_API_KEY: z.string().min(1).optional(),
    GROQ_MODELS: list('openai/gpt-oss-120b,openai/gpt-oss-20b'),
    /** Free-tier budgets per model; unverified on a real key, so conservative. */
    GROQ_RPM: budget(10),
    GROQ_RPD: budget(100),
    GEMINI_API_KEY: z.string().min(1).optional(),
    GEMINI_MODELS: list('gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.6-flash'),
    GEMINI_RPM: budget(10),
    GEMINI_RPD: budget(100),
    /** The part of each day's LLM budget wicket commentary may use. */
    LLM_COMMENTARY_SHARE: z.coerce.number().min(0).max(1).default(0.5),
    /** Groq Whisper for voice Ask; the free-tier budget is unverified. */
    GROQ_WHISPER_MODEL: z.string().min(1).default('whisper-large-v3-turbo'),
    GROQ_WHISPER_RPM: budget(10),
    GROQ_WHISPER_RPD: budget(100),
    /** Web Push keys (`web-push generate-vapid-keys`); all three or none. Without them there are no alerts. */
    VAPID_PUBLIC_KEY: z.string().min(1).optional(),
    VAPID_PRIVATE_KEY: z.string().min(1).optional(),
    VAPID_SUBJECT: z.url({ protocol: /^(mailto|https)$/ }).optional(),
    /** The hubs `/status` asks, as `name=url,name=url`. */
    HUB_URLS: list('')
      .transform((entries) =>
        entries.map((entry) => {
          const at = entry.indexOf('=');
          return { name: entry.slice(0, at).trim(), url: entry.slice(at + 1).trim() };
        }),
      )
      .pipe(z.array(z.object({ name: z.string().min(1), url: z.url({ protocol: /^https?$/ }) }))),
    /** For the command count on `/status` (Upstash's management API); all three or none. */
    UPSTASH_EMAIL: z.string().min(1).optional(),
    UPSTASH_API_KEY: z.string().min(1).optional(),
    UPSTASH_DATABASE_ID: z.string().min(1).optional(),
    MATCH_EPOCH_MS: z.coerce.number().int().nonnegative().optional(),
    MATCH_INTERVAL_MS: z.coerce.number().int().min(50).max(3000).optional(),
  })
  .refine((e) => (e.ADMIN_EMAIL === undefined) === (e.ADMIN_PASSWORD === undefined), {
    error: 'set both ADMIN_EMAIL and ADMIN_PASSWORD, or neither',
  })
  .refine(
    (e) =>
      new Set([e.VAPID_PUBLIC_KEY, e.VAPID_PRIVATE_KEY, e.VAPID_SUBJECT].map((v) => v === undefined)).size ===
      1,
    { error: 'set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT together, or none of them' },
  )
  .refine(
    (e) =>
      new Set([e.UPSTASH_EMAIL, e.UPSTASH_API_KEY, e.UPSTASH_DATABASE_ID].map((v) => v === undefined))
        .size === 1,
    { error: 'set UPSTASH_EMAIL, UPSTASH_API_KEY and UPSTASH_DATABASE_ID together, or none of them' },
  );
export type Env = z.infer<typeof Env>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  // A variable left blank in a host's dashboard counts as unset.
  const set = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ''));
  const result = Env.safeParse(set);
  if (!result.success) throw new Error(`Invalid environment:\n${z.prettifyError(result.error)}`);
  return result.data;
}
