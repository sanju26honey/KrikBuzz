import { pointsFor, PREDICTION_BUCKETS, TimelineEntry } from '@krikbuzz/contracts';
import {
  balls,
  chatMessages,
  chatReports,
  type Db,
  inningsSummaries,
  matches,
  predictions,
  pushSubscriptions,
  timeline,
  users,
} from '@krikbuzz/db';
import { and, asc, desc, eq, gte, isNull, lt, lte, type SQL, sql } from 'drizzle-orm';
import type { OverKey, Store } from './store.js';

const POINTS = 10;

const sameOver = ({ editionId, innings, over }: OverKey) =>
  and(eq(predictions.editionId, editionId), eq(predictions.innings, innings), eq(predictions.over, over));

export function createDbStore(db: Db): Store {
  const chats = async (where: SQL | undefined, limit: number) => {
    const rows = await db
      .select({
        id: chatMessages.id,
        matchId: chatMessages.matchId,
        userId: chatMessages.userId,
        name: users.name,
        text: chatMessages.text,
        createdAt: chatMessages.createdAt,
        status: chatMessages.status,
      })
      .from(chatMessages)
      .innerJoin(users, eq(users.id, chatMessages.userId))
      .where(where)
      .orderBy(desc(chatMessages.id))
      .limit(limit);
    return rows.map(({ id, status, ...row }) => ({
      ...row,
      id: String(id),
      retracted: status === 'retracted',
    }));
  };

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
    async lastBall(matchId, upTo) {
      const [row] = await db
        .select({ seq: balls.seq, payload: balls.payload })
        .from(balls)
        .where(and(eq(balls.matchId, matchId), lte(balls.seq, upTo)))
        .orderBy(desc(balls.seq))
        .limit(1);
      return row && { seq: row.seq, ts: Number(row.payload['hubTs']) };
    },
    async saveBalls(batch) {
      if (batch.length === 0) return;
      await db
        .insert(balls)
        .values(
          batch.map(({ matchId, seq, editionId, innings, over, ball, ...payload }) => ({
            matchId,
            seq,
            editionId,
            innings,
            over,
            ball,
            payload,
          })),
        )
        .onConflictDoUpdate({
          target: [balls.matchId, balls.seq],
          set: {
            editionId: sql`excluded.edition_id`,
            innings: sql`excluded.innings`,
            over: sql`excluded.over`,
            ball: sql`excluded.ball`,
            payload: sql`excluded.payload`,
          },
        });
    },
    async deleteBalls(matchId, upTo) {
      await db.delete(balls).where(and(eq(balls.matchId, matchId), lte(balls.seq, upTo)));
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
          : sql`case ${predictions.bucket} ${sql.join(
              PREDICTION_BUCKETS.map((b) => sql`when ${b} then ${pointsFor(b, winner)}::int`),
              sql` `,
            )} end`;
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
          correct: sql<number>`(count(*) filter (where ${predictions.points} = ${POINTS}))::int`,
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
    async saveChat(chat) {
      const [row] = await db
        .insert(chatMessages)
        .values(chat)
        .returning({ id: chatMessages.id, createdAt: chatMessages.createdAt });
      if (!row) throw new Error('chat insert returned no row');
      return { id: String(row.id), createdAt: row.createdAt };
    },
    chatPage: (matchId, limit, before) =>
      chats(
        and(
          eq(chatMessages.matchId, matchId),
          eq(chatMessages.status, 'visible'),
          before === undefined ? undefined : lt(chatMessages.id, Number(before)),
        ),
        limit,
      ),
    async findChat(id) {
      const [row] = await chats(eq(chatMessages.id, Number(id)), 1);
      return row;
    },
    async addReport(messageId, userId) {
      await db
        .insert(chatReports)
        .values({ messageId: Number(messageId), userId })
        .onConflictDoNothing();
    },
    async retractChat(id) {
      const rows = await db
        .update(chatMessages)
        .set({ status: 'retracted' })
        .where(and(eq(chatMessages.id, Number(id)), eq(chatMessages.status, 'visible')))
        .returning({ id: chatMessages.id });
      return rows.length > 0;
    },
    async findSummary(editionId, innings) {
      const [row] = await db
        .select()
        .from(inningsSummaries)
        .where(and(eq(inningsSummaries.editionId, editionId), eq(inningsSummaries.innings, innings)))
        .limit(1);
      return row && { editionId, innings, summary: row.summary, highlights: row.highlights };
    },
    async saveSummary(summary) {
      await db.insert(inningsSummaries).values(summary).onConflictDoNothing();
    },
    async savePushSubscription(subscription) {
      const { userId, keys, expiresAt } = subscription;
      await db
        .insert(pushSubscriptions)
        .values(subscription)
        .onConflictDoUpdate({
          target: [pushSubscriptions.endpoint, pushSubscriptions.matchId],
          set: { userId, keys, expiresAt },
        });
    },
    async deletePushSubscription(endpoint, matchId) {
      await db
        .delete(pushSubscriptions)
        .where(
          and(
            eq(pushSubscriptions.endpoint, endpoint),
            matchId === undefined ? undefined : eq(pushSubscriptions.matchId, matchId),
          ),
        );
    },
    listPushSubscriptions: () => db.select().from(pushSubscriptions),
    async markPushSent(endpoint, at) {
      await db
        .update(pushSubscriptions)
        .set({ lastSentAt: at })
        .where(eq(pushSubscriptions.endpoint, endpoint));
    },
  };
}
