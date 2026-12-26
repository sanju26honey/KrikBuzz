import { type HubStatus, StatusResponse } from '@krikbuzz/contracts';
import { fakeProvider, LlmChain } from '@krikbuzz/core';
import { defaultMatches } from '@krikbuzz/engine';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { Auth } from '../src/auth.js';
import { ChatService } from '../src/chat-service.js';
import { MatchService } from '../src/match-service.js';
import { PredictionService } from '../src/prediction-service.js';
import { StatusService, UPSTASH_MONTHLY_LIMIT } from '../src/status-service.js';
import { llmServices } from './llm-services.js';
import { createMemoryStore } from './memory-store.js';

const EDGE = 'edge-key-of-sixteen-chars';
const latency = { count: 0, p50: 0, p99: 0 };
const HUB: HubStatus = {
  hubId: 'a',
  uptimeSeconds: 1,
  connections: 2,
  matches: [],
  ballsPublished: 3,
  slowConsumersClosed: 0,
  refusedByIpCap: 0,
  events: 'connected',
  latency: { tick: latency, network: latency, paint: latency },
};

async function setup() {
  const store = createMemoryStore();
  const now = () => 250_000;
  const matches = new MatchService({ matches: defaultMatches({ epochMs: 0 }), store, now });
  await matches.load();
  const fetcher = vi.fn<typeof fetch>((input) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url.startsWith('http://hub-a')) return Promise.resolve(Response.json(HUB));
    if (url.startsWith('https://api.upstash.com')) {
      return Promise.resolve(Response.json({ total_monthly_requests: 42 }));
    }
    return Promise.reject(new Error('down'));
  });
  const chain = new LlmChain([{ provider: fakeProvider(), limits: { rpm: 1, rpd: 1 } }]);
  const status = new StatusService({
    matches,
    chain,
    hubs: [
      { name: 'a', url: 'http://hub-a' },
      { name: 'b', url: 'http://hub-b' },
    ],
    edgeKey: EDGE,
    upstash: { email: 'ops@krikbuzz.test', apiKey: 'k', databaseId: 'db' },
    fetcher,
    now,
  });
  const app = await buildApp({
    auth: new Auth({ store, jwtSecret: 'x'.repeat(32) }),
    matches,
    predictions: new PredictionService({ matches, store, now }),
    chat: new ChatService({ matches, store, now }),
    ...llmServices(matches, store, now),
    status,
    edgeKey: EDGE,
    now,
  });
  const get = (url: string) => app.inject({ method: 'GET', url, headers: { 'x-edge-key': EDGE } });
  return { app, chain, fetcher, get };
}

describe('/api/status and /metrics', () => {
  it('reports the API and each hub, saying which did not answer', async () => {
    const t = await setup();
    const request = { system: 's', prompt: 'p', maxTokens: 10, draft: 'd' };
    await t.chain.run(request, { parse: (text) => text });
    await t.chain.run(request, { parse: (text) => text });

    const body = StatusResponse.parse((await t.get('/api/status')).json());
    expect(body.hubs).toEqual([
      { name: 'a', status: HUB },
      { name: 'b', status: null },
    ]);
    expect(body.api.matches.map((m) => m.id)).toEqual(['demo', 'jai-che', 'kol-del']);
    expect(body.api.llm).toEqual([{ provider: 'fake:echo', answered: 1, failed: 0, overBudget: 1 }]);
    expect(body.api.push).toBeNull();
    expect(body.api.upstash).toEqual({ commands: 42, limit: UPSTASH_MONTHLY_LIMIT });
    expect(t.fetcher.mock.calls[0]![1]!.headers).toEqual({ 'x-edge-key': EDGE });
  });

  it('asks each hub once however often it is read', async () => {
    const t = await setup();
    await t.get('/api/status');
    await t.get('/api/status');
    expect(t.fetcher).toHaveBeenCalledTimes(3);
  });

  it('serves Prometheus text, only through the router', async () => {
    const t = await setup();
    expect((await t.app.inject({ method: 'GET', url: '/metrics' })).statusCode).toBe(403);
    await t.get('/api/health');
    const response = await t.get('/metrics');
    expect(response.headers['content-type']).toContain('text/plain');
    expect(response.body).toContain('krikbuzz_api_requests_total{route="/api/health",status="200"} 1\n');
    expect(response.body).toContain('krikbuzz_upstash_commands_month 42\n');
  });
});
