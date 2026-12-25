import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const roleEnum = pgEnum('role', ['fan', 'admin']);
export const bucketEnum = pgEnum('prediction_bucket', ['0-5', '6-10', '11+']);
export const chatStatusEnum = pgEnum('chat_status', ['visible', 'retracted']);
export const timelineKindEnum = pgEnum('timeline_kind', [
  'start',
  'pause',
  'resume',
  'speed',
  'reset',
  'inject',
]);

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Stored lower-cased (contracts normalise it). */
    email: text('email').notNull(),
    name: text('name').notNull(),
    passwordHash: text('password_hash').notNull(),
    role: roleEnum('role').notNull().default('fan'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('users_email_key').on(t.email)],
);

export const matches = pgTable('matches', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  teamA: text('team_a').notNull(),
  teamB: text('team_b').notNull(),
  seed: integer('seed').notNull(),
  /** Wall-clock ms of seq 0. Re-seeding sets a new epoch and bumps epoch_id. */
  epochMs: bigint('epoch_ms', { mode: 'number' }).notNull(),
  epochId: integer('epoch_id').notNull().default(1),
  intervalMs: integer('interval_ms').notNull().default(2500),
  createdAt: createdAt(),
});

export const editions = pgTable(
  'editions',
  {
    /** Engine-built id `{matchId}:{epochId}:{n}`, so hubs know it without the DB. */
    id: text('id').primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    epochId: integer('epoch_id').notNull(),
    n: integer('n').notNull(),
    startSeq: integer('start_seq').notNull(),
    endSeq: integer('end_seq'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('editions_match_epoch_n_key').on(t.matchId, t.epochId, t.n)],
);

/** Admin overrides and speed/pause segments, applied from `from_seq` onwards. */
export const timeline = pgTable(
  'timeline',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    epochId: integer('epoch_id').notNull(),
    fromSeq: integer('from_seq').notNull(),
    kind: timelineKindEnum('kind').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [index('timeline_match_seq_idx').on(t.matchId, t.epochId, t.fromSeq)],
);

/** Every delivery, written one over per batch by the API. `payload` is the contract `Ball` minus the columns. */
export const balls = pgTable(
  'balls',
  {
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    editionId: text('edition_id').notNull(),
    innings: smallint('innings').notNull(),
    over: smallint('over').notNull(),
    ball: smallint('ball').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.matchId, t.seq] })],
);

export const predictions = pgTable(
  'predictions',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    editionId: text('edition_id').notNull(),
    innings: smallint('innings').notNull(),
    over: smallint('over').notNull(),
    bucket: bucketEnum('bucket').notNull(),
    /** null until settled; stays null when the over was void. */
    points: integer('points'),
    voided: boolean('voided').notNull().default(false),
    settledAt: timestamp('settled_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('predictions_user_over_key').on(t.userId, t.editionId, t.innings, t.over),
    index('predictions_over_idx').on(t.editionId, t.innings, t.over),
    index('predictions_match_settled_idx').on(t.matchId, t.settledAt),
  ],
);

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    text: text('text').notNull(),
    status: chatStatusEnum('status').notNull().default('visible'),
    createdAt: createdAt(),
  },
  (t) => [index('chat_messages_match_id_idx').on(t.matchId, t.id.desc())],
);

export const chatReports = pgTable(
  'chat_reports',
  {
    messageId: bigint('message_id', { mode: 'number' })
      .notNull()
      .references(() => chatMessages.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.userId] })],
);

export const inningsSummaries = pgTable(
  'innings_summaries',
  {
    editionId: text('edition_id').notNull(),
    innings: smallint('innings').notNull(),
    summary: text('summary').notNull(),
    highlights: jsonb('highlights').$type<string[]>().notNull(),
    /** e.g. `groq:<model>`, `gemini:<model>`, `template`. */
    provider: text('provider').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.editionId, t.innings] })],
);

export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull(),
    keys: jsonb('keys').$type<{ p256dh: string; auth: string }>().notNull(),
    /** Alerts lapse after 1 h unless the fan taps "keep alerts on". */
    expiresAt: timestamp('expires_at', { withTimezone: true })
      .notNull()
      .default(sql`now() + interval '1 hour'`),
    lastSentAt: timestamp('last_sent_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('push_subscriptions_endpoint_match_key').on(t.endpoint, t.matchId),
    index('push_subscriptions_match_expires_idx').on(t.matchId, t.expiresAt),
  ],
);
