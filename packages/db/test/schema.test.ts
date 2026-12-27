import { PGlite } from '@electric-sql/pglite';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadDbEnv, migrationsFolder } from '../src/index.js';
import * as schema from '../src/schema.js';

// In-process Postgres (WASM): proves the committed migrations apply cleanly and the constraints hold,
// without needing database containers.
const pg = new PGlite();
const db = drizzle(pg, { schema });

beforeAll(async () => {
  await migrate(db, { migrationsFolder });
  await db.insert(schema.matches).values({
    id: 'demo',
    title: 'Bangalore Bulls v Kochi Krakens',
    teamA: 'blr',
    teamB: 'koc',
    seed: 7,
    epochMs: Date.UTC(2026, 11, 25),
  });
});

afterAll(async () => {
  await pg.close();
});

async function addUser(email: string) {
  const [user] = await db
    .insert(schema.users)
    .values({ email, name: email.split('@')[0] ?? 'fan', passwordHash: 'x' })
    .returning();
  if (!user) throw new Error('insert failed');
  return user;
}

describe('migrations', () => {
  it('create every table from the data model', async () => {
    const rows = await db.execute<{ table_name: string }>(
      sql`select table_name from information_schema.tables where table_schema = 'public' order by 1`,
    );
    expect(rows.rows.map((r) => r.table_name)).toEqual([
      'balls',
      'chat_messages',
      'chat_reports',
      'editions',
      'innings_summaries',
      'matches',
      'predictions',
      'push_subscriptions',
      'timeline',
      'users',
    ]);
  });

  it('apply twice without error (idempotent)', async () => {
    await expect(migrate(db, { migrationsFolder })).resolves.toBeUndefined();
  });
});

describe('constraints', () => {
  it('emails are unique and users default to fan', async () => {
    const user = await addUser('fan1@example.com');
    expect(user.role).toBe('fan');
    await expect(addUser('fan1@example.com')).rejects.toThrow();
  });

  it('balls are keyed by (match, seq)', async () => {
    const row = { matchId: 'demo', seq: 0, editionId: 'demo:1:1', innings: 1, over: 1, ball: 1, payload: {} };
    await db.insert(schema.balls).values(row);
    await expect(db.insert(schema.balls).values(row)).rejects.toThrow();
  });

  it('a fan has one pick per over; changing it is an upsert', async () => {
    const user = await addUser('fan2@example.com');
    const pick = { userId: user.id, matchId: 'demo', editionId: 'demo:1:1', innings: 1, over: 3 } as const;
    await db.insert(schema.predictions).values({ ...pick, bucket: '0-5' });
    await db
      .insert(schema.predictions)
      .values({ ...pick, bucket: '11+' })
      .onConflictDoUpdate({
        target: [
          schema.predictions.userId,
          schema.predictions.editionId,
          schema.predictions.innings,
          schema.predictions.over,
        ],
        set: { bucket: '11+', updatedAt: sql`now()` },
      });
    const rows = await db.select().from(schema.predictions).where(eq(schema.predictions.userId, user.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.bucket).toBe('11+');
    expect(rows[0]?.points).toBeNull();
  });

  it('rejects a bucket outside 0-5 / 6-10 / 11+', async () => {
    const user = await addUser('fan3@example.com');
    await expect(
      db.execute(
        sql`insert into predictions (user_id, match_id, edition_id, innings, over, bucket)
            values (${user.id}, 'demo', 'demo:1:1', 1, 4, '7-12')`,
      ),
    ).rejects.toThrow();
  });

  it('one report per fan per message', async () => {
    const user = await addUser('fan4@example.com');
    const [msg] = await db
      .insert(schema.chatMessages)
      .values({ matchId: 'demo', userId: user.id, text: 'SIXXX 🔥' })
      .returning();
    if (!msg) throw new Error('insert failed');
    expect(msg.status).toBe('visible');
    await db.insert(schema.chatReports).values({ messageId: msg.id, userId: user.id });
    await expect(
      db.insert(schema.chatReports).values({ messageId: msg.id, userId: user.id }),
    ).rejects.toThrow();
  });

  it('push subscriptions expire an hour after creation by default', async () => {
    const [sub] = await db
      .insert(schema.pushSubscriptions)
      .values({ matchId: 'demo', endpoint: 'https://push.example/1', keys: { p256dh: 'k', auth: 'a' } })
      .returning();
    if (!sub) throw new Error('insert failed');
    const minutes = (sub.expiresAt.getTime() - sub.createdAt.getTime()) / 60_000;
    expect(minutes).toBeCloseTo(60, 0);
  });
});

describe('loadDbEnv', () => {
  it('accepts a postgres URL and rejects anything else', () => {
    expect(loadDbEnv({ DATABASE_URL: 'postgres://u:p@h:5432/d' }).DATABASE_URL).toContain('postgres://');
    expect(() => loadDbEnv({})).toThrow(/DATABASE_URL/);
    expect(() => loadDbEnv({ DATABASE_URL: 'mysql://h/d' })).toThrow();
  });
});
