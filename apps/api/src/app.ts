import { timingSafeEqual } from 'node:crypto';
import cors from '@fastify/cors';
import {
  AskQuery,
  AskRequest,
  type AskStreamEvent,
  BallsQuery,
  ChatHistoryQuery,
  ChatRequest,
  type ErrorCode,
  type ErrorResponse,
  LeaderboardQuery,
  LoginRequest,
  MatchId,
  PredictionRequest,
  PushSubscribeRequest,
  PushUnsubscribeRequest,
  SignupRequest,
  SimulateRequest,
} from '@krikbuzz/contracts';
import { PROMETHEUS_TYPE } from '@krikbuzz/core';
import Fastify, { type FastifyError, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Auth } from './auth.js';
import type { ChatService } from './chat-service.js';
import { ApiError } from './errors.js';
import type { AskService } from './llm/ask-service.js';
import type { SummaryService } from './llm/summary-service.js';
import type { MatchService } from './match-service.js';
import type { PredictionService } from './prediction-service.js';
import type { PushService } from './push/service.js';
import { RateLimiter } from './rate-limit.js';
import type { StatusService } from './status-service.js';
import type { VoiceService } from './voice-service.js';

const HOUR_MS = 60 * 60 * 1000;
export const SIGNUPS_PER_HOUR = 100;
const PICKS_PER_MINUTE = 30;
/** Sign-in tries for one email from one address: enough for a fan who forgot, not for guessing. */
export const LOGINS_PER_QUARTER_HOUR = 30;
const REPORTS_PER_MINUTE = 5;
const PUSH_CHANGES_PER_MINUTE = 30;
/** 15 s of speech is well under this in every format a browser records (section 10). */
export const MAX_RECORDING_BYTES = 1024 * 1024;
const RECORDING_TYPES = /^audio\/(webm|mp4|ogg|wav|mpeg)\b/;

export interface AppOptions {
  auth: Auth;
  matches: MatchService;
  predictions: PredictionService;
  chat: ChatService;
  ask: AskService;
  summaries: SummaryService;
  voice: VoiceService;
  /** Unset without VAPID keys: the push routes then answer 404. */
  push?: PushService | undefined;
  /** Without it there is no `/api/status` or `/metrics`. */
  status?: StatusService | undefined;
  webOrigin?: string | undefined;
  edgeKey?: string | undefined;
  logger?: boolean;
  now?: () => number;
}

const Params = z.object({ id: MatchId });
const MessageParams = Params.extend({ messageId: z.string().regex(/^[1-9][0-9]{0,14}$/) });

function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new ApiError('bad_request', z.prettifyError(result.error));
  return result.data;
}

