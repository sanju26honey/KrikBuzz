import type { TimelineEntry } from '@krikbuzz/contracts';
import type { Store, UserRecord } from '../src/store.js';

export function createMemoryStore(): Store {
  const users = new Map<string, UserRecord>();
  const timelines = new Map<string, TimelineEntry[]>();
  let nextId = 1;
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
  };
}
