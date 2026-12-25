import { TimelineEntry } from '@krikbuzz/contracts';
import { type Db, matches, predictions, timeline, users } from '@krikbuzz/db';
import { and, asc, eq, gte, isNull, sql } from 'drizzle-orm';
import type { OverKey, Store } from './store.js';

const POINTS = 10;

const sameOver = ({ editionId, innings, over }: OverKey) =>
  and(eq(predictions.editionId, editionId), eq(predictions.innings, innings), eq(predictions.over, over));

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
    async savePrediction(prediction) {
      const rows = await db
        .insert(predictions)
        .values(prediction)
        .onConflictDoUpdate({
          target: [predictions.userId, predictions.editionId, predictions.innings, predictions.over],
          set: { bucket: prediction.bucket, updatedAt: new Date() },
          setWhere: isNull(predictions.settledAt),
        })
        .returning({ id: predictions.id });
      return rows.length > 0;
    },
    async userPredictions(userId, editionId) {
      const rows = await db
        .select()
        .from(predictions)
        .where(and(eq(predictions.userId, userId), eq(predictions.editionId, editionId)))
        .orderBy(asc(predictions.innings), asc(predictions.over));
      return rows.map((r) => ({ ...r, innings: r.innings === 1 ? (1 as const) : (2 as const) }));
    },
    async unsettledOvers(matchId) {
      const rows = await db
        .selectDistinct({
          editionId: predictions.editionId,
          innings: predictions.innings,
          over: predictions.over,
        })
        .from(predictions)
        .where(and(eq(predictions.matchId, matchId), isNull(predictions.settledAt)));
      return rows.map((r) => ({ ...r, innings: r.innings === 1 ? (1 as const) : (2 as const) }));
    },
    async overPicks(over) {
      const rows = await db
        .select({ bucket: predictions.bucket, picks: sql<number>`count(*)::int` })
        .from(predictions)
        .where(sameOver(over))
        .groupBy(predictions.bucket);
      return Object.fromEntries(rows.map((r) => [r.bucket, r.picks]));
    },
    async settleOver(over, winner, settledAt) {
      const points =
        winner === null
          ? null
          : sql`case when ${predictions.bucket} = ${winner} then ${POINTS}::int else 0 end`;
      const rows = await db
        .update(predictions)
        .set({ points, voided: winner === null, settledAt })
        .where(and(sameOver(over), isNull(predictions.settledAt)))
        .returning({ id: predictions.id });
      return rows.length;
    },
    async standings(matchId, filter, limit) {
      const points = sql<number>`sum(${predictions.points})::int`;
      const reachedAt = sql`max(${predictions.settledAt}) filter (where ${predictions.points} > 0)`;
      return db
        .select({
          userId: predictions.userId,
          name: users.name,
          points,
          correct: sql<number>`(count(*) filter (where ${predictions.points} > 0))::int`,
        })
        .from(predictions)
        .innerJoin(users, eq(users.id, predictions.userId))
        .where(
          and(
            eq(predictions.matchId, matchId),
            eq(predictions.voided, false),
            sql`${predictions.points} is not null`,
            'editionId' in filter
              ? eq(predictions.editionId, filter.editionId)
              : gte(predictions.settledAt, filter.since),
          ),
        )
        .groupBy(predictions.userId, users.name)
        .orderBy(sql`${points} desc`, sql`${reachedAt} asc nulls last`, asc(users.name))
        .limit(limit);
    },
  };
}
