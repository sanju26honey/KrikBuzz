/**
 * The Worker's stand-in for one machine: the same routes and headers, over Node's HTTP server. Used by
 * `pnpm dev` and the kill-a-hub test.
 */
import { createServer, type IncomingMessage, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { Readable } from 'node:stream';
import { forwardedHeaders, route, type RouterEnv } from './route.js';
import { createRouter } from './worker.js';

const CONNECT_MS = 5000;

export interface LocalRouter {
  port: number;
  close(): Promise<void>;
}

function headerPairs(request: IncomingMessage): [string, string][] {
  return Object.entries(request.headers).flatMap(([name, value]) =>
    value === undefined ? [] : [[name, Array.isArray(value) ? value.join(', ') : value]],
  );
}

/** Joins an upgrade to the first of `urls` that accepts it. */
function join(request: IncomingMessage, client: Duplex, head: Buffer, urls: string[], env: RouterEnv): void {
  const [url, ...rest] = urls;
  if (url === undefined) {
    client.end('HTTP/1.1 503 Service Unavailable\r\nconnection: close\r\n\r\n');
    return;
  }
  const headers = forwardedHeaders(headerPairs(request), env, request.socket.remoteAddress);
  const target = new URL(url);
  const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
  const upstream = send(target, { headers: Object.fromEntries(headers), timeout: CONNECT_MS });
  let settled = false;
  const next = (): void => {
    if (settled) return;
    settled = true;
    upstream.destroy();
    if (!client.destroyed) join(request, client, head, rest, env);
  };
  upstream.on('error', next);
  upstream.on('timeout', next);
  upstream.on('response', next);
  upstream.on('upgrade', (response, hub, first) => {
    settled = true;
    // The client may have left while the hub was still answering.
    if (client.destroyed) {
      hub.destroy();
      return;
    }
    upstream.setTimeout(0);
    hub.setTimeout(0);
    const lines = [`HTTP/1.1 101 ${response.statusMessage ?? 'Switching Protocols'}`];
    for (let i = 0; i < response.rawHeaders.length; i += 2) {
      lines.push(`${response.rawHeaders[i] ?? ''}: ${response.rawHeaders[i + 1] ?? ''}`);
    }
    client.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (first.length > 0) client.write(first);
    if (head.length > 0) hub.write(head);
    // Either end going away, however it goes, takes the other with it.
    const drop = (): void => {
      client.destroy();
      hub.destroy();
    };
    for (const end of [client, hub]) {
      end.on('error', drop);
      end.on('close', drop);
    }
    hub.pipe(client);
    client.pipe(hub);
  });
  upstream.end();
}

export async function startLocalRouter(
  port: number,
  env: RouterEnv,
  random: () => number = Math.random,
): Promise<LocalRouter> {
  const handle = createRouter(undefined, random);
  const sockets = new Set<Duplex>();

  const server = createServer((request, response) => {
    const headers = headerPairs(request).filter(
      ([name]) => !['connection', 'keep-alive', 'transfer-encoding', 'content-length'].includes(name),
    );
    if (request.socket.remoteAddress !== undefined) {
      headers.push(['cf-connecting-ip', request.socket.remoteAddress]);
    }
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'OPTIONS';
    const asked = new Request(new URL(request.url ?? '/', 'http://localhost'), {
      method: request.method ?? 'GET',
      headers,
      ...(hasBody ? { body: Readable.toWeb(request), duplex: 'half' } : {}),
    });
    handle(asked, env)
      .then((answer) => {
        const out = Object.fromEntries(
          // `fetch` has already undone any compression.
          [...answer.headers].filter(([name]) => !['content-encoding', 'content-length'].includes(name)),
        );
        response.writeHead(answer.status, out);
        if (!answer.body) {
          response.end();
          return;
        }
        const body = Readable.fromWeb(answer.body);
        body.on('error', () => response.destroy());
        response.on('close', () => body.destroy());
        body.pipe(response);
      })
      .catch((error: unknown) => {
        console.error('router: no answer from the service', error);
        if (!response.headersSent) response.writeHead(502);
        response.end();
      });
  });

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('upgrade', (request, client, head) => {
    client.on('error', () => client.destroy());
    const found = route(new URL(request.url ?? '/', 'http://localhost'), env, random);
    if (!found?.socket) {
      client.end('HTTP/1.1 404 Not Found\r\nconnection: close\r\n\r\n');
      return;
    }
    join(request, client, head, found.urls, env);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, resolve);
  });

  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
        for (const socket of sockets) socket.destroy();
      }),
  };
}
