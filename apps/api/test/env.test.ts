import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/env.js';

const required = {
  DATABASE_URL: 'postgres://u:p@localhost/db',
  JWT_SECRET: 'x'.repeat(32),
};

describe('API environment', () => {
  it('reads a variable left blank as unset', () => {
    const env = loadEnv({ ...required, ADMIN_EMAIL: '', REDIS_URL: '', GROQ_API_KEY: '' });
    expect([env.ADMIN_EMAIL, env.REDIS_URL, env.GROQ_API_KEY]).toEqual([undefined, undefined, undefined]);
  });

  it('keeps only the origin of the web address, as browsers send it', () => {
    const env = loadEnv({ ...required, WEB_ORIGIN: 'https://krikbuzz.vercel.app/' });
    expect(env.WEB_ORIGIN).toBe('https://krikbuzz.vercel.app');
  });
});
