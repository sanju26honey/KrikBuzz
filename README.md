# KrikBuzz Live

A mobile-first, real-time cricket match centre. Design: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

Built by Sanju (sanju26.in)

## Layout

| Path                 | What                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------- |
| `packages/contracts` | zod schemas for every REST body and WebSocket message, shared by API, hubs and web    |
| `packages/engine`    | Deterministic, clock-driven match simulation                                          |
| `apps/hub`           | uWebSockets.js `/ws` hub: ring buffer, catch-up with `since`, lobby                   |
| `packages/db`        | Drizzle schema, committed SQL migrations, migrator with a Postgres advisory lock      |
| `apps/router`        | Cloudflare Worker: one address, path routing, hub fallback; a Node stand-in for local |
| `infra/`             | Docker Compose for local Redis + Postgres (see `infra/README.md`); k6 load test       |

`apps/api` is the REST API (auth, matches, balls, predictions, chat, Ask, innings summaries, admin simulate);
`packages/core` carries its events to the hubs over Redis and holds the LLM provider chain and governor.
`apps/web` is the Next.js app (live scoreboard, ball feed, scorecard, on-device copy).

With `apps/api/.env` set up and after `pnpm build`, `pnpm dev` runs everything: the API (8080), two hubs
(8081, 8082), the router stand-in (8787) and the web app (3000). Stop one hub process to see fans move to the
other with no ball missed. `/status` in the web app shows both hubs and the API; each service also serves
Prometheus `/metrics`.

The load test needs [k6](https://k6.io) and two running hubs: `k6 run infra/k6/ws-load.js` (options at the top
of the script; set `LOADTEST_KEY` on the hubs and pass it, or 50 sockets per address is the limit).

To run the web app, start the API and a hub, then `pnpm build` and `pnpm --filter @krikbuzz/web dev`, and open
`http://localhost:3000`. It proxies `/api` to port 8080 and connects to the hub on port 8081 (see
`apps/web/.env.example`).

To run the API, copy `apps/api/.env.example` to `apps/api/.env`, start Postgres and Redis (`infra/README.md`),
then `pnpm build` and `pnpm --filter @krikbuzz/api start`. Its integration test runs when `DATABASE_URL` and
`REDIS_URL` are set.

The service worker (offline, install, alerts) is off in `next dev`; to try it, `pnpm build` and then
`pnpm --filter @krikbuzz/web start`. Alerts need VAPID keys in `apps/api/.env`
(`pnpm --filter @krikbuzz/api exec web-push generate-vapid-keys`); without them the switch is hidden.

`pnpm test:e2e` (after `pnpm build`) runs Playwright on a phone-sized screen. It starts the API, one hub and
the web app; without `DATABASE_URL` the API uses an in-memory store, so no database is needed. It uses Edge
locally and Playwright's Chromium in CI.

LLM keys (`GROQ_API_KEY`, `GEMINI_API_KEY`) are optional: without them a fake provider answers. With real keys in
`apps/api/.env`, `pnpm test:live` makes one real call to each provider (Groq, Gemini and Whisper).

## Getting started

Needs Node 26 (`.nvmrc`) and pnpm 12.

```sh
pnpm install
pnpm build
pnpm test
pnpm lint      # ESLint + Prettier check; `pnpm format` fixes
```

Run a hub after building: `pnpm --filter @krikbuzz/hub start`, then connect to `ws://localhost:8081/ws?matchId=demo`.

If Windows Smart App Control blocks the uWebSockets.js binary, the hub cannot start on that PC and its socket
contract tests are skipped locally. CI (Linux) always runs them.

Local databases: see [infra/README.md](infra/README.md). Deploying: [infra/DEPLOY.md](infra/DEPLOY.md).
