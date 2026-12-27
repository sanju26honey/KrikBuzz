import { describe, expect, it } from 'vitest';
import {
  AskRequest,
  Ball,
  BallsQuery,
  bucketForRuns,
  pointsFor,
  ChatRequest,
  HealthResponse,
  PredictionRequest,
  parseClientMessage,
  ServerMessage,
  SignupRequest,
  SimulateRequest,
  WsQuery,
} from '../src/index.js';

const ball = {
  type: 'ball',
  matchId: 'demo',
  seq: 42,
  editionId: 'demo:1:1',
  innings: 1,
  over: 7,
  ball: 3,
  runs: 4,
  extras: 0,
  batter: 'R. Kale',
  bowler: 'S. Menon',
  score: { runs: 61, wickets: 2, legalBalls: 39 },
  commentary: 'Menon to Kale, FOUR, driven through cover.',
  hubTs: 1_766_000_000_000,
};

describe('required contract shapes', () => {
  it('health is exactly {status:"ok"}', () => {
    expect(HealthResponse.parse({ status: 'ok' })).toEqual({ status: 'ok' });
    expect(HealthResponse.safeParse({ status: 'up' }).success).toBe(false);
  });

  it('a ball message has type "ball" and an integer seq', () => {
    expect(Ball.parse(ball)).toEqual(ball);
    expect(Ball.safeParse({ ...ball, seq: 4.5 }).success).toBe(false);
    expect(Ball.safeParse({ ...ball, seq: -1 }).success).toBe(false);
    expect(Ball.safeParse({ ...ball, type: 'delivery' }).success).toBe(false);
  });

  it('ServerMessage routes on type', () => {
    expect(ServerMessage.parse(ball).type).toBe('ball');
    expect(ServerMessage.parse({ type: 'ping', ts: 1 }).type).toBe('ping');
    expect(ServerMessage.safeParse({ type: 'nope' }).success).toBe(false);
  });

  it('prediction buckets are 0-5, 6-10, 11+ and overs are 1-based', () => {
    for (const bucket of ['0-5', '6-10', '11+']) {
      expect(PredictionRequest.safeParse({ innings: 1, over: 1, bucket }).success).toBe(true);
    }
    expect(PredictionRequest.safeParse({ innings: 1, over: 1, bucket: '7-12' }).success).toBe(false);
    expect(PredictionRequest.safeParse({ innings: 1, over: 0, bucket: '0-5' }).success).toBe(false);
    expect(PredictionRequest.safeParse({ innings: 3, over: 1, bucket: '0-5' }).success).toBe(false);
  });

  it('bucketForRuns matches the bucket edges', () => {
    expect([0, 5, 6, 10, 11, 36].map(bucketForRuns)).toEqual(['0-5', '0-5', '6-10', '6-10', '11+', '11+']);
  });
});

describe('prediction points', () => {
  it('gives 10 for the right bucket, 3 for the next one and 0 otherwise', () => {
    expect([pointsFor('6-10', '6-10'), pointsFor('0-5', '6-10'), pointsFor('11+', '6-10')]).toEqual([
      10, 3, 3,
    ]);
    expect(pointsFor('0-5', '11+')).toBe(0);
  });
});

describe('request validation', () => {
  it('signup normalises email and enforces password length', () => {
    const parsed = SignupRequest.parse({ email: ' Fan@Example.COM ', password: 'secret123', name: 'Fan' });
    expect(parsed.email).toBe('fan@example.com');
    expect(SignupRequest.safeParse({ email: 'a@b.co', password: 'short', name: 'x' }).success).toBe(false);
    expect(SignupRequest.safeParse({ email: 'not-an-email', password: 'secret123', name: 'x' }).success).toBe(
      false,
    );
  });

  it('chat ≤ 280 and ask ≤ 300 chars', () => {
    expect(ChatRequest.safeParse({ text: 'a'.repeat(280) }).success).toBe(true);
    expect(ChatRequest.safeParse({ text: 'a'.repeat(281) }).success).toBe(false);
    expect(ChatRequest.safeParse({ text: '   ' }).success).toBe(false);
    expect(AskRequest.safeParse({ question: 'a'.repeat(301) }).success).toBe(false);
  });

  it('balls query coerces since from the query string and defaults to 0', () => {
    expect(BallsQuery.parse({ since: '120' })).toEqual({ since: 120 });
    expect(BallsQuery.parse({})).toEqual({ since: 0 });
    expect(BallsQuery.safeParse({ since: 'abc' }).success).toBe(false);
  });

  it('ws query accepts a match id or lobby, since optional', () => {
    expect(WsQuery.parse({ matchId: 'demo', since: '7' })).toEqual({ matchId: 'demo', since: 7 });
    expect(WsQuery.parse({ matchId: 'lobby' })).toEqual({ matchId: 'lobby' });
    expect(WsQuery.safeParse({ matchId: 'Bad Id!' }).success).toBe(false);
  });

  it('simulate actions are a closed set', () => {
    expect(SimulateRequest.safeParse({ action: 'inject', kind: 'six' }).success).toBe(true);
    expect(SimulateRequest.safeParse({ action: 'speed', intervalMs: 1000 }).success).toBe(true);
    expect(SimulateRequest.safeParse({ action: 'speed' }).success).toBe(false);
    expect(SimulateRequest.safeParse({ action: 'drop_table' }).success).toBe(false);
  });
});

describe('parseClientMessage', () => {
  it('accepts pong, ack and react only', () => {
    expect(parseClientMessage('{"type":"pong","ts":1}')).toEqual({ type: 'pong', ts: 1 });
    expect(parseClientMessage('{"type":"react","seq":3,"emoji":"🔥"}')?.type).toBe('react');
    expect(parseClientMessage('{"type":"chat","text":"hi"}')).toBeNull();
    expect(parseClientMessage('not json')).toBeNull();
  });

  it('rejects frames over 1 KB, counting UTF-8 bytes', () => {
    const pad = '🔥'.repeat(300); // 300 chars × 2 units, 4 bytes each = 1,200 bytes
    expect(parseClientMessage(`{"type":"pong","ts":1,"x":"${pad}"}`)).toBeNull();
  });
});
