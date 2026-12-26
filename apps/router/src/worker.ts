/** The Cloudflare Worker: one public address for the API and both hubs. */
import { forwardedHeaders, route, type RouterEnv } from './route.js';

/** A hub that has not answered the upgrade by now is passed over. */
const CONNECT_MS = 5000;

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

function refusal(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status });
}

export function createRouter(
  fetcher: Fetcher = (url, init) => fetch(url, init),
  random: () => number = Math.random,
  connectMs = CONNECT_MS,
): (request: Request, env: RouterEnv) => Promise<Response> {
  return async (request, env) => {
    const found = route(new URL(request.url), env, random);
    if (!found) return refusal(404, 'not_found', 'no such route');
    const headers = forwardedHeaders(
      request.headers,
      env,
      request.headers.get('cf-connecting-ip') ?? undefined,
    );
    const upgrade = request.headers.get('upgrade')?.toLowerCase() === 'websocket';

    if (!found.socket) {
      const [url] = found.urls as [string];
      const body = request.body;
      try {
        return await fetcher(url, {
          method: request.method,
          headers,
          redirect: 'manual',
          // `duplex` is what lets a body be streamed through.
          ...(body === null ? {} : { body, duplex: 'half' }),
        });
      } catch {
        return refusal(502, 'internal', 'the service is not reachable');
      }
    }

    if (!upgrade) return refusal(426, 'bad_request', 'this is a WebSocket address');
    for (const url of found.urls) {
      const gaveUp = new AbortController();
      const timer = setTimeout(() => {
        gaveUp.abort();
      }, connectMs);
      try {
        const response = await fetcher(url, { headers, signal: gaveUp.signal });
        // The response carries the socket; returning it joins the two ends.
        if (response.status === 101) return response;
      } catch {
        // Down or too slow: the other one.
      } finally {
        clearTimeout(timer);
      }
    }
    return refusal(503, 'internal', 'no hub is reachable');
  };
}

export default { fetch: createRouter() };
