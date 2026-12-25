import type { Role, TimelineEntry } from '@krikbuzz/contracts';
import type { MatchConfig } from '@krikbuzz/engine';

export interface UserRecord {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  role: Role;
}

export type NewUser = Omit<UserRecord, 'id'>;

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
}
