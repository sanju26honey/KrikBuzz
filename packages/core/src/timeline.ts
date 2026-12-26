import { ServerMessage, type TimelineEntry, TimelineMsg } from '@krikbuzz/contracts';
import { Redis } from 'ioredis';

const channel = (matchId: string): string => `ev:${matchId}`;
const key = (matchId: string): string => `tl:${matchId}`;

function connect(url: string): Redis {
  const redis = new Redis(url, { maxRetriesPerRequest: 1 });
  // ioredis reconnects by itself; without a listener the error would be thrown.
  redis.on('error', (error) => {
    console.error(`redis: ${error.message}`);
  });
  return redis;
}

export interface TimelinePublisher {
  publish(matchId: string, epochId: number, entries: readonly TimelineEntry[]): Promise<void>;
  close(): void;
}

export interface EventPublisher extends TimelinePublisher {
  /** Publishes a message the hubs pass on to the match's fans. */
  send: (matchId: string, message: ServerMessage) => Promise<void>;
}

/** The messages only the API produces; anything else on the channel is not forwarded. */
const EVENTS = new Set<ServerMessage['type']>([
  'prediction_window',
  'prediction_result',
  'leaderboard',
  'chat',
  'chat_retract',
  'slow_mode',
]);

export function createEventPublisher(url: string): EventPublisher {
  const redis = connect(url);
  return {
    async publish(matchId, epochId, entries) {
      const message = JSON.stringify({
        type: 'timeline',
        epochId,
        entries: [...entries],
      } satisfies TimelineMsg);
      await redis.set(key(matchId), message);
      await redis.publish(channel(matchId), message);
    },
    send: async (matchId, message) => {
      await redis.publish(channel(matchId), JSON.stringify(message));
    },
    close: () => {
      redis.disconnect();
    },
  };
}

/**
 * Calls `apply` with a match's full override list: the stored one on every (re)connect, then each change.
 * `forward` gets each API event, still serialised. Returns a function that stops listening.
 */
export function subscribeTimelines(
  url: string,
  matches: readonly { id: string; epochId: number }[],
  apply: (matchId: string, entries: TimelineEntry[]) => void,
  forward?: (matchId: string, message: string) => void,
): () => void {
  const subscriber = connect(url);
  const reader = connect(url);
  // The list only grows within an epoch, so a shorter one is a stale read racing a newer message.
  const seen = new Map<string, number>();

  const receive = (matchId: string, raw: string | null): void => {
    const match = matches.find((m) => m.id === matchId);
    if (!match || raw === null) return;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return;
    }
    const event = ServerMessage.safeParse(json);
    if (event.success) {
      if (EVENTS.has(event.data.type)) forward?.(matchId, raw);
      return;
    }
    const message = TimelineMsg.safeParse(json);
    if (!message.success || message.data.epochId !== match.epochId) return;
    if (message.data.entries.length < (seen.get(matchId) ?? 0)) return;
    seen.set(matchId, message.data.entries.length);
    apply(matchId, message.data.entries);
  };

  const load = async (): Promise<void> => {
    for (const { id } of matches) receive(id, await reader.get(key(id)));
  };

  subscriber.on('message', (name, raw) => {
    receive(name.slice('ev:'.length), raw);
  });
  subscriber.on('ready', () => {
    void load().catch((error: unknown) => {
      console.error('redis: could not load timelines', error);
    });
  });
  // Redis being down must not stop the caller from starting; ioredis subscribes once it connects.
  void subscriber.subscribe(...matches.map((m) => channel(m.id))).catch((error: unknown) => {
    console.error('redis: could not subscribe', error);
  });

  return () => {
    subscriber.disconnect();
    reader.disconnect();
  };
}
