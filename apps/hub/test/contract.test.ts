import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Ball, HubStatus, ServerMessage, WS_CLOSE } from '@krikbuzz/contracts';
import { createEventPublisher } from '@krikbuzz/core';
import { defaultMatches } from '@krikbuzz/engine';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HubServer } from '../src/server.js';

// Windows Smart App Control blocks the uWS binary on some PCs. Skip there, but never in CI.
const server = await import('../src/server.js').catch((error: unknown) => {
  if (process.env['CI']) throw error;
  console.warn(`contract tests skipped, uWebSockets.js did not load: ${String(error)}`);
  return null;
});

const INTERVAL = 100;
const EPOCH = Date.now() - 60_000;

/** Opens a socket and resolves once `count` balls have arrived. */
function balls(port: number, query: string, count: number): Promise<Ball[]> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?${query}`);
    const got: Ball[] = [];
    socket.onmessage = (event) => {
      const message = ServerMessage.parse(JSON.parse(String(event.data)));
      if (message.type === 'ball') got.push(message);
      if (got.length === count) {
        socket.close();
        resolve(got);
      }
    };
    socket.onerror = () => {
      reject(new Error(`socket error for ${query}`));
    };
  });
}

const contiguousFrom = (first: number, got: Ball[]) => {
  expect(got.map((b) => b.seq)).toEqual(got.map((_, i) => first + i));
};

describe.skipIf(!server)('/ws contract', () => {
  let hub: HubServer;

  beforeAll(async () => {
    hub = await server!.startServer(0, {
      matches: defaultMatches({ epochMs: EPOCH, intervalMs: INTERVAL }),
    });
  });
  afterAll(() => {
    hub.stop();
  });

  it('since=N replays every ball after N and carries on live with no gap', async () => {
    const got = await balls(hub.port, 'matchId=demo&since=100', 520);
    contiguousFrom(101, got);
  });

  it('no since starts with recent balls and keeps delivering', async () => {
    const got = await balls(hub.port, 'matchId=demo', 16);
    contiguousFrom(got[0]!.seq, got);
  });

  it('closes an unknown match with 4000', async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${hub.port}/ws?matchId=nope`);
    const code = await new Promise<number>((resolve) => {
      socket.onclose = (event) => {
        resolve(event.code);
      };
    });
    expect(code).toBe(WS_CLOSE.badRequest);
  });
});

describe.skipIf(!server)('two hub processes', () => {
  const processes: ChildProcess[] = [];

  async function startProcess(extra: NodeJS.ProcessEnv = {}): Promise<number> {
    const child = spawn(process.execPath, [fileURLToPath(new URL('../dist/main.js', import.meta.url))], {
      env: {
        ...process.env,
        PORT: '0',
        MATCH_EPOCH_MS: String(EPOCH),
        MATCH_INTERVAL_MS: String(INTERVAL),
        ...extra,
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    processes.push(child);
    const [line] = (await once(child.stdout, 'data')) as [Buffer];
    return Number(/listening on (\d+)/.exec(line.toString())?.[1]);
  }

  afterAll(() => {
    for (const child of processes) child.kill();
  });

  const withoutStamp = (got: Ball[]) => got.map(({ hubTs: _, ...ball }) => ball);

  it('send identical balls for the same seq range', async () => {
    const ports = [await startProcess(), await startProcess()];
    const [a, b] = await Promise.all(ports.map((port) => balls(port, 'matchId=demo&since=0', 500)));
    expect(withoutStamp(a!)).toEqual(withoutStamp(b!));
  });

  it('keep sending balls with Redis unreachable, and say so', async () => {
    const port = await startProcess({ REDIS_URL: 'redis://127.0.0.1:1' });
    contiguousFrom(101, await balls(port, 'matchId=demo&since=100', 520));
    const response = await fetch(`http://127.0.0.1:${port}/status`);
    expect(HubStatus.parse(await response.json()).events).toBe('down');
    expect(await (await fetch(`http://127.0.0.1:${port}/health`)).json()).toEqual({ status: 'ok' });
  });

  // CI's throwaway Redis only: it overwrites the stored overrides, which elsewhere may be in use.
  it.skipIf(!process.env['CI'] || !process.env['REDIS_URL'])(
    'stay identical through an admin override',
    async () => {
      const [demo] = defaultMatches({ epochMs: EPOCH, intervalMs: INTERVAL });
      const ports = [await startProcess(), await startProcess()];
      // Far enough ahead that both hubs have it before the ball is due.
      const fromSeq = Math.floor((Date.now() - EPOCH) / INTERVAL) + 30;
      const publisher = createEventPublisher(process.env['REDIS_URL']!);
      await publisher.publish('demo', demo!.epochId, [{ kind: 'inject', fromSeq, inject: 'six' }]);
      publisher.close();

      const read = (port: number) => balls(port, `matchId=demo&since=${fromSeq - 20}`, 60);
      const [a, b] = await Promise.all(ports.map(read));
      // That `since` is still ahead of play, so the two windows can open a ball apart: compare what both hold.
      const from = Math.max(a![0]!.seq, b![0]!.seq);
      const to = Math.min(a!.at(-1)!.seq, b!.at(-1)!.seq);
      const shared = (got: Ball[]) => withoutStamp(got.filter((ball) => ball.seq >= from && ball.seq <= to));
      expect(shared(a!)).toEqual(shared(b!));
      expect(shared(a!).find((ball) => ball.seq === fromSeq)?.runs).toBe(6);
    },
    30_000,
  );
});
