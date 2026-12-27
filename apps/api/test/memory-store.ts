import { type Ball, pointsFor, type TimelineEntry } from '@krikbuzz/contracts';
import type {
  ChatRecord,
  NewPrediction,
  PushSubscriptionRecord,
  OverKey,
  PredictionRecord,
  Store,
  SummaryRecord,
  UserRecord,
} from '../src/store.js';

export function createMemoryStore(now: () => number = Date.now): Store {
  const users = new Map<string, UserRecord>();
  const timelines = new Map<string, TimelineEntry[]>();
  let nextId = 1;
  const picks: (NewPrediction & PredictionRecord)[] = [];
  const sameOver = (a: OverKey, b: OverKey) =>
    a.editionId === b.editionId && a.innings === b.innings && a.over === b.over;
  const chats: ChatRecord[] = [];
  const summaries = new Map<string, SummaryRecord>();
  const pushes = new Map<string, PushSubscriptionRecord>();
  const pushKey = (endpoint: string, matchId: string) => `${endpoint} ${matchId}`;
  const balls = new Map<string, Map<number, Ball>>();
  const key = (matchId: string, epochId: number) => `${matchId}:${epochId}`;
  return {
    findUserByEmail: (email) => Promise.resolve(users.get(email)),
    createUser: (user) => {
      if (users.has(user.email)) return Promise.resolve(undefined);
      const record = { ...user, id: String(nextId++) };
      users.set(user.email, record);
      return Promise.resolve(record);
    },
    upsertAdmin: (user) => {
      users.set(user.email, { ...user, id: users.get(user.email)?.id ?? String(nextId++) });
      return Promise.resolve();
    },
    ensureMatch: () => Promise.resolve(),
    loadTimeline: (matchId, epochId) => Promise.resolve([...(timelines.get(key(matchId, epochId)) ?? [])]),
    appendTimeline: (matchId, epochId, entry) => {
      const k = key(matchId, epochId);
      timelines.set(k, [...(timelines.get(k) ?? []), entry]);
      return Promise.resolve();
    },
    lastBall: (matchId, upTo) => {
      const held = [...(balls.get(matchId)?.values() ?? [])].filter((b) => b.seq <= upTo);
      const last = held.sort((a, b) => b.seq - a.seq)[0];
      return Promise.resolve(last && { seq: last.seq, ts: last.hubTs });
    },
    saveBalls: (batch) => {
      for (const ball of batch) {
        const held = balls.get(ball.matchId) ?? new Map<number, Ball>();
        balls.set(ball.matchId, held.set(ball.seq, ball));
      }
      return Promise.resolve();
    },
    deleteBalls: (matchId, upTo) => {
      for (const seq of balls.get(matchId)?.keys() ?? []) if (seq <= upTo) balls.get(matchId)?.delete(seq);
      return Promise.resolve();
    },
    savePrediction: (prediction) => {
      const held = picks.find((p) => p.userId === prediction.userId && sameOver(p, prediction));
      if (held?.settledAt) return Promise.resolve(false);
      if (held) held.bucket = prediction.bucket;
      else picks.push({ ...prediction, points: null, voided: false, settledAt: null });
      return Promise.resolve(true);
    },
    userPredictions: (userId, editionId) =>
      Promise.resolve(
        picks
          .filter((p) => p.userId === userId && p.editionId === editionId)
          .sort((a, b) => a.innings - b.innings || a.over - b.over),
      ),
    unsettledOvers: (matchId) =>
      Promise.resolve(
        picks
          .filter((p) => p.matchId === matchId && !p.settledAt)
          .map(({ editionId, innings, over }) => ({ editionId, innings, over })),
      ),
    overPicks: (over) => {
      const counts: Record<string, number> = {};
      for (const p of picks) if (sameOver(p, over)) counts[p.bucket] = (counts[p.bucket] ?? 0) + 1;
      return Promise.resolve(counts);
    },
    settleOver: (over, winner, settledAt) => {
      const open = picks.filter((p) => sameOver(p, over) && !p.settledAt);
      for (const p of open) {
        p.points = winner === null ? null : pointsFor(p.bucket, winner);
        p.voided = winner === null;
        p.settledAt = settledAt;
      }
      return Promise.resolve(open.length);
    },
    standings: (matchId, filter, limit) => {
      const counted = picks.filter(
        (p) =>
          p.matchId === matchId &&
          p.points !== null &&
          ('editionId' in filter ? p.editionId === filter.editionId : p.settledAt! >= filter.since),
      );
      const rows = [...users.values()].flatMap((user) => {
        const own = counted.filter((p) => p.userId === user.id);
        if (own.length === 0) return [];
        const won = own.filter((p) => p.points! > 0);
        const reachedAt = won.length ? Math.max(...won.map((p) => p.settledAt!.getTime())) : Infinity;
        const points = won.reduce((sum, p) => sum + p.points!, 0);
        const correct = won.filter((p) => p.points === 10).length;
        return [{ userId: user.id, name: user.name, points, correct, reachedAt }];
      });
      rows.sort((a, b) => b.points - a.points || a.reachedAt - b.reachedAt || a.name.localeCompare(b.name));
      return Promise.resolve(rows.slice(0, limit).map(({ reachedAt: _, ...row }) => row));
    },
    saveChat: (chat) => {
      const name = [...users.values()].find((u) => u.id === chat.userId)?.name ?? '';
      const createdAt = chat.createdAt ?? new Date(now());
      const record = { ...chat, id: String(nextId++), name, createdAt, retracted: false };
      chats.push(record);
      return Promise.resolve(record);
    },
    chatPage: (matchId, limit, before) =>
      Promise.resolve(
        chats
          .filter((c) => c.matchId === matchId && !c.retracted)
          .filter((c) => before === undefined || Number(c.id) < Number(before))
          .reverse()
          .slice(0, limit),
      ),
    findChat: (id) => Promise.resolve(chats.find((c) => c.id === id)),
    addReport: () => Promise.resolve(),
    retractChat: (id) => {
      const chat = chats.find((c) => c.id === id && !c.retracted);
      if (chat) chat.retracted = true;
      return Promise.resolve(chat !== undefined);
    },
    findSummary: (editionId, innings) => {
      const row = summaries.get(`${editionId}/${innings}`);
      if (!row) return Promise.resolve(undefined);
      const { provider: _, ...summary } = row;
      return Promise.resolve(summary);
    },
    saveSummary: (summary) => {
      const k = `${summary.editionId}/${summary.innings}`;
      if (!summaries.has(k)) summaries.set(k, summary);
      return Promise.resolve();
    },
    savePushSubscription: (subscription) => {
      const k = pushKey(subscription.endpoint, subscription.matchId);
      const held = pushes.get(k);
      pushes.set(k, {
        lastSentAt: held?.lastSentAt ?? null,
        createdAt: held?.createdAt ?? new Date(0),
        ...subscription,
      });
      return Promise.resolve();
    },
    deletePushSubscription: (endpoint, matchId) => {
      for (const [k, row] of pushes) {
        if (row.endpoint === endpoint && (matchId === undefined || row.matchId === matchId)) pushes.delete(k);
      }
      return Promise.resolve();
    },
    listPushSubscriptions: () => Promise.resolve([...pushes.values()].map((row) => ({ ...row }))),
    markPushSent: (endpoint, at) => {
      for (const row of pushes.values()) if (row.endpoint === endpoint) row.lastSentAt = at;
      return Promise.resolve();
    },
  };
}