function sameSecret(a: string, b: string): boolean {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Server-sent events over a hijacked reply. Nothing is written until the first event, so a refusal before
 * that is still an ordinary JSON error.
 */
function eventStream(reply: FastifyReply) {
  let open = false;
  return (message: AskStreamEvent): void => {
    if (!open) {
      open = true;
      reply.hijack();
      reply.raw.writeHead(200, {
        // Fastify's own headers, CORS among them.
        ...(reply.getHeaders() as Record<string, string>),
        'content-type': 'text/event-stream; charset=utf-8',
        // `no-transform` stops a proxy from compressing, which would hold the tokens back.
        'cache-control': 'no-store, no-transform',
      });
    }
    if (!reply.raw.destroyed) {
      reply.raw.write(`event: ${message.event}\ndata: ${JSON.stringify(message.data)}\n\n`);
    }
  };
}

export async function buildApp(options: AppOptions) {
  const { auth, matches, predictions, chat, ask, summaries, voice, push, status, edgeKey } = options;
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 16 * 1024 });
  const signups = new RateLimiter(SIGNUPS_PER_HOUR, HOUR_MS, options.now);

  const logins = new RateLimiter(LOGINS_PER_QUARTER_HOUR, HOUR_MS / 4, options.now);

  const picks = new RateLimiter(PICKS_PER_MINUTE, 60_000, options.now);

  const reports = new RateLimiter(REPORTS_PER_MINUTE, 60_000, options.now);

  const pushChanges = new RateLimiter(PUSH_CHANGES_PER_MINUTE, 60_000, options.now);

  app.addContentTypeParser(RECORDING_TYPES, { parseAs: 'buffer' }, (_request, body, done) => {
    done(null, body);
  });

  // Without a max age the browser asks permission again before nearly every call, doubling the wait.
  if (options.webOrigin !== undefined) await app.register(cors, { origin: options.webOrigin, maxAge: 7200 });

  if (edgeKey !== undefined) {
    app.addHook('onRequest', (request, _reply, done) => {
      const sent = request.headers['x-edge-key'];
      // The pinger calls health directly.
      const allowed =
        request.routeOptions.url === '/api/health' || (typeof sent === 'string' && sameSecret(sent, edgeKey));
      done(allowed ? undefined : new ApiError('forbidden', 'use the public address'));
    });
  }

  /**
   * The router's header is only trustworthy once the edge key has been checked. It is not `CF-Connecting-IP`:
   * Cloudflare overwrites that one between the Worker and the service.
   */
  const clientIp = (request: FastifyRequest): string => {
    const forwarded = request.headers['x-client-ip'];
    return edgeKey !== undefined && typeof forwarded === 'string' ? forwarded : request.ip;
  };

  app.setErrorHandler<FastifyError | ApiError>((error, request, reply) => {
    const status = error.statusCode ?? 500;
    let code: ErrorCode = status >= 500 ? 'internal' : 'bad_request';
    if (error instanceof ApiError) code = error.code;
    else if (status >= 500) request.log.error(error);
    const message = code === 'internal' ? 'something went wrong' : error.message;
    return reply.status(status).send({ error: { code, message } } satisfies ErrorResponse);
  });
  app.setNotFoundHandler((_request, reply) =>
    reply
      .status(404)
      .send({ error: { code: 'not_found', message: 'no such route' } } satisfies ErrorResponse),
  );

  app.get('/api/health', () => ({ status: 'ok' }));

  if (status) {
    app.addHook('onResponse', (request, reply, done) => {
      status.observe(request.routeOptions.url ?? 'unmatched', reply.statusCode, reply.elapsedTime);
      done();
    });
    app.get('/api/status', (_request, reply) => {
      reply.header('cache-control', 'no-store');
      return status.status();
    });
    app.get('/metrics', async (_request, reply) => {
      const body = await status.metrics();
      return reply.header('content-type', PROMETHEUS_TYPE).send(body);
    });
  }

  app.post('/api/auth/signup', (request) => {
    const body = parse(SignupRequest, request.body);
    if (!signups.take(clientIp(request))) {
      throw new ApiError('rate_limited', 'too many signups from this address, try again later');
    }
    return auth.signup(body);
  });
  app.post('/api/auth/login', (request) => {
    const body = parse(LoginRequest, request.body);
    if (!logins.take(`${clientIp(request)} ${body.email}`)) {
      throw new ApiError('rate_limited', 'too many sign-in attempts, try again later');
    }
    return auth.login(body);
  });

  app.get('/api/matches', () => ({ matches: matches.list() }));
  app.get('/api/matches/:id/balls', (request) =>
    matches.balls(parse(Params, request.params).id, parse(BallsQuery, request.query)),
  );

  app.post('/api/matches/:id/predictions', async (request) => {
    const user = await auth.verify(request.headers.authorization);
    const { id } = parse(Params, request.params);
    const body = parse(PredictionRequest, request.body);
    if (!picks.take(user.sub)) throw new ApiError('rate_limited', 'too many picks, try again in a minute');
    return { prediction: await predictions.predict(id, user.sub, body) };
  });
  app.get('/api/matches/:id/predictions', async (request, reply) => {
    const user = await auth.verify(request.headers.authorization);
    reply.header('cache-control', 'private, no-store');
    return predictions.mine(parse(Params, request.params).id, user.sub);
  });
  app.get('/api/matches/:id/leaderboard', (request) => {
    const { id } = parse(Params, request.params);
    // Settling looks the match up, so an unknown one is a 404.
    matches.engine(id);
    return predictions.leaderboard(id, parse(LeaderboardQuery, request.query).scope);
  });

  app.get('/api/matches/:id/chat', (request) => {
    const { id } = parse(Params, request.params);
    return chat.history(id, parse(ChatHistoryQuery, request.query).before);
  });
  app.post('/api/matches/:id/chat', async (request) => {
    const user = await auth.verify(request.headers.authorization);
    const { id } = parse(Params, request.params);
    const { text } = parse(ChatRequest, request.body);
    return { message: await chat.post(id, user, text) };
  });
  app.post('/api/matches/:id/chat/:messageId/report', async (request) => {
    const user = await auth.verify(request.headers.authorization);
    const { id, messageId } = parse(MessageParams, request.params);
    if (!reports.take(user.sub)) {
      throw new ApiError('rate_limited', 'too many reports, try again in a minute');
    }
    await chat.report(id, messageId, user.sub);
    return { ok: true };
  });

  app.post('/api/matches/:id/ask', async (request, reply) => {
    const user = await auth.verify(request.headers.authorization);
    const { id } = parse(Params, request.params);
    const { stream } = parse(AskQuery, request.query);
    const { question } = parse(AskRequest, request.body);
    if (stream === '0') return { answer: await ask.ask(id, user.sub, question) };

    const send = eventStream(reply);
    try {
      const answer = await ask.ask(id, user.sub, question, {
        onToken: (text) => {
          send({ event: 'token', data: { text } });
        },
        onReset: () => {
          send({ event: 'reset', data: {} });
        },
      });
      send({ event: 'done', data: { answer } });
    } catch (error) {
      // Before the first event the reply is still ordinary, and the error handler answers.
      if (!reply.sent) throw error;
      request.log.error(error);
    }
    reply.raw.end();
    return reply;
  });
  app.post('/api/matches/:id/ask/voice', { bodyLimit: MAX_RECORDING_BYTES }, async (request) => {
    const user = await auth.verify(request.headers.authorization);
    const { id } = parse(Params, request.params);
    const type = request.headers['content-type'] ?? '';
    const { body } = request;
    if (!RECORDING_TYPES.test(type) || !Buffer.isBuffer(body) || body.length === 0) {
      throw new ApiError('bad_request', 'send the recording as the body, typed audio/*');
    }
    return voice.ask(id, user.sub, { data: body, type });
  });

  /** Watching is public (decision 15), so alerts are too; a signed-in fan's are linked to them. */
  const pushService = (request: FastifyRequest): PushService => {
    if (!push) throw new ApiError('not_found', 'alerts are not available');
    if (request.method === 'POST' && !pushChanges.take(clientIp(request))) {
      throw new ApiError('rate_limited', 'too many changes, try again in a minute');
    }
    return push;
  };
  app.get('/api/push/key', (request) => ({ publicKey: pushService(request).publicKey }));
  app.post('/api/push/subscribe', async (request) => {
    const service = pushService(request);
    const body = parse(PushSubscribeRequest, request.body);
    const { authorization } = request.headers;
    const user = authorization === undefined ? undefined : await auth.verify(authorization);
    return service.subscribe(body, user?.sub ?? null, clientIp(request));
  });
  app.post('/api/push/unsubscribe', async (request) => {
    const service = pushService(request);
    const { matchId, endpoint } = parse(PushUnsubscribeRequest, request.body);
    await service.unsubscribe(matchId, endpoint);
    return { ok: true };
  });

  app.get('/api/matches/:id/summaries', async (request) => {
    const { id } = parse(Params, request.params);
    return { summaries: await summaries.list(id) };
  });

  app.post('/api/matches/:id/simulate', async (request) => {
    const user = await auth.verify(request.headers.authorization);
    if (user.role !== 'admin') throw new ApiError('forbidden', 'admins only');
    const { id } = parse(Params, request.params);
    return matches.simulate(id, parse(SimulateRequest, request.body), user.sub);
  });

  return app;
}
