import { connect } from './redis.js';

/** How long a hub's mark lasts, so a hub that dies stops counting. */
export const PRESENCE_MS = 5 * 60_000;

/** Which matches have viewers: one entry per hub, scored with the time it lapses. */
export interface Presence {
  set(matchId: string, hubId: string, watched: boolean): Promise<void>;
  watched(matchId: string): Promise<boolean>;
  close(): void;
}

const key = (matchId: string): string => `presence:${matchId}`;

export function createPresence(url: string): Presence {
  const redis = connect(url, 1000);
  return {
    async set(matchId, hubId, watched) {
      if (!watched) {
        await redis.zrem(key(matchId), hubId);
        return;
      }
      await redis
        .multi()
        .zadd(key(matchId), Date.now() + PRESENCE_MS, hubId)
        .pexpire(key(matchId), PRESENCE_MS)
        .exec();
    },
    async watched(matchId) {
      return (await redis.zcount(key(matchId), Date.now(), '+inf')) > 0;
    },
    close: () => {
      redis.disconnect();
    },
  };
}
