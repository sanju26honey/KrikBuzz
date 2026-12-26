/**
 * The on-device copy (decision 28): the current and previous edition of each match, at most 3,000 balls,
 * and nothing for matches unopened for 7 days. Every call is best effort: a full or blocked store must
 * never break the live page.
 */
import type {
  Ball,
  ChatMessage,
  InningsSummary,
  LeaderboardResponse,
  MatchSummary,
} from '@krikbuzz/contracts';
import Dexie, { type Table } from 'dexie';

export const MAX_BALLS = 3000;
export const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

export interface MatchRecord {
  matchId: string;
  epochId: number;
  savedAt: number;
  openedAt: number;
  /** Which team bats first, per edition; balls do not say. */
  battingFirst: Record<string, string>;
}

class KrikBuzzDb extends Dexie {
  balls!: Table<Ball, [string, number]>;
  matches!: Table<MatchRecord, string>;
  lists!: Table<
    {
      key: string;
      matches?: MatchSummary[];
      board?: LeaderboardResponse;
      chat?: ChatMessage[];
      summaries?: InningsSummary[];
    },
    string
  >;

  constructor() {
    super('krikbuzz');
    this.version(1).stores({ balls: '[matchId+seq], [matchId+editionId]', matches: 'matchId', lists: 'key' });
  }
}

let db: KrikBuzzDb | undefined;
const open = (): KrikBuzzDb => (db ??= new KrikBuzzDb());

async function attempt<T>(run: (db: KrikBuzzDb) => Promise<T>, fallback: T): Promise<T> {
  try {
    return await run(open());
  } catch (error) {
    console.warn('on-device storage failed', error);
    return fallback;
  }
}

const ballsOf = (d: KrikBuzzDb, matchId: string) =>
  d.balls.where('[matchId+seq]').between([matchId, Dexie.minKey], [matchId, Dexie.maxKey]);

export function loadMatch(matchId: string): Promise<{ record?: MatchRecord; balls: Ball[] }> {
  return attempt<{ record?: MatchRecord; balls: Ball[] }>(
    async (d) => {
      const record = await d.matches.get(matchId);
      const balls = await ballsOf(d, matchId).toArray();
      return record ? { record, balls } : { balls };
    },
    { balls: [] },
  );
}

export function saveMatch(record: MatchRecord, balls: Ball[]): Promise<void> {
  return attempt(async (d) => {
    await d.matches.put(record);
    if (balls.length === 0) return;
    await d.balls.bulkPut(balls);
    // Edition keys only, so the once-a-second save does not read the whole copy back.
    const keys = (await d.balls
      .where('[matchId+editionId]')
      .between([record.matchId, Dexie.minKey], [record.matchId, Dexie.maxKey])
      .uniqueKeys()) as unknown as [string, string][];
    // Edition ids end in a running number, which does not sort as text.
    const editions = keys.map(([, id]) => id).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    for (const id of editions.slice(0, -2)) {
      await d.balls.where('[matchId+editionId]').equals([record.matchId, id]).delete();
    }
    const extra = (await ballsOf(d, record.matchId).count()) - MAX_BALLS;
    if (extra > 0) await ballsOf(d, record.matchId).limit(extra).delete();
  }, undefined);
}

export function wipeMatch(matchId: string): Promise<void> {
  return attempt(async (d) => {
    await ballsOf(d, matchId).delete();
    await d.matches.delete(matchId);
    await d.lists.delete(`summaries:${matchId}`);
  }, undefined);
}

export async function evictStale(now = Date.now()): Promise<void> {
  const stale = await attempt((d) => d.matches.filter((m) => now - m.openedAt > KEEP_MS).toArray(), []);
  for (const { matchId } of stale) await wipeMatch(matchId);
}

export function saveMatchList(matches: MatchSummary[]): Promise<void> {
  return attempt(async (d) => {
    await d.lists.put({ key: 'matches', matches });
  }, undefined);
}

export function loadMatchList(): Promise<MatchSummary[]> {
  return attempt(async (d) => (await d.lists.get('matches'))?.matches ?? [], []);
}

export function saveLeaderboard(matchId: string, board: LeaderboardResponse): Promise<void> {
  return attempt(async (d) => {
    await d.lists.put({ key: `board:${matchId}:${board.scope}`, board });
  }, undefined);
}

export function loadLeaderboard(
  matchId: string,
  scope: LeaderboardResponse['scope'],
): Promise<LeaderboardResponse | undefined> {
  return attempt(async (d) => (await d.lists.get(`board:${matchId}:${scope}`))?.board, undefined);
}

export function saveChat(matchId: string, chat: ChatMessage[]): Promise<void> {
  return attempt(async (d) => {
    await d.lists.put({ key: `chat:${matchId}`, chat });
  }, undefined);
}

export function loadChat(matchId: string): Promise<ChatMessage[]> {
  return attempt(async (d) => (await d.lists.get(`chat:${matchId}`))?.chat ?? [], []);
}

/** Two innings each of the current and previous edition, the only ones ever shown. */
const MAX_SUMMARIES = 4;

export function saveSummaries(matchId: string, summaries: InningsSummary[]): Promise<void> {
  return attempt(async (d) => {
    const newest = summaries
      .toSorted(
        (a, b) => b.editionId.localeCompare(a.editionId, 'en', { numeric: true }) || b.innings - a.innings,
      )
      .slice(0, MAX_SUMMARIES);
    await d.lists.put({ key: `summaries:${matchId}`, summaries: newest });
  }, undefined);
}

export function loadSummaries(matchId: string): Promise<InningsSummary[]> {
  return attempt(async (d) => (await d.lists.get(`summaries:${matchId}`))?.summaries ?? [], []);
}
