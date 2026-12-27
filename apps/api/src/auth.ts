import { type AuthResponse, JwtClaims, type LoginRequest, type SignupRequest } from '@krikbuzz/contracts';
import { compare, hash, truncates } from 'bcryptjs';
import { jwtVerify, SignJWT } from 'jose';
import { ApiError } from './errors.js';
import { blockedReason, isAbusive } from './moderation.js';
import type { Store, UserRecord } from './store.js';

const BCRYPT_COST = 10;
const TOKEN_LIFETIME = '7d';

/** The common throwaway-mail services (decision 59). */
const DISPOSABLE_DOMAINS = new Set([
  '10minutemail.com',
  'dispostable.com',
  'fakeinbox.com',
  'getnada.com',
  'guerrillamail.com',
  'maildrop.cc',
  'mailinator.com',
  'sharklasers.com',
  'temp-mail.org',
  'tempmail.com',
  'throwawaymail.com',
  'trashmail.com',
  'yopmail.com',
]);

export interface AuthOptions {
  store: Store;
  jwtSecret: string;
  adminEmail?: string | undefined;
}

export class Auth {
  private readonly key: Uint8Array;
  /** Compared against when the email is unknown, so both failures take as long. */
  private readonly decoy = hash('no such user', BCRYPT_COST);

  constructor(private readonly options: AuthOptions) {
    this.key = new TextEncoder().encode(options.jwtSecret);
  }

  async signup({ email, password, name }: SignupRequest): Promise<AuthResponse> {
    if (DISPOSABLE_DOMAINS.has(email.slice(email.lastIndexOf('@') + 1))) {
      throw new ApiError('bad_request', 'disposable email addresses are not accepted');
    }
    // The name is shown to everyone in chat and on the leaderboard.
    if (blockedReason(name) !== undefined || (await isAbusive(name))) {
      throw new ApiError('moderated', 'choose a different name');
    }
    if (truncates(password)) throw new ApiError('bad_request', 'password is longer than 72 bytes');
    const taken = new ApiError('conflict', 'email is already registered');
    if (email === this.options.adminEmail) throw taken;
    const user = await this.options.store.createUser({
      email,
      name,
      passwordHash: await hash(password, BCRYPT_COST),
      role: 'fan',
    });
    if (!user) throw taken;
    return this.respond(user);
  }

  async login({ email, password }: LoginRequest): Promise<AuthResponse> {
    const user = await this.options.store.findUserByEmail(email);
    const matches = await compare(password, user?.passwordHash ?? (await this.decoy));
    if (!user || !matches) throw new ApiError('unauthorized', 'wrong email or password');
    return this.respond(user);
  }

  async seedAdmin(email: string, password: string): Promise<void> {
    await this.options.store.upsertAdmin({
      email,
      name: 'Admin',
      passwordHash: await hash(password, BCRYPT_COST),
      role: 'admin',
    });
  }

  /** The claims of a `Bearer` header, or a 401. No database hit. */
  async verify(authorization: string | undefined): Promise<JwtClaims> {
    const token = /^Bearer (\S+)$/i.exec(authorization ?? '')?.[1];
    if (token !== undefined) {
      try {
        const { payload } = await jwtVerify(token, this.key, { algorithms: ['HS256'] });
        return JwtClaims.parse(payload);
      } catch {
        // Bad signature, expired or wrong claims: all the same to the caller.
      }
    }
    throw new ApiError('unauthorized', 'sign in first');
  }

  private async respond({ id, email, name, role }: UserRecord): Promise<AuthResponse> {
    const token = await new SignJWT({ name, role })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(id)
      .setIssuedAt()
      .setExpirationTime(TOKEN_LIFETIME)
      .sign(this.key);
    return { token, user: { id, email, name, role } };
  }
}
