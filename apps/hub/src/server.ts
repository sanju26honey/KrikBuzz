import { parseClientMessage, WsQuery, LIMITS } from '@krikbuzz/contracts';
import uWS from 'uWebSockets.js';
import { type Client, Hub, type HubOptions } from './hub.js';

const PING_MS = 20_000;

interface SocketData {
  query: WsQuery | null;
  client?: Client;
}

export interface HubServer {
  port: number;
  hub: Hub;
  stop(): void;
}

export async function startServer(port: number, options: Omit<HubOptions, 'publish'>): Promise<HubServer> {
  const app = uWS.App();
  const hub = new Hub({ ...options, publish: (topic, message) => app.publish(topic, message) });

  app.ws<SocketData>('/ws', {
    maxPayloadLength: LIMITS.clientWsMessageBytes,
    // Above the 1 MB at which the hub itself closes a slow consumer with 4008.
    maxBackpressure: 4 * 1024 * 1024,
    idleTimeout: 60,
    upgrade: (res, req, context) => {
      const since = req.getQuery('since');
      const parsed = WsQuery.safeParse({
        matchId: req.getQuery('matchId'),
        ...(since === undefined || since === '' ? {} : { since }),
      });
      res.upgrade<SocketData>(
        { query: parsed.success ? parsed.data : null },
        req.getHeader('sec-websocket-key'),
        req.getHeader('sec-websocket-protocol'),
        req.getHeader('sec-websocket-extensions'),
        context,
      );
    },
    open: (ws) => {
      const client: Client = {
        send: (message) => void ws.send(message),
        bufferedBytes: () => ws.getBufferedAmount(),
        subscribe: (topic) => void ws.subscribe(topic),
        close: (code, reason) => {
          ws.end(code, reason);
        },
      };
      const data = ws.getUserData();
      data.client = client;
      ws.cork(() => {
        hub.open(client, data.query);
      });
    },
    drain: (ws) => {
      const { client } = ws.getUserData();
      if (client) hub.drain(client);
    },
    message: (_ws, message) => {
      // pong, ack and react are accepted and, until latency sampling and reactions exist, ignored.
      parseClientMessage(Buffer.from(message).toString());
    },
    close: (ws) => {
      const { client } = ws.getUserData();
      if (client) hub.close(client);
    },
  });

  const socket = await new Promise<uWS.us_listen_socket>((resolve, reject) => {
    app.listen(port, (listening) => {
      if (listening) resolve(listening);
      else reject(new Error(`cannot listen on port ${port}`));
    });
  });

  let timer: NodeJS.Timeout;
  const schedule = (): void => {
    timer = setTimeout(() => {
      hub.tick();
      schedule();
    }, hub.msToNextTick());
  };
  schedule();
  const pinger = setInterval(() => {
    hub.ping();
  }, PING_MS);

  return {
    port: uWS.us_socket_local_port(socket),
    hub,
    stop: () => {
      clearTimeout(timer);
      clearInterval(pinger);
      app.close();
    },
  };
}
