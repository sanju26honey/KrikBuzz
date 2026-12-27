import { HubReactionsMsg } from '@krikbuzz/contracts';
import { connect } from './redis.js';

const PREFIX = 'rx:';

export interface ReactionExchange {
  publish(matchId: string, message: HubReactionsMsg): Promise<void>;
  close(): void;
}

/** Hubs tell each other their reaction counts; `receive` also hears this hub's own messages. */
export function createReactionExchange(
  url: string,
  matchIds: readonly string[],
  receive: (matchId: string, message: HubReactionsMsg) => void,
): ReactionExchange {
  const publisher = connect(url, 1000);
  const subscriber = connect(url);
  subscriber.on('message', (channel, raw) => {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return;
    }
    const message = HubReactionsMsg.safeParse(json);
    if (message.success) receive(channel.slice(PREFIX.length), message.data);
  });
  // ioredis subscribes once it connects, so Redis being down does not stop the hub.
  void subscriber.subscribe(...matchIds.map((id) => PREFIX + id)).catch((error: unknown) => {
    console.error('redis: could not subscribe to reactions', error);
  });
  return {
    async publish(matchId, message) {
      await publisher.publish(PREFIX + matchId, JSON.stringify(message));
    },
    close: () => {
      publisher.disconnect();
      subscriber.disconnect();
    },
  };
}
