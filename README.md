# KrikBuzz Live

**[Live app](https://krik-buzz-ten.vercel.app)** · **[Admin panel](https://krik-buzz-ten.vercel.app/admin)** ·
**[System status](https://krik-buzz-ten.vercel.app/status)** · **[Architecture](ARCHITECTURE.md)**

A mobile-first, real-time cricket match centre that stays in step through dropped networks and a lost server.

| Live                 |                                           |
| -------------------- | ----------------------------------------- |
| Web app              | https://krik-buzz-ten.vercel.app          |
| Admin panel          | https://krik-buzz-ten.vercel.app/admin    |
| Public API and `/ws` | https://krikbuzz.sanju26honey.workers.dev |

The app runs on free hosting, so the first request may take about a minute while it wakes.

## What you can do

- **Follow a match live:** scoreboard, ball-by-ball feed with commentary and a full scorecard. A new ball every
  2.5 s in the always-live `demo` match.
- **Predict the next over** and climb the leaderboard.
- **Chat and react** with 🔥 😱 👏, with spam and abuse filtering.
- **Ask the match** by typing or by voice.
- **Read the AI innings summary** with three highlights.
- **Install it** on your phone, get wicket alerts and open the scorecard offline.
- **Run the match** as an admin from the **Admin** link at the top of the home page (`/admin`): pause, change speed, reset, or force a wicket, a six or the end of an
  innings.

## Why it holds up

- **No missed balls:** reconnect with `since` and everything after it is replayed, from either hub.
- **Two WebSocket hubs** compute identical balls from a shared seed and clock, so one can die without a gap.
- **Never waits on AI:** template commentary goes out with the ball; model text follows.
- **Falls back cleanly:** Groq, then Gemini, then templates, each within its own budget.
- **Tested:** more than 230 automated tests, including kill-a-hub, run in CI.

The design, diagrams, data model and trade-offs are in [ARCHITECTURE.md](ARCHITECTURE.md).

Built by Sanju (sanju26.in)

## Setup

Needs Node 26 (`.nvmrc`), pnpm 12, and Docker for Postgres and Redis.

```sh
git clone https://github.com/sanju26honey/KrikBuzz.git && cd KrikBuzz
pnpm install
cp infra/.env.example infra/.env            # set POSTGRES_PASSWORD and REDIS_PASSWORD
cp apps/api/.env.example apps/api/.env      # see below
cp apps/hub/.env.example apps/hub/.env      # uncomment REDIS_URL so admin changes reach the hubs
pnpm infra:up                               # Postgres on 5432, Redis on 6379
pnpm build
pnpm dev
```

In `apps/api/.env`:

- `DATABASE_URL` and `REDIS_URL`: use the passwords from `infra/.env`
  ([infra/README.md](infra/README.md) covers the containers).
- `JWT_SECRET`: at least 32 random characters, for example from
  `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

`pnpm dev` starts the API (8080), two hubs (8081, 8082), a local stand-in for the router (8787) and the web app
(http://localhost:3000). The API applies database migrations when it starts. Stop one hub process to see fans move
to the other with no ball missed.

### Environment files

Each is optional unless marked. Every variable is described in its example file.

| Example file                                         | Copy to               | Needed                                  |
| ---------------------------------------------------- | --------------------- | --------------------------------------- |
| [apps/api/.env.example](apps/api/.env.example)       | `apps/api/.env`       | Yes                                     |
| [infra/.env.example](infra/.env.example)             | `infra/.env`          | Yes, for `pnpm infra:up`                |
| [apps/hub/.env.example](apps/hub/.env.example)       | `apps/hub/.env`       | For admin `/simulate` to reach the hubs |
| [apps/web/.env.example](apps/web/.env.example)       | `apps/web/.env.local` | No                                      |
| [packages/db/.env.example](packages/db/.env.example) | `packages/db/.env`    | Only for `pnpm db:migrate`              |

- **LLM keys** (`GROQ_API_KEY`, `GEMINI_API_KEY`): without them a fake provider answers in development.
- **Alerts:** need VAPID keys (`pnpm --filter @krikbuzz/api exec web-push generate-vapid-keys`); without them the
  switch is hidden.

## Test logins

No fan account is seeded. Sign up in the web app, or create this local one once the API is running:

```sh
curl -X POST http://localhost:8080/api/auth/signup -H "content-type: application/json" \
  -d '{"email":"fan@krikbuzz.test","password":"fan-local-pass","name":"Test Fan"}'
```

| Role  | Email                | Password               | Where it comes from                                                                   |
| ----- | -------------------- | ---------------------- | ------------------------------------------------------------------------------------- |
| Fan   | `fan@krikbuzz.test`  | `fan-local-pass`       | The signup call above                                                                 |
| Admin | `admin@krikbuzz.com` | `ABCDEFGHIJ1234567890` | Uncomment `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `apps/api/.env`, then restart the API |

Chat and the leaderboards start with some data: the API adds eight invented fans (Aarav, Meera and others), who
post a short opening conversation in each match and keep predicting overs while someone is watching. Their
accounts cannot be signed in to.

These are for local use. The live site has its own database: sign up there for a fan account. Its admin password
is set on the host and is not in this repository.

## Required contract

| Endpoint                                                                         | Auth   |
| -------------------------------------------------------------------------------- | ------ |
| `GET /api/health` → `{ "status": "ok" }`                                         | none   |
| `POST /api/auth/signup {email,password,name}` → `{ token, user }`                | none   |
| `POST /api/auth/login {email,password}` → `{ token, user }`                      | none   |
| `GET /api/matches`                                                               | none   |
| `GET /api/matches/:id/balls?since=<seq>` → `{ balls }`                           | none   |
| `WS /ws?matchId=<id>&since=<seq>`, balls as `"type":"ball"` with `seq`           | none   |
| `POST /api/matches/:id/predictions {innings,over,bucket}` (`0-5`, `6-10`, `11+`) | Bearer |
| `GET /api/matches/:id/leaderboard`                                               | none   |
| `POST /api/matches/:id/chat {text}`                                              | Bearer |
| `POST /api/matches/:id/ask {question}` → `{ answer }`                            | Bearer |
| `POST /api/matches/:id/simulate`                                                 | admin  |

The demo match has id `demo`. One response holds at most 5,000 balls; it then adds `truncated: true` and
`nextSince`.

## Requirements

| Requirement                                     | Status | How                                                                                |
| ----------------------------------------------- | ------ | ---------------------------------------------------------------------------------- |
| Required REST and WebSocket contract            | Done   | Table above                                                                        |
| Live scoreboard, ball feed, scorecard           | Done   |                                                                                    |
| Catch-up after losing network                   | Done   | `since` on both REST and `/ws`                                                     |
| Always-live `demo` match                        | Done   | A ball every 2.5 s, plus two more matches                                          |
| Signup and login                                | Done   | bcrypt and JWT                                                                     |
| Predictions and leaderboard                     | Done   |                                                                                    |
| Fan chat with slow mode, reports and moderation | Done   | Word filter and LLM                                                                |
| Ask the match                                   | Done   | Grounded in match data                                                             |
| AI commentary                                   | Done   | Model lines for watched matches within budget, templates otherwise                 |
| Persistent storage                              | Done   | Postgres: users, balls, predictions, chat, summaries                               |
| G1: WebSocket hub on two instances with Redis   | Done   | Redis pub/sub carries events; balls are computed identically in each hub, not sent |
| G2: AI innings summary with 3 highlights        | Done   |                                                                                    |
| Bonus: wicket push notifications                | Done   | Also sixes, milestones and innings ends                                            |
| Bonus: offline scorecard (PWA)                  | Done   |                                                                                    |
| Bonus: voice Ask                                | Done   |                                                                                    |
| Extra: admin panel, emoji reactions, status     | Done   | `/admin`, `/status`, `/metrics`                                                    |

## Tests

```sh
pnpm test        # after `pnpm build`; unit and contract tests; some need DATABASE_URL and REDIS_URL, else they are skipped
pnpm lint        # ESLint + Prettier check; `pnpm format` fixes
pnpm test:e2e    # Playwright on a phone-sized screen, after `pnpm build`; no database needed
pnpm test:live   # one real call each to Groq, Gemini and Whisper, using the keys in apps/api/.env
node scripts/smoke.mjs <public address>                     # checks a deployment
k6 run -e LOADTEST_KEY=<key> infra/k6/ws-load.js            # needs k6; set the same key on both hubs
```

The browser tests use Microsoft Edge. Without it, run `pnpm exec playwright install chromium` and set `CI=1`.

## Layout

| Path                 | What                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------- |
| `apps/web`           | Next.js app (PWA)                                                                     |
| `apps/api`           | REST API: auth, matches, balls, predictions, chat, Ask, summaries, admin simulate     |
| `apps/hub`           | uWebSockets.js `/ws` hub: ring buffer, catch-up with `since`, lobby                   |
| `apps/router`        | Cloudflare Worker: one address, path routing, hub fallback; a Node stand-in for local |
| `packages/contracts` | zod schemas for every REST body and WebSocket message                                 |
| `packages/engine`    | Deterministic, clock-driven match simulation                                          |
| `packages/core`      | Redis events, LLM provider chain and budget governor                                  |
| `packages/db`        | Drizzle schema, SQL migrations, migrator                                              |
| `infra/`             | Docker Compose for Redis + Postgres, deploy guide, k6 load test                       |

Deploying: [infra/DEPLOY.md](infra/DEPLOY.md).

## AI usage log

### AI used to build it

Sanju gave the problem statement and requirements, made the stack and hosting choices, and approved each
milestone. Claude Code wrote the design document, code and tests. The models are those named in commit trailers.

| Date (2026) | Work                                                                      | Model             |
| ----------- | ------------------------------------------------------------------------- | ----------------- |
| 22–25 Dec   | Design discussion and architecture document                               | Claude Opus 5.5   |
| 25 Dec      | Milestone 1: monorepo, contracts, database, local infra                   | Claude Opus 5.5   |
| 25 Dec      | Milestone 2: match engine and hub                                         | not recorded      |
| 25 Dec      | Milestones 3–5: REST API, web app, predictions                            | Claude Sonnet 5.6 |
| 26 Dec      | Milestones 6–10: chat, LLM features, PWA, second hub, deployment          | Claude Sonnet 5.6 |
| 26 Dec      | Fixes after deployment (routing, commentary, mobile chat and predictions) | Claude Sonnet 5.6 |
| 26 Dec      | Chat time and over markers, documentation                                 | Claude Sonnet 5.6 |
| 27 Dec      | Requirement gaps, audit fixes, admin page, landing page, reactions, docs  | Claude Sonnet 5.6 |

### AI inside the product

| Use                                                    | Provider and model                                                       | If it fails                                     |
| ------------------------------------------------------ | ------------------------------------------------------------------------ | ----------------------------------------------- |
| Ask, summaries, commentary, chat screening and reports | Groq `openai/gpt-oss-120b`, then `gpt-oss-20b`, then Gemini Flash models | Template; for a report, the word filter decides |
| Voice Ask where the browser has no speech recognition  | Groq `whisper-large-v3-turbo`                                            | "Voice unavailable"                             |

Each model has per-minute and per-day budgets. `/api/status` counts what each one answered, failed or skipped.
