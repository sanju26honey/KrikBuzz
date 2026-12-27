import type { Ball, InningsSummary, PredictionBucket, Role, TimelineEntry } from '@krikbuzz/contracts';
import type { MatchConfig } from '@krikbuzz/engine';

export interface UserRecord {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  role: Role;
}

export type NewUser = Omit<UserRecord, 'id'>;

export interface OverKey {
  editionId: string;
  innings: 1 | 2;
  over: number;
}

export interface NewPrediction extends OverKey {
  userId: string;
  matchId: string;
  bucket: PredictionBucket;
}

export interface PredictionRecord extends OverKey {
  bucket: PredictionBucket;
  points: number | null;
  voided: boolean;
  settledAt: Date | null;
}

/** An edition, or everything settled from a moment on. */
export type LeaderboardFilter = { editionId: string } | { since: Date };

export interface Standing {
  userId: string;
  name: string;
  points: number;
  correct: number;
}

export interface NewChat {
  userId: string;
  matchId: string;
  text: string;
  /** Only for seeded history; otherwise the database's clock. */
  createdAt?: Date;
}

export interface ChatRecord extends NewChat {
  id: string;
  name: string;
  createdAt: Date;
  retracted: boolean;
}

export interface SummaryRecord extends InningsSummary {
  /** `{provider}:{model}` that wrote it. */
  provider: string;
}

export interface PushSubscriptionRecord {
  endpoint: string;
  matchId: string;
  userId: string | null;
  keys: { p256dh: string; auth: string };
  expiresAt: Date;
  lastSentAt: Date | null;
  createdAt: Date;
}

export type NewPushSubscription = Omit<PushSubscriptionRecord, 'lastSentAt' | 'createdAt'>;

/** Everything the API keeps in the database. */
export interface Store {
  findUserByEmail(email: string): Promise<UserRecord | undefined>;
  /** undefined when the email is taken. */
  createUser(user: NewUser): Promise<UserRecord | undefined>;
  /** Creates the admin, or resets the password and role of the account with that email. */
  upsertAdmin(user: NewUser): Promise<void>;
  /** Creates the match row if missing; the timeline refers to it. */
  ensureMatch(config: MatchConfig): Promise<void>;
  loadTimeline(matchId: string, epochId: number): Promise<TimelineEntry[]>;
  appendTimeline(matchId: string, epochId: number, entry: TimelineEntry, userId: string): Promise<void>;
  /** The stored ball with the highest `seq` up to `upTo`; `ts` is when it was bowled. */
  lastBall(matchId: string, upTo: number): Promise<{ seq: number; ts: number } | undefined>;
  /** A ball already stored under the same match and `seq` is replaced. */
  saveBalls(balls: Ball[]): Promise<void>;
  /** Deletes a match's balls up to and including `upTo`. */
  deleteBalls(matchId: string, upTo: number): Promise<void>;
  /** Adds the pick, or changes it while unsettled; false if that over is already settled. */
  savePrediction(prediction: NewPrediction): Promise<boolean>;
  /** A user's picks in one edition, in playing order. */
  userPredictions(userId: string, editionId: string): Promise<PredictionRecord[]>;
  /** Overs of a match that still have unsettled picks. */
  unsettledOvers(matchId: string): Promise<OverKey[]>;
  /** How many picked each bucket. */
  overPicks(over: OverKey): Promise<Partial<Record<PredictionBucket, number>>>;
  /**
   * Scores the unsettled picks of an over: 10 points for `winner`, 3 for a bucket next to it, none for the
   * rest; a null winner voids
   * them. Returns how many were settled.
   */
  settleOver(over: OverKey, winner: PredictionBucket | null, settledAt: Date): Promise<number>;
  /** Most points first, then whoever reached that score first. Void picks do not count. */
  standings(matchId: string, filter: LeaderboardFilter, limit: number): Promise<Standing[]>;
  saveChat(chat: NewChat): Promise<{ id: string; createdAt: Date }>;
  /** Up to `limit` visible messages older than `before`, newest first. */
  chatPage(matchId: string, limit: number, before?: string): Promise<ChatRecord[]>;
  findChat(id: string): Promise<ChatRecord | undefined>;
  /** A second report by the same fan is ignored. */
  addReport(messageId: string, userId: string): Promise<void>;
  /** false if it was already retracted. */
  retractChat(id: string): Promise<boolean>;
  findSummary(editionId: string, innings: 1 | 2): Promise<InningsSummary | undefined>;
  /** The first summary of an innings stays. */
  saveSummary(summary: SummaryRecord): Promise<void>;
  /** Adds the subscription of one endpoint to one match, or renews it (keys, fan and expiry). */
  savePushSubscription(subscription: NewPushSubscription): Promise<void>;
  /** For one match, or for all of them when the endpoint is dead. */
  deletePushSubscription(endpoint: string, matchId?: string): Promise<void>;
  listPushSubscriptions(): Promise<PushSubscriptionRecord[]>;
  /** Records a notification to an endpoint, on every match it follows. */
  markPushSent(endpoint: string, at: Date): Promise<void>;
}
