/** The stand-in passes API requests through whole: push routes and a recording of up to 1 MB included. */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type LocalRouter, startLocalRouter } from '../src/local.js';

const EDGE_KEY = 'edge-key-of-sixteen-chars';

const api = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    response.writeHead(201, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        method: request.method,
        url: request.url,
        type: request.headers['content-type'] ?? null,
        key: request.headers['x-edge-key'],
        ip: request.headers['x-client-ip'],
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

  it('closes a socket when neither hub is there', async () => {
    const socket = new WebSocket(`ws://${base}/ws?matchId=demo`);
    await new Promise<void>((resolve) => {
      socket.onclose = () => {
        resolve();
      };
    });
    expect(socket.readyState).toBe(WebSocket.CLOSED);
  });
});
