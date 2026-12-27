import { HubStatus, LIMITS, WS_CLOSE, WsQuery } from '@krikbuzz/contracts';
import { PROMETHEUS_TYPE } from '@krikbuzz/core';
import uWS from 'uWebSockets.js';
import { type AccessOptions, type Arrival, createAccess } from './access.js';
import { type Client, Hub, type HubOptions } from './hub.js';
import { hubMetrics } from './metrics.js';

const PING_MS = 20_000;
const REACTIONS_MS = 1000;

interface SocketData {
  query: WsQuery | null;
  arrival: Arrival;
  client?: Client;
  release?: () => void;
}

export interface ServerOptions extends Omit<HubOptions, 'publish'>, AccessOptions {
  hubId?: string;
  events?: () => HubStatus['events'];
}

export interface HubServer {
  port: number;
  hub: Hub;
  stop(): void;
}

/** The request is only readable while its handler runs, so what is needed later is copied out. */
function arrivalOf(res: uWS.HttpResponse, req: uWS.HttpRequest): Arrival {
  const headers = new Map<string, string>();
  req.forEach((name, value) => headers.set(name, value));
  return {
    header: (name) => headers.get(name) ?? '',
    remoteAddress: Buffer.from(res.getRemoteAddressAsText()).toString(),
  };
}

export async function startServer(port: number, options: ServerOptions): Promise<HubServer> {
  const app = uWS.App();
  const hub = new Hub({ ...options, publish: (topic, message) => app.publish(topic, message) });
  const access = createAccess(options);
  const hubId = options.hubId ?? 'hub';
  const status = (): HubStatus => ({
    hubId,
    ...hub.status(),
    refusedByIpCap: access.refused,
    events: options.events?.() ?? 'off',
  });

  // For the host's health check and the pinger, which have no edge key.
  app.get('/health', (res) => {
    res.writeHeader('content-type', 'application/json').end('{"status":"ok"}');
  });

  const guarded = (path: string, type: string, body: () => string) => {
    app.get(path, (res, req) => {
      if (!access.viaRouter(arrivalOf(res, req))) {
        res.writeStatus('403 Forbidden').end();
        return;
      }
      res.writeHeader('content-type', type).writeHeader('cache-control', 'no-store').end(body());
    });
  };
  guarded('/status', 'application/json', () => JSON.stringify(status()));
  guarded('/metrics', PROMETHEUS_TYPE, () => hubMetrics(hub, status()));

  app.ws<SocketData>('/ws', {
    maxPayloadLength: LIMITS.clientWsMessageBytes,
    // Above the 1 MB at which the hub itself closes a slow consumer with 4008.
    maxBackpressure: 4 * 1024 * 1024,
    idleTimeout: 60,
    upgrade: (res, req, context) => {
      const arrival = arrivalOf(res, req);
      if (!access.admits(arrival)) {
        res.writeStatus('403 Forbidden').end();
        return;
      }
      const since = req.getQuery('since');
      const parsed = WsQuery.safeParse({
        matchId: req.getQuery('matchId'),
        ...(since === undefined || since === '' ? {} : { since }),
      });
      res.upgrade<SocketData>(
        { query: parsed.success ? parsed.data : null, arrival },
        req.getHeader('sec-websocket-key'),
        req.getHeader('sec-websocket-protocol'),
        req.getHeader('sec-websocket-extensions'),
        context,
      );
    },
    open: (ws) => {
      const data = ws.getUserData();
      const release = access.take(data.arrival);
      if (!release) {
        ws.end(WS_CLOSE.tooManyConnections, 'too many connections from this address');
        return;
      }
      const client: Client = {
        send: (message) => void ws.send(message),
        bufferedBytes: () => ws.getBufferedAmount(),
        subscribe: (topic) => void ws.subscribe(topic),
        close: (code, reason) => {
          ws.end(code, reason);
        },
      };
      data.release = release;
      data.client = client;
      ws.cork(() => {
        hub.open(client, data.query);
      });
    },
    drain: (ws) => {
      const { client } = ws.getUserData();
      if (client) hub.drain(client);
    },
    message: (ws, message) => {
      const { client } = ws.getUserData();
      if (client) hub.message(client, Buffer.from(message).toString());
    },
    close: (ws) => {
      const { client, release } = ws.getUserData();
      release?.();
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

  const reactor = setInterval(() => {
    hub.flushReactions();
  }, REACTIONS_MS);

  return {
    port: uWS.us_socket_local_port(socket),
    hub,
    stop: () => {
      clearTimeout(timer);
      clearInterval(pinger);
      clearInterval(reactor);
      app.close();
    },
  };
}
