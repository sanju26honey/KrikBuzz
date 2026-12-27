import { bucketForRuns, PREDICTION_BUCKETS, type PredictionBucket } from '@krikbuzz/contracts';
import type { MatchService } from './match-service.js';
import type { PredictionService } from './prediction-service.js';
import type { OverKey, Store } from './store.js';

/** Invented fans, so chat and the leaderboards are not empty for a first visitor. */
const NAMES = ['Aarav', 'Meera', 'Kabir', 'Ananya', 'Rohan', 'Ishita', 'Dev', 'Nisha'];
/** Not a bcrypt hash, so no password signs these accounts in. */
const NO_PASSWORD = '!';
/** A chat with fewer messages than the script gets the script. */
const CHAT: [fan: number, text: string][] = [
  [0, 'Here for this one. Who do you have?'],
  [1, 'Chasing side, if the top order holds'],
  [2, 'That field is asking for the sweep'],
  [3, 'What a shot 👏'],
  [4, 'Six an over keeps it close'],
  [5, 'I went 6-10 for this over, fingers crossed'],
  [6, 'No way 😱 how did that not carry'],
  [7, 'Bowling change now, surely'],
  [0, 'Dot balls are building the pressure'],
  [2, 'SIXXX 🔥'],
  [1, 'Still anyone’s game'],
  [4, 'Leaderboard is getting tight'],
];
/** How long ago the first scripted message was said. */
const CHAT_SPAN_MS = 6 * 60_000;
const MAX_OVER = 20;

export interface DemoFansOptions {
  matches: MatchService;
  predictions: PredictionService;
  store: Store;
  /** Whether anyone is on the match; with nobody there, nothing is written. */
  watched?: ((matchId: string) => Promise<boolean>) | undefined;
  now?: () => number;
}

/** A number that is the same for the same text, so picks look mixed but never differ between restarts. */
function hash(text: string): number {
  let h = 2166136261;
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

export class DemoFans {
  private readonly ids: string[] = [];
  /** Overs already dealt with, per `{editionId}/{innings}/{over}`. */
  private readonly done = new Set<string>();
  private busy = false;
  private readonly now: () => number;

  constructor(private readonly options: DemoFansOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Creates the accounts, fills quiet chats and gives every match a leaderboard. Safe to run again. */
  async seed(): Promise<void> {
    const { store, matches } = this.options;
    for (const name of NAMES) {
      const email = `${name.toLowerCase()}@demo.krikbuzz.invalid`;
      const user =
        (await store.createUser({ email, name, passwordHash: NO_PASSWORD, role: 'fan' })) ??
        (await store.findUserByEmail(email));
      if (user) this.ids.push(user.id);
    }
    for (const { id } of matches.list()) {
      await this.chat(id);
      await this.picks(id);
    }
  }

  /** Keeps the current match's board and next over filled while someone is watching. */
  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const { id } of this.options.matches.list()) {
        if (this.options.watched && !(await this.options.watched(id))) continue;
        await this.picks(id);
      }
    } finally {
      this.busy = false;
    }
  }

  private async chat(matchId: string): Promise<void> {
    const { store } = this.options;
    if ((await store.chatPage(matchId, CHAT.length)).length >= CHAT.length) return;
    const step = CHAT_SPAN_MS / CHAT.length;
    for (const [i, [fan, text]] of CHAT.entries()) {
      const userId = this.ids[fan];
      if (userId === undefined) continue;
      const createdAt = new Date(this.now() - (CHAT.length - i) * step);
      await store.saveChat({ matchId, userId, text, createdAt });
    }
  }

  /** Picks for the finished overs of this edition, scored at once, and for the next over. */
  private async picks(matchId: string): Promise<void> {
    const { matches, store, predictions } = this.options;
    const engine = matches.engine(matchId);
    const head = engine.seqAt(this.now());
    const { editionId } = engine.stateAt(head);
    const balls = engine.editionBalls(Number(editionId.slice(editionId.lastIndexOf(':') + 1)), head);
    const last = balls.at(-1);
    if (!last) return;

    const overs = new Map<string, { over: OverKey; runs: number; complete: boolean; seq: number }>();
    for (const b of balls) {
      const key = `${editionId}/${b.innings}/${b.over}`;
      const held = overs.get(key) ?? {
        over: { editionId, innings: b.innings, over: b.over },
        runs: 0,
        complete: false,
        seq: b.seq,
      };
      held.runs += b.runs + b.extras;
      held.complete ||= b.ball === 6;
      held.seq = b.seq;
      overs.set(key, held);
    }

    for (const [key, { over, runs, complete, seq }] of overs) {
      if (!complete || this.done.has(key)) continue;
      // Picks already there were made while the over was still open, here or by a fan: leave them alone.
      if (Object.keys(await store.overPicks(over)).length === 0) {
        for (const [userId, bucket] of this.chosen(key)) {
          await store.savePrediction({ ...over, userId, matchId, bucket });
        }
        await store.settleOver(over, bucketForRuns(runs), new Date(engine.timeOf(seq)));
      }
      this.done.add(key);
    }

    const next: { innings: 1 | 2; over: number } | undefined = last.inningsEnd
      ? last.innings === 1
        ? { innings: 2, over: 1 }
        : undefined
      : last.over < MAX_OVER
        ? { innings: last.innings, over: last.over + 1 }
        : undefined;
    if (!next) return;
    const key = `${editionId}/${next.innings}/${next.over}`;
    if (this.done.has(key)) return;
    this.done.add(key);
    for (const [userId, bucket] of this.chosen(key)) {
      // The over may have started since it was worked out; the next tick has the one after.
      await predictions.predict(matchId, userId, { ...next, bucket }).catch(() => undefined);
    }
  }

  /** Who picks what in an over: most fans, not all of them. */
  private chosen(key: string): [userId: string, bucket: PredictionBucket][] {
    return this.ids.flatMap((userId, fan): [string, PredictionBucket][] => {
      const h = hash(`${key}/${fan}`);
      const bucket = PREDICTION_BUCKETS[(h >>> 8) % PREDICTION_BUCKETS.length];
      return h % 4 === 0 || !bucket ? [] : [[userId, bucket]];
    });
  }
}
