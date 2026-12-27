import {
  type ChatHistoryResponse,
  type ChatMessage,
  type JwtClaims,
  LIMITS,
  type ServerMessage,
} from '@krikbuzz/contracts';
import { ApiError } from './errors.js';
import type { MatchService } from './match-service.js';
import { blockedReason, isAbusive, type Reviewer } from './moderation.js';
import { RateLimiter } from './rate-limit.js';
import type { ChatRecord, Store } from './store.js';

/** Outside slow mode a fan may still not flood: this many messages per window. */
const BURST = 5;
const BURST_MS = 10_000;
const RATE_WINDOW_MS = 10_000;
/** Messages in one match within the window → the wait between two messages of one fan (decision 45). */
const SLOW_STEPS: [messages: number, seconds: number][] = [
  [100, 10],
  [50, 5],
  [25, 3],
];
const MAX_VERDICTS = 1000;

export interface ChatServiceOptions {
  matches: MatchService;
  store: Store;
  /** Sends to the hubs, which pass it on to their fans. */
  publish?: ((matchId: string, message: ServerMessage) => Promise<void>) | undefined;
  /** Judges a reported message. */
  review?: Reviewer;
  /** Judges a message before it is posted. */
  screen?: Reviewer;
  now?: () => number;
}

interface Room {
  /** Send times within the last window, oldest first. */
  recent: number[];
  slowSeconds: number;
  /** When each fan last wrote; only kept for the length of the longest wait. */
  lastSent: Map<string, number>;
}

export class ChatService {
  private readonly rooms = new Map<string, Room>();
  /** One review per message however many reports arrive (decision 22). */
  private readonly verdicts = new Map<string, Promise<boolean>>();
  private readonly burst: RateLimiter;
  private readonly now: () => number;

  constructor(private readonly options: ChatServiceOptions) {
    this.now = options.now ?? Date.now;
    this.burst = new RateLimiter(BURST, BURST_MS, this.now);
  }

  async post(matchId: string, user: JwtClaims, text: string): Promise<ChatMessage> {
    this.options.matches.engine(matchId);
    const blocked = blockedReason(text);
    if (blocked !== undefined) throw new ApiError('moderated', blocked);
    const room = this.room(matchId);
    await this.refresh(matchId, room);

    const now = this.now();
    const wait = (room.lastSent.get(user.sub) ?? -Infinity) + room.slowSeconds * 1000 - now;
    if (wait > 0) {
      throw new ApiError('rate_limited', `slow mode: wait ${Math.ceil(wait / 1000)} s`);
    }
    if (!this.burst.take(user.sub)) {
      throw new ApiError('rate_limited', 'too many messages, wait a few seconds');
    }
    room.lastSent.set(user.sub, now);
    // After the rate limits, so a flood cannot spend the model's budget.
    if (await (this.options.screen ?? isAbusive)(text)) {
      throw new ApiError('moderated', 'keep it clean, please');
    }
    room.recent.push(now);

    const { id, createdAt } = await this.options.store.saveChat({ matchId, userId: user.sub, text });
    const message = this.toMessage({ id, matchId, userId: user.sub, name: user.name, text, createdAt });
    await this.send(matchId, { type: 'chat', message });
    await this.refresh(matchId, room);
    return message;
  }

  async history(matchId: string, before?: string): Promise<ChatHistoryResponse> {
    this.options.matches.engine(matchId);
    const room = this.room(matchId);
    await this.refresh(matchId, room);
    // One extra row tells whether there is an older page.
    const rows = await this.options.store.chatPage(matchId, LIMITS.chatPage + 1, before);
    return {
      messages: rows
        .slice(0, LIMITS.chatPage)
        .reverse()
        .map((row) => this.toMessage(row)),
      more: rows.length > LIMITS.chatPage,
      slowSeconds: room.slowSeconds,
    };
  }

  async report(matchId: string, messageId: string, userId: string): Promise<void> {
    const chat = await this.options.store.findChat(messageId);
    if (chat?.matchId !== matchId) throw new ApiError('not_found', 'no such message');
    if (chat.userId === userId) throw new ApiError('bad_request', 'you cannot report your own message');
    if (chat.retracted) return;
    await this.options.store.addReport(messageId, userId);
    if (!(await this.verdict(chat))) return;
    if (await this.options.store.retractChat(messageId)) {
      await this.send(matchId, { type: 'chat_retract', id: messageId });
    }
  }

  /** Ends slow mode once a spike has passed. */
  async tick(): Promise<void> {
    await Promise.all([...this.rooms].map(([matchId, room]) => this.refresh(matchId, room)));
  }

  /** Where play stood is replayed from the engine, so it needs no column and covers older messages too. */
  private toMessage(chat: Pick<ChatRecord, 'id' | 'matchId' | 'userId' | 'name' | 'text' | 'createdAt'>) {
    const { id, matchId, userId, name, text, createdAt } = chat;
    const engine = this.options.matches.engine(matchId);
    // Never past the ball now due: the database's clock may run ahead of this one.
    const seq = engine.seqAt(Math.min(createdAt.getTime(), this.now()));
    const [ball] = engine.balls(seq, seq);
    const at = ball && { editionId: ball.editionId, innings: ball.innings, over: ball.over, ball: ball.ball };
    const message: ChatMessage = { id, matchId, userId, name, text, ts: createdAt.getTime() };
    return at ? { ...message, at } : message;
  }

  private verdict({ id, text }: ChatRecord): Promise<boolean> {
    let verdict = this.verdicts.get(id);
    if (!verdict) {
      verdict = (this.options.review ?? isAbusive)(text);
      // A failed review is tried again on the next report.
      verdict.catch(() => this.verdicts.delete(id));
      this.verdicts.set(id, verdict);
      const [oldest] = this.verdicts.keys();
      if (this.verdicts.size > MAX_VERDICTS && oldest !== undefined) this.verdicts.delete(oldest);
    }
    return verdict;
  }

  private async refresh(matchId: string, room: Room): Promise<void> {
    const now = this.now();
    while ((room.recent[0] ?? now) <= now - RATE_WINDOW_MS) room.recent.shift();
    const seconds = SLOW_STEPS.find(([messages]) => room.recent.length >= messages)?.[1] ?? 0;
    const longest = Math.max(...SLOW_STEPS.map(([, s]) => s)) * 1000;
    for (const [user, at] of room.lastSent) if (at <= now - longest) room.lastSent.delete(user);
    if (seconds === room.slowSeconds) return;
    room.slowSeconds = seconds;
    await this.send(matchId, { type: 'slow_mode', seconds });
  }

  private room(matchId: string): Room {
    let room = this.rooms.get(matchId);
    if (!room) {
      room = { recent: [], slowSeconds: 0, lastSent: new Map() };
      this.rooms.set(matchId, room);
    }
    return room;
  }

  /** A lost message only delays the screen: fans also fetch over REST. */
  private async send(matchId: string, message: ServerMessage): Promise<void> {
    try {
      await this.options.publish?.(matchId, message);
    } catch (error) {
      console.error(`could not publish ${message.type} of ${matchId}`, error);
    }
  }
}
