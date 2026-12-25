import { z } from 'zod';

export const DbEnv = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
});
export type DbEnv = z.infer<typeof DbEnv>;

/** Validate DB settings at startup; throws a readable error listing what is missing or wrong. */
export function loadDbEnv(source: Record<string, string | undefined> = process.env): DbEnv {
  const result = DbEnv.safeParse(source);
  if (!result.success) {
    throw new Error(`Invalid database environment:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
