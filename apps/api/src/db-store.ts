import { TimelineEntry } from '@krikbuzz/contracts';
import { type Db, matches, timeline, users } from '@krikbuzz/db';
import { and, asc, eq } from 'drizzle-orm';
import type { Store } from './store.js';

export function createDbStore(db: Db): Store {
  return {
    async findUserByEmail(email) {
      const [row] = await db.select().from(users).where(eq(users.email, email)).limit(1);
      return row;
    },
    async createUser(user) {
      const [row] = await db.insert(users).values(user).onConflictDoNothing().returning();
      return row;
    },
    async upsertAdmin(user) {
      await db
        .insert(users)
        .values(user)
        .onConflictDoUpdate({
          target: users.email,
          set: { passwordHash: user.passwordHash, role: user.role },
        });
    },
    async ensureMatch(config) {
      await db
        .insert(matches)
        .values({
          id: config.id,
          title: config.title,
          teamA: config.teamA.id,
          teamB: config.teamB.id,
          seed: config.seed,
          epochMs: config.epochMs,
          epochId: config.epochId,
          intervalMs: config.intervalMs,
        })
        .onConflictDoNothing();
    },
    async loadTimeline(matchId, epochId) {
      const rows = await db
        .select()
        .from(timeline)
        .where(and(eq(timeline.matchId, matchId), eq(timeline.epochId, epochId)))
        .orderBy(asc(timeline.fromSeq), asc(timeline.id));
      return rows.map((r) => TimelineEntry.parse({ ...r.payload, kind: r.kind, fromSeq: r.fromSeq }));
    },
    async appendTimeline(matchId, epochId, { kind, fromSeq, ...payload }, userId) {
      await db.insert(timeline).values({ matchId, epochId, fromSeq, kind, payload, createdBy: userId });
    },
  };
}
