/** The stand-in passes API requests through whole: push routes and a recording of up to 1 MB included. */
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type LocalRouter, startLocalRouter } from '../src/local.js';

const EDGE_KEY = 'edge-key-of-sixteen-chars';

const api = createServer((incoming, response) => {
  const chunks: Buffer[] = [];
  incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
  incoming.on('end', () => {
    response.writeHead(201, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        method: incoming.method,
        url: incoming.url,
        type: incoming.headers['content-type'] ?? null,
        key: incoming.headers['x-edge-key'],
        ip: incoming.headers['x-client-ip'],
        bytes: Buffer.concat(chunks).length,
      }),
    );
  });
});

describe('local router', () => {
  let router: LocalRouter;
  let base: string;

  beforeAll(async () => {
    await new Promise<void>((resolve) => api.listen(0, resolve));
    const url = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
    // Nothing listens on port 1: both hubs are down.
    const dead = 'http://127.0.0.1:1';
    router = await startLocalRouter(0, { API_URL: url, HUB_A_URL: dead, HUB_B_URL: dead, EDGE_KEY });
    base = `127.0.0.1:${router.port}`;
  });
  afterAll(async () => {
    await router.close();
    api.close();
  });

  it('forwards a recording of 1 MB with its type', async () => {
    const response = await fetch(`http://${base}/api/matches/demo/ask/voice`, {
      method: 'POST',
      headers: { 'content-type': 'audio/webm' },
      body: new Uint8Array(1024 * 1024),
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      method: 'POST',
      url: '/api/matches/demo/ask/voice',
      type: 'audio/webm',
      key: EDGE_KEY,
      bytes: 1024 * 1024,
    });
  });

  it('forwards reads with their query and names the client', async () => {
    const response = await fetch(`http://${base}/api/push/key?x=1`);
    const body = (await response.json()) as { url: string; ip: string; bytes: number };
    expect(body).toMatchObject({ url: '/api/push/key?x=1', bytes: 0 });
    expect(body.ip).toContain('1');
  });

  it('refuses a socket with 503 when neither hub is there', async () => {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const asked = request(`http://${base}/ws?matchId=demo`, {
        headers: { connection: 'upgrade', upgrade: 'websocket' },
      });
      asked.on('response', (response) => {
        resolve(response.statusCode);
      });
      asked.on('error', reject);
      asked.end();
    });
    expect(status).toBe(503);
  });
});
