import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema.js';

export interface CreateDbOptions {
  /** Pool size. Render free has 512 MB, so keep it small. */
  max?: number;
}

/**
 * Drizzle over postgres.js. `prepare: false` so it also works through Supabase's transaction pooler (port 6543),
 * which has no prepared statements.
 */
export function createDb(url: string, options: CreateDbOptions = {}) {
  const client = postgres(url, { max: options.max ?? 5, prepare: false, onnotice: () => {} });
  const db = drizzle(client, { schema });
  return { db, close: () => client.end({ timeout: 5 }) };
}

export type Db = ReturnType<typeof createDb>['db'];
