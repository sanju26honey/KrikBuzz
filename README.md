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
| `infra/`             | Docker Compose for local Redis + Postgres (runs on the devbox, see `infra/README.md`) |

`apps/api` is the REST API (auth, matches, balls, predictions, chat, Ask, innings summaries, admin simulate);
`packages/core` carries its events to the hubs over Redis and holds the LLM provider chain and governor. `apps/web` is the Next.js app (live scoreboard, ball feed, scorecard, on-device copy);
`apps/router` arrives in a later milestone.

To run the web app, start the API and a hub, then `pnpm build` and `pnpm --filter @krikbuzz/web dev`, and open
`http://localhost:3000`. It proxies `/api` to port 8080 and connects to the hub on port 8081 (see
`apps/web/.env.example`).

To run the API, copy `apps/api/.env.example` to `apps/api/.env`, start Postgres and Redis (`infra/README.md`),
then `pnpm build` and `pnpm --filter @krikbuzz/api start`. Its integration test runs when `DATABASE_URL` and
`REDIS_URL` are set.

LLM keys (`GROQ_API_KEY`, `GEMINI_API_KEY`) are optional: without them a fake provider answers. With real keys in
`apps/api/.env`, `pnpm test:live` makes one real call to each provider.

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

Local databases: see [infra/README.md](infra/README.md).
