import { Redis } from 'ioredis';

/** `commandTimeoutMs` bounds how long a command may wait, for callers that have a fallback. */
export function connect(url: string, commandTimeoutMs?: number): Redis {
  const redis = new Redis(url, {
    maxRetriesPerRequest: 1,
    ...(commandTimeoutMs === undefined ? {} : { commandTimeout: commandTimeoutMs }),
  });
  // ioredis reconnects by itself; without a listener the error would be thrown.
  redis.on('error', (error) => {
    console.error(`redis: ${error.message}`);
  });
  return redis;
}
