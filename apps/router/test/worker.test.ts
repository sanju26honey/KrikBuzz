import { describe, expect, it } from 'vitest';
import { route, type RouterEnv } from '../src/route.js';
import { createRouter, type Fetcher } from '../src/worker.js';

const env: RouterEnv = {
  API_URL: 'http://api',
  HUB_A_URL: 'http://a',
  HUB_B_URL: 'http://b',
  EDGE_KEY: 'edge-key-of-sixteen-or-more',
};
/** Node cannot build a 101 response; only the status is read. */
const switching: Response = Object.defineProperty(new Response(), 'status', { value: 101 });

function recorder(answer: (url: string) => Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher: Fetcher = (url, init) => {
    calls.push({ url, init });
    return answer(url);
  };
  return { calls, fetcher };
}

const socket = () =>
  new Request('http://edge/ws?matchId=demo&since=7', { headers: { upgrade: 'websocket' } });

describe('routes', () => {
  it('sends the API, both metrics and the sockets to their services', () => {
    const urls = (path: string, random = 0) => route(new URL(path, 'http://edge'), env, () => random)?.urls;
    expect(urls('/api/matches/demo/balls?since=3')).toEqual(['http://api/api/matches/demo/balls?since=3']);
    expect(urls('/api/push/subscribe')).toEqual(['http://api/api/push/subscribe']);
    expect(urls('/metrics')).toEqual(['http://api/metrics']);
    expect(urls('/metrics/hub-b')).toEqual(['http://b/metrics']);
    expect(urls('/ws?matchId=demo')).toEqual(['http://a/ws?matchId=demo', 'http://b/ws?matchId=demo']);
    expect(urls('/ws', 0.9)).toEqual(['http://b/ws', 'http://a/ws']);
    expect(urls('/anything')).toBeUndefined();
  });

  it('adds its own key and the address, and drops what the client claimed', async () => {
    const { calls, fetcher } = recorder(() => Promise.resolve(new Response('ok')));
    await createRouter(fetcher)(
      new Request('http://edge/api/health', {
        headers: { 'x-edge-key': 'guess', 'x-client-ip': '9.9.9.9', 'cf-connecting-ip': '1.2.3.4' },
      }),
      env,
    );
    const sent = new Headers(calls[0]!.init.headers);
    expect(sent.get('x-edge-key')).toBe(env.EDGE_KEY);
    expect(sent.get('x-client-ip')).toBe('1.2.3.4');
  });

  it('falls back to the other hub when the first is down or refuses', async () => {
    for (const first of [() => Promise.reject(new Error('down')), () => Promise.resolve(new Response())]) {
      const { calls, fetcher } = recorder((url) =>
        url.startsWith('http://a') ? first() : Promise.resolve(switching),
      );
      const response = await createRouter(fetcher, () => 0)(socket(), env);
      expect(response).toBe(switching);
      expect(calls.map((c) => c.url)).toEqual([
        'http://a/ws?matchId=demo&since=7',
        'http://b/ws?matchId=demo&since=7',
      ]);
    }
  });

  it('gives up on a hub that does not answer', async () => {
    const fetcher: Fetcher = (url, init) =>
      url.startsWith('http://b')
        ? Promise.resolve(switching)
        : new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => {
              reject(new Error('aborted'));
            });
          });
    expect(await createRouter(fetcher, () => 0, 20)(socket(), env)).toBe(switching);
  });

  it('says so when neither hub, or the API, is reachable', async () => {
    const { fetcher } = recorder(() => Promise.reject(new Error('down')));
    const router = createRouter(fetcher);
    expect((await router(socket(), env)).status).toBe(503);
    expect((await router(new Request('http://edge/api/matches'), env)).status).toBe(502);
  });
});
