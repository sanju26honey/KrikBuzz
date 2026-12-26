import { sendNotification } from 'web-push';
import type { Send } from './service.js';

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
  /** `mailto:` or `https:` contact for the push services. */
  subject: string;
}

/** A notification older than this is not worth waking a phone for. */
const TTL_SECONDS = 5 * 60;

export function webPushSender({ publicKey, privateKey, subject }: VapidKeys): Send {
  return async (subscription, payload) => {
    await sendNotification(subscription, JSON.stringify(payload), {
      vapidDetails: { subject, publicKey, privateKey },
      TTL: TTL_SECONDS,
      timeout: 10_000,
    });
  };
}
