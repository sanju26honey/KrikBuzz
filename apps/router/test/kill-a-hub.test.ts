/** Two hub processes behind the router: killing the one a fan is on loses no ball (sections 8 and 14). */
import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { HubStatus, ServerMessage } from '@krikbuzz/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { type LocalRouter, startLocalRouter } from '../src/local.js';

// Windows Smart App Control blocks the uWS binary on some PCs. Skip there, but never in CI.
const uws = await import('@krikbuzz/hub/server').catch((error: unknown) => {
  if (process.env['CI']) throw error;
  console.warn(`kill-a-hub skipped, uWebSockets.js did not load: ${String(error)}`);
  return null;
});

const EDGE_KEY = 'kill-a-hub-edge-key';
const main = fileURLToPath(new URL('../../hub/dist/main.js', import.meta.url));

async function startHub(hubId: string, epoch: number): Promise<{ process: ChildProcess; url: string }> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: '0',
    HUB_ID: hubId,
    EDGE_KEY,
    MATCH_EPOCH_MS: String(epoch),
    MATCH_INTERVAL_MS: '100',
  };
  // Balls must not depend on Redis.
  delete env['REDIS_URL'];
  const child = spawn(process.execPath, [main], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  const [line] = (await once(child.stdout, 'data')) as [Buffer];
  const port = Number(/listening on (\d+)/.exec(line.toString())?.[1]);
  return { process: child, url: `http://127.0.0.1:${port}` };
}

const connections = async (url: string): Promise<number> => {
  const response = await fetch(`${url}/status`, { headers: { 'x-edge-key': EDGE_KEY } });
  return HubStatus.parse(await response.json()).connections;
};

describe.skipIf(!uws)('kill a hub mid-stream', () => {
  let router: LocalRouter | undefined;
  const children: ChildProcess[] = [];

  afterAll(async () => {
    await router?.close();
    for (const child of children) child.kill();
  });

  it('the fan reconnects to the other hub and sees every seq exactly once', async () => {
    // One epoch for both, as in production.
    const epoch = Date.now() - 30_000;
    const a = await startHub('a', epoch);
    const b = await startHub('b', epoch);
    children.push(a.process, b.process);
    // Always tries A first, so the hub to kill is known.
    router = await startLocalRouter(
      0,
      { API_URL: 'http://127.0.0.1:1', HUB_A_URL: a.url, HUB_B_URL: b.url, EDGE_KEY },
      () => 0,
    );
    const address = `ws://127.0.0.1:${router.port}/ws?matchId=demo`;

    const seqs: number[] = [];
    /** Reads balls until the socket closes or `enough` says to stop. */
    const listen = (enough: () => boolean) =>
      new Promise<void>((resolve) => {
        const last = seqs.at(-1);
        const since = last === undefined ? '' : `&since=${last}`;
        const socket = new WebSocket(address + since);
        socket.onmessage = (event) => {
          const message = ServerMessage.parse(JSON.parse(String(event.data)));
          if (message.type !== 'ball') return;
          seqs.push(message.seq);
          if (enough()) {
            socket.onclose = null;
            socket.close();
            resolve();
          }
        };
        socket.onclose = () => {
          resolve();
        };
        // A killed hub ends the connection with an error before the close; `onclose` is what matters.
      });

    let killed = false;
    await listen(() => {
      if (!killed && seqs.length >= 30) {
        killed = true;
        a.process.kill();
      }
      return false;
    });
    expect(killed).toBe(true);
    expect(await connections(b.url)).toBe(0);

    const target = seqs.at(-1)! + 30;
    let moved: Promise<number> | undefined;
    await listen(() => {
      moved ??= connections(b.url);
      return seqs.at(-1)! >= target;
    });
    expect(await moved).toBe(1);
    expect(seqs).toEqual(seqs.map((_, i) => seqs[0]! + i));
    expect(seqs.at(-1)).toBeGreaterThanOrEqual(target);
  }, 30_000);
});
