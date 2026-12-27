# KrikBuzz Live — System Architecture

This records the design and its decisions, and marks what the code does not do. "Not built" means designed but
absent; the full list is at the end of section 13.

## 1. Context
KrikBuzz Live is a mobile-first, real-time cricket match centre built as a system-design hackathon entry. Fans get
a live scoreboard, ball-by-ball feed, commentary, predictions, leaderboard, fan chat and "Ask the match". It must
pass the required API/WS contract, do G1 (WebSocket hub across 2 instances with Redis pub/sub) and G2 (AI innings
summary with 3 highlights), and the bonuses (wicket push, offline PWA scorecard, voice Ask).

**Hard constraints**
- **Free tiers only.** Any service without a usable $0 tier is out.
- **Lifetime:** it needs to run well for **one hackathon week**.
- **Latency:** nothing user-facing waits on the database or the LLM. Server-side target: ball → last socket write
  p99 < 20 ms per hub. Ball-to-screen adds the fan → Singapore hop (~40–60 ms from India).

## 2. Required contract (graders' tests)
- `GET /api/health` → `{ "status": "ok" }`
- `POST /api/auth/signup {email,password,name}`, `POST /api/auth/login {email,password}` → `{ token, user }`; Bearer auth
- `GET /api/matches`; `GET /api/matches/:id/balls?since=<seq>` → `{ balls: [...] }` (every ball after seq)
- WebSocket `/ws?matchId=<id>&since=<seq>`; each ball is JSON with `"type":"ball"` and increasing integer `seq`
- `POST /api/matches/:id/predictions {innings, over, bucket}`; bucket `0-5`, `6-10`, `11+`
- `GET /api/matches/:id/leaderboard`; `POST /api/matches/:id/chat {text}`; `POST /api/matches/:id/ask {question}` → `{ answer }`
- `POST /api/matches/:id/simulate` is admin only
- A simulator drives an always-live match `demo`, at least one ball every 3 s, looping forever

## 3. Decisions so far
| # | Topic | Decision |
|---|---|---|
| 1 | Language | Node.js + TypeScript everywhere; zod contracts shared with Next.js |
| 2 | Frontend | Next.js App Router, mobile-first PWA, on Vercel Hobby (free) |
| 3 | Real-time transport | Raw WebSocket on uWebSockets.js. socket.io rejected: its framing breaks the `/ws` contract |
| 4 | Backend host | **Render free, Singapore**, 3 services: API, hub A, hub B (≈ 504 h/week < 750 h free). Pinger all week (decision 48) |
| 5 | Edge routing | Superseded by decision 47 (Cloudflare Worker on workers.dev); Caddy dropped |
| 6 | Redis | **Upstash free** (500K commands/month), Singapore. Never touched per ball |
| 7 | Database | **Supabase free** Postgres, Singapore, via Drizzle ORM |
| 8 | Region | Render, Upstash, Supabase all in Singapore (~1–2 ms apart) |
| 9 | Simulation | **Deterministic and clock-driven** (section 5). Probability engine, fictional teams; ratings, phase and pressure skew outcomes |
| 10 | Format | T20: 120 legal balls per innings; at 2.5 s/delivery an innings ≈ 5 min and a full loop ≈ 11 min (decision 51) |
| 11 | Demo loop | `seq` never resets (exception: decision 70); each loop is a new `editionId`; predictions, leaderboard and summaries keyed by edition |
| 12 | Live matches | `demo` + 2 more simulated matches |
| 13 | Ball fan-out (G1) | Each hub computes every ball itself from shared `epoch + seed + timeline`. Upstash pub/sub carries only non-deterministic events (chat, retracts, admin overrides, results, AI text). Accepted risk: a literal G1 reading expects balls via Redis |
| 14 | Side-effect owner | The API is the only process that calls the LLM, settles predictions and writes to Supabase (hubs never touch it) |
| 15 | Access | Watching is public; predict, chat, report and Ask need a JWT |
| 16 | Auth | bcrypt cost 10 (decision 58); HS256 JWT, 7-day expiry, claims `{sub, name, role}`; admin account seeded from env (decision 60); verified with no DB hit |
| 17 | Commentary | Instant template line on every ball. LLM lines on watched balls (decisions 69 and 93); boundaries, milestones and over summaries use rich templates. Unwatched balls: template only |
| 18 | AI innings summary | Mandatory for every innings someone watched or later opens; generated lazily, cached forever |
| 19 | LLM providers | Chain: several Groq models → several free Gemini Flash models → template; governor tracks each provider/model (decision 46 supersedes the earlier "one Groq model" choice) |
| 20 | Ask streaming | Contract JSON endpoint unchanged; `?stream=1` returns SSE tokens for the UI |
| 21 | Prediction scoring | 10 points for the right bucket, 3 for the one next to it; picks lock at the over's first ball; settled at over end; any not-yet-started over of the current edition can be predicted (decision 71) |
| 22 | Chat moderation | On send: word filter, then one LLM screen (2 s; if no model answers, the word filter stands); a blocked message gets 422. Report → first report triggers one LLM review, verdict cached per message, 5 reports/min per fan, `chat_retract` to all if flagged |
| 23 | Big gaps | WS backlog capped at 5,000 balls; beyond that `backlog_truncated {fromSeq,toSeq}` and older balls via cacheable REST |
| 24 | No `since` | `snapshot` + last 12 balls, then live |
| 25 | Lifecycle order | Every ball carries `editionId`; `editionStart` / `inningsEnd` flags on the ball itself; `match_reset` was meant only to drive UI animation and is not sent |
| 26 | Latency metric | A (tick → hub publish) + B (hub → phone, RTT/2 on hub clock) + C (receive → paint, phone clock); 1-in-20 sampling; HDR histograms → `/status` + `/metrics` |
| 27 | First paint (new visitor) | Static app shell (CDN + service worker) with skeleton; score fills in when WS `snapshot` arrives |
| 28 | IndexedDB retention | Per match: current + previous edition, ≤3,000 balls; evict matches unopened 7 days; `navigator.storage.persist()` |
| 29 | Offline | Read-only scorecard, feed, commentary, last leaderboard from IndexedDB + banner; actions disabled |
| 30 | Push | Web Push (VAPID) sent only by the API (`web-push`); tap-to-enable toggle per match → `POST /api/push/subscribe`; dead subscriptions pruned on 404/410; service worker skips showing if that match is already on screen; iOS needs Home Screen install (16.4+). See decisions 66–68 |
| 31 | Voice Ask | Web Speech API on device; fallback: record clip → Groq Whisper |
| 32 | `/simulate` | Admin control panel: start / pause / resume / speed / reset / inject (force wicket, six, innings end); `demo` limits in decision 52. API only: the web app has no control panel |
| 33 | Ops | In-app `/status` page + Prometheus `/metrics` |
| 34 | Build order | Contract-first vertical slice (section 13) |
| 38 | Load test | k6 WebSocket load test with a **smaller target (~1,000 sockets across hub A + hub B) run directly against Render**; reports ball-delivery p50/p99 and failed connections. (Replaces the round-1 "10k sockets" target.) |
| 39 | Domain | ~~Subdomain of sanju26.in~~ — superseded by decision 49 (no custom domain) |
| 40 | Match screen | Sticky mini scoreboard (score, overs, run rate, batters, bowler, last 6 balls) + five tabs: Live, Scorecard, Predict, Chat, Ask. Phones: swipeable, tab bar at the bottom. Wide screens: two columns with Predict, Chat and Ask beside the feed, no tab bar |
| 41 | Home live scores | One `lobby` socket (`/ws?matchId=lobby`) with a compact score line per match after each ball; switch to the match socket when a match opens |
| 42 | UI stack | Tailwind + shadcn/ui, **light theme by default** with a dark toggle; light CSS animations (no Motion library) |
| 43 | Emoji reactions | **Not built.** 🔥 😱 👏 per ball; each hub sums taps in memory and broadcasts totals to its fans every 1 s; hubs exchange counts over Upstash at most every 5 s and only while reactions are flowing (≤ ~35K commands/day worst case) |
| 44 | Ask chips | 3–4 suggestion chips that change with match state; most answered by the no-LLM fast path |
| 45 | Chat feel | Text + emoji, no images; last 50 messages, older on scroll; auto slow mode up to 1 msg/10 s per fan during spikes; one-tap quick chips ("SIXXX 🔥", "OUT!") |
| 46 | LLM load spreading | Summaries and Ask go through several Groq models, then several free Gemini Flash models, then template; commentary as in decision 69. Governor tracks each provider/model separately |
| 47 | Router | **Cloudflare Worker** replaces Caddy: routes `/api/*` → API and `/ws` → hub A or B (random pick, fallback to the other on failure). Free: 100K requests/day; a WebSocket counts once at open. Render services drop to 3 (API, hub A, hub B ≈ 504 h/week) |
| 48 | Keep awake | Pinger all week (Sanju's call). Risk accepted: Render's acceptable-use policy bans "circumventing usage restrictions" |
| 49 | Custom domain | **Dropped.** sanju26.in DNS stays where it is; no Cloudflare CDN/edge cache. Supersedes decisions 36 and 39. App on `*.vercel.app`; Worker on `*.workers.dev` (confirmed; no edge caching on workers.dev) |
| 50 | Extras | Wides and no-balls at ~1 in 25 deliveries; `seq` counts every delivery, over display counts legal balls; free hit after a no-ball; prediction buckets include extras |
| 51 | Ball interval | **2.5 s** (0.5 s margin under the 3 s rule); T20 loop ≈ 11 min. Updates decision 10's timings |
| 52 | Demo controls | `demo` cannot be paused or slowed below 1 ball/3 s (only speed up, inject, reset); other matches allow all controls |
| 53 | Teams | 6 fictional city-themed franchises (e.g. "Pune Pythons", "Kochi Krakens"), 11 generated players each; admin renaming is not built |
| 54 | Short over | Over cut short by all out / chase won → predictions **void**, no points, shown "Over not completed" |
| 55 | Change pick | Unlimited changes until lock; last pick counts (upsert on unique `(user, edition, innings, over)`) |
| 56 | Leaderboards | **This match** (current edition, default) + **This week** (`?scope=week`, all editions of that match during the hackathon week) |
| 57 | Crowd split | Revealed once at lock, bundled into the lock message (no extra Upstash commands) |
| 58 | Password hashing | **bcrypt cost 10** (light on Render's 0.1 CPU / 512 MB) |
| 59 | Bot signups | No CAPTCHA (would break scripted signup); 100 signups per IP per hour (raised so scripted tests are not blocked); disposable email domains blocked; per-account limits on chat, predict, Ask |
| 60 | Admin | Admin account seeded at deploy from `ADMIN_EMAIL` + `ADMIN_PASSWORD`; signups using an admin email refused |
| 61 | Limits (looser) | Ask 10/min and 100/day per user (fast-path answers don't count); max 200 WebSockets per IP; `LOADTEST_KEY` bypasses the per-IP cap |
| 62 | TDD | Tests first for engine, predictions and the contract; UI components tested after |
| 63 | Live LLM in tests | Local fake provider always (can simulate 429/timeouts); opt-in `pnpm test:live` makes 3 real calls (Groq, Gemini, Whisper), never automatic |
| 64 | CI | GitHub Actions: unit, determinism, contract, chaos on every push (Redis + Postgres service containers); Playwright on PRs; the hub image is built and started, the Worker bundled (dry run) and the load test script run small against two hubs |
| 65 | Prod smoke | Run by hand before judging (no scheduled job) against the live `workers.dev` URL |
| 66 | Follow for push | API follows (ticks) any match with ≥1 active push subscription, even with no viewers (clock calculation only, no LLM) |
| 67 | Push anti-spam | Same notification `tag` (new replaces old); max one buzz per fan per 3 min, events in between folded into the next ("3 wickets and 2 sixes in 3 min! PUN 120/6"); subscription expires after 1 h with "Tap to keep alerts on" |
| 68 | Push events | **Everything:** wickets, sixes, 50s/100s, innings end (links to AI summary, generated on open). All folded by the 3-min cap |
| 69 | LLM commentary scope | Every ball of a watched match: a wicket gets its own call; the other balls are written six to a call (JSON, one line each). A line holding a figure that is not in its ball's facts is dropped. Model lines are not saved |
| 70 | REST cap | `GET /balls?since=` returns at most 5,000 balls plus `truncated: true, nextSince` when cut; `since=0`, or none, returns the newest 5,000. Re-seeding is a one-off fresh start that does reset `seq` (exception to decision 11): `snapshot` carries an `epochId`, and clients wipe their IndexedDB copy of that match when it changes |
| 71 | Prediction window | Accept any over in the current edition that hasn't started; started/finished overs → 409. `over` is 1-based as displayed (1–20). Lock and settlement unchanged |
| 72 | Guest reactions | **Not built** (decision 43). Guests may react; 1 reaction/s per socket |
| 73 | Local infra | No Docker on the dev PC. Redis + Postgres run as containers on Sanju's **other Windows machine on the same LAN**, driven from the dev PC with the Docker CLI over an SSH context (`docker context create devbox --docker host=ssh://<user>@<devbox>`), so `docker compose up` here starts them there. API, hubs and web run as local Node processes; kill-a-hub = stop a local hub process. Devbox needs Windows OpenSSH Server on, Docker Desktop running under the same user, a fixed address (hostname or DHCP reservation), firewall open for 6379/5432 on the Private profile only, passwords on both. Fallback if the SSH context misbehaves on Windows: start the containers there by hand and point `.env` at the devbox. CI still uses service containers |
| 74 | Node version | **Node 26 LTS** pinned in `.nvmrc`, `engines` and Render; fall back to Node 24 only if uWebSockets.js lacks Node 26 binaries (uWS installs from its GitHub tag, not npm) |
| 75 | Git workflow | Short-lived branch per milestone (e.g. `m2-engine`), PR into `main` with CI required, squash merge, Conventional Commits; `main` always deployable (it auto-deploys) |
| 76 | Lint / format | ESLint (typescript-eslint strict, type-checked) + Prettier, with a lefthook pre-commit hook on changed files. Biome and Turborepo dropped: Windows Smart App Control on the dev PC blocks their native binaries; tools must run inside Node. TypeScript pinned to 6.0 (typescript-eslint supports < 6.1) |
| 77 | LLM budgets | Per model, from env (`GROQ_RPM`/`RPD`, `GEMINI_RPM`/`RPD`, default 10/100). Wicket commentary may use only `LLM_COMMENTARY_SHARE` (0.5) of each day, so it cannot starve Ask and summaries |
| 78 | Default models | Groq `openai/gpt-oss-120b`, `gpt-oss-20b`; Gemini `gemini-3.5-flash-lite`, `3.1-flash-lite`, `3.6-flash` (model lists checked 2026-12-26 in provider docs; no real call made yet). `GROQ_MODELS` / `GEMINI_MODELS` override |
| 79 | No keys | Development answers from the fake provider; production (recognised by `EDGE_KEY`) uses templates only |
| 80 | LLM deadlines | 3 s per attempt, one retry after a timeout or 5xx, 7 s for the whole chain (commentary 4 s, report review 5 s). 429 opens the breaker for `retry-after` |
| 81 | Ask stream | SSE events `token {text}`, `reset` (drop the tokens: that provider failed), `done {answer}`; `done` is authoritative. Cached and fast-path answers send only `done` |
| 82 | Summaries | `GET /api/matches/:id/summaries` (public) returns the finished innings of the current and previous edition, writing missing ones. Model summaries are stored in Postgres; template ones are held 10 min and then retried. No Upstash copy: only the API reads them |
| 83 | Presence | `presence:{matchId}` is a sorted set of hub ids scored by expiry (5 min, renewed at half), so one hub cannot clear another's viewers and a dead hub lapses |
| 84 | Push subscribe | `GET /api/push/key`, `POST /api/push/subscribe` / `unsubscribe` are public like watching (a JWT, if sent, links the fan). Endpoints must be a browser push service (FCM, Mozilla, Apple, Windows) so the API cannot be aimed elsewhere; 30 changes/min per IP, 50 subscriptions per IP, 2,000 in all; the key must be a real P-256 point. No VAPID keys → 404 and no switch in the UI |
| 85 | Push folding | The 3-minute gap is per device across matches; with several matches waiting, the one told longest ago goes first. After the hour, one "Tap to keep alerts on" notification (tapping it renews), then the row is deleted. Events live in API memory, so a restart drops what was waiting to be folded |
| 86 | Voice upload | `POST /api/matches/:id/ask/voice` takes the raw recording (`audio/*`, ≤1 MB, client stops at 15 s) → `{question, answer}`; 5/min and 20/day per fan, Whisper `whisper-large-v3-turbo` under its own governor budget (`GROQ_WHISPER_RPM`/`RPD`). The browser switches to recording if its recognition has no service |
| 87 | Offline shell | Serwist precaches the built assets and the pages of the three matches; match data comes only from IndexedDB (the service worker caches no API answers). Off in `next dev`: test with `pnpm build` + `next start` |
| 88 | Alerts over the open match | The service worker skips them (decision 30), except on Apple's push service: Safari revokes the subscription of a worker that receives pushes without showing them |
| 89 | Fan's address | The router sends it as `X-Client-IP`, trusted only with a valid `X-Edge-Key`: Cloudflare overwrites `CF-Connecting-IP` between a Worker and another zone, which would have put every fan in one rate-limit bucket. Hubs enforce the key, the 200-socket cap and the `Origin` check |
| 90 | `/status` and `/metrics` | The page reads `GET /api/status` (public); the API asks each hub in `HUB_URLS` for its `/status`. Each service serves its own Prometheus `/metrics`; through the router they are `/metrics`, `/metrics/hub-a`, `/metrics/hub-b` (counts and timings only, no personal data) |
| 91 | Latency samples | Network: every pong (one per socket per 20 s is cheap, and 1 in 20 would mean no data with few fans). Paint: every client reports every 20th delivery. Histograms are a small log-bucketed class of our own (20% steps), not the HDR library. Updates decision 26 |
| 92 | Hub runtime | The hubs run on Render from `apps/hub/Dockerfile` (Debian 13): uWebSockets.js needs glibc 2.38 and Render's native Node runtime is Debian 12. The API stays on the native runtime |
| 93 | Wicket commentary | The template line shows at once; the model then writes a short, excited call that replaces it. It gets the template line, the dismissed batter's runs and balls, the bowler's figures and the score or chase, and may use only those names and numbers |
| — | Dev defaults | Per-app `.env.example` committed, `.env` ignored, env validated with zod at startup (a blank value counts as unset; the API reduces `WEB_ORIGIN` to its origin); Render deploys from `render.yaml` on push to `main`, Vercel via Git integration (root `apps/web`, commands in `vercel.json`), Worker via the `Deploy router` GitHub workflow (`wrangler`, on changes to `apps/router`, off until the repository variable `DEPLOY_ROUTER` is `true`); Drizzle migrations committed and applied by the API at startup under a Postgres advisory lock (Render pre-deploy is paid-only); strict TypeScript with a shared base config |
| 35 | Ball persistence | The API writes **every** ball to Supabase, an over at a time, and fills any gap after a restart or sleep from the engine (at most 500 rows per match per second). It keeps the newest 200,000 per match (≈ 5.8 days) so three matches stay near half of the free 500 MB (size is an estimate, not measured). Reads and `/ws` replay still come from the engine |
| 36 | Edge | ~~Cloudflare CDN in front of Caddy~~ — superseded by decisions 47 and 49 (Worker on workers.dev, no edge cache) |
| 37 | Upstash budget | `/status` shows commands used (Upstash usage API). Not built: at 80% LLM caches and presence stop using Upstash; at 95% chat falls back to per-hub only |

## 3a. Main trade-offs
| Choice | What it buys | What it costs |
|---|---|---|
| Each hub computes balls from a shared seed and clock (decision 13) | No Redis command per ball, so the free quota lasts; a restarted or second hub agrees without copying state | Balls do not travel over Redis pub/sub, which a strict reading of G1 expects |
| Balls are served from the engine and only written to the database (decision 35) | Replay needs no query and works for any `since` | Two sources: a change to the engine would make replayed balls differ from stored ones. Stored balls lag play by up to an over |
| Raw WebSocket, not socket.io | Matches the required `/ws` contract | Reconnect, catch-up and heartbeat are our own code |
| Template line first, model rewrite after: wickets alone, other balls six to a call | Nothing waits on an LLM; fewer calls | A line can arrive about 15 s late; once a budget is spent the template stays |
| Free tiers: Render, Supabase, Upstash, Vercel, Cloudflare | No cost | Services sleep without a pinger (decision 48), 0.1 CPU, tight LLM limits |
| Worker on `workers.dev`, no custom domain | One address, no DNS change | No edge cache |
| Rate limits, leaderboard cache and pending alerts in API memory | No Redis commands | They reset on restart and assume one API instance |
| Chat filtered locally on send, model review only on report | Instant sending | Abuse the filter misses is visible until reported |

## 4. Topology
```mermaid
flowchart TB
  phone["Phone: Next.js PWA<br/>service worker, IndexedDB"]
  vercel["Vercel CDN<br/>static app shell"]
  router["Cloudflare Worker<br/>path routing, hub pick and fallback"]
  api["API on Render (Fastify)<br/>auth, REST, Ask, chat, predictions<br/>only LLM caller"]
  hubA["Hub A (uWebSockets.js)<br/>generates and fans out balls"]
  hubB["Hub B (uWebSockets.js)<br/>generates and fans out balls"]
  redis[("Upstash Redis<br/>pub/sub, timeline, LLM cache,<br/>budgets, presence")]
  db[("Supabase Postgres<br/>users, balls, predictions, chat,<br/>summaries, timeline, push subs")]
  llm["Groq, then Gemini, then template"]

  vercel -->|app shell| phone
  phone -->|"HTTPS /api/*"| router
  phone <-->|"WSS /ws"| router
  router --> api
  router --> hubA
  router --> hubB
  api -->|publish events| redis
  redis -->|subscribe| hubA
  redis -->|subscribe| hubB
  api --> db
  api --> llm
  api -->|Web Push| phone
```

## 5. Deterministic, clock-driven simulation
- `seq = floor((now − epoch) / interval)` for each match. Ball `seq` = `gen(seed, seq, stateBefore)` using a seeded
  PRNG, so the same inputs always give the same ball.
- **Nothing has to run while nobody watches.** When a fan connects after 3 idle hours, the generator folds forward
  from the nearest saved point (thousands of balls in a few ms) and lands on exactly the ball that would have
  happened had it been running all along.
- **Checkpoints:** score state at each edition start, kept in memory. Storing them in Upstash is not built.
- **Admin overrides** (pause, speed, inject, reset) are stored as a timeline of segments + per-seq overrides
  (Supabase + Upstash). Overrides are announced over pub/sub at least 2 balls ahead with a target `seq`, so both
  hubs apply them on the same ball.
- **Replay for any `since`** is regenerated on demand, identical for every fan and every hub.
- Both hubs tick from server clocks (NTP-synced). A hub that wakes or restarts recomputes the current ball from the
  clock, so a restart never loses or repeats balls.

### 5a. Engine internals
- **Counter-based randomness:** each draw = `hash(matchSeed, seq, drawNo)`, so an override changes only what follows
  from the new state, never later balls' random numbers.
- **Outcome table** per delivery: dot, 1, 2, 3, 4, 6, wide, no-ball, wicket (bowled, caught, LBW, run out), shifted by
  batter vs bowler ratings, phase (powerplay 1–6, middle 7–15, death 16–20), chase pressure (required rate, wickets
  in hand) and whether the batter is set (≥15 balls faced).
- **Rules:** strike rotates on odd runs and at over end; bowler max 4 overs, never consecutive; chase ends when the
  target is reached; all out ends an innings; toss at each edition start; free hit after no-ball.
- **Calibration:** average first innings ≈ 160–170 runs, 6–7 wickets, ~18 boundaries; a seeded 1,000-match test
  checks the averages.
- **No gaps:** innings 2 and the next edition start on the very next tick (at least one ball every 3 s); the UI shows
  an "innings break" card as a visual transition only.
- **Fast-forward:** every edition's start `seq` is stored, so jumping to "now" folds at most one edition (~260
  deliveries, well under 1 ms).

## 6. One ball, end to end
1. Hub timer fires at the tick for `seq`.
2. Hub runs `gen` → ball JSON (with template commentary and lifecycle flags), serialises it **once**, appends to
   its ring buffer, `app.publish('m:'+id, buf)` (uWS native fan-out).
3. API runs the same generator to drive side effects: prediction windows and settlement, push, and (only for
   watched balls) LLM commentary and innings summaries. It also writes the balls to Supabase, an over at a time (decision 35).
4. API publishes results (`commentary`, `leaderboard`, `innings_summary`, …) to Upstash `ev:{matchId}`; both hubs
   forward them to their sockets.

### 6a. Predictions flow
- Fans can predict any not-yet-started over of the current edition; the UI highlights the next over (window
  carries across innings boundaries). `over` is 1-based.
- Lock = scheduled time of that over's first ball (known in advance from the clock); later requests → 409; UI
  countdown ring. The lock message carries the crowd split.
- Settlement at the over's last legal ball: API awards 10 points per correct pick (3 for the next bucket) in one SQL statement, refreshes the
  leaderboard cache, publishes one `prediction_result`. Short overs are voided.
- Lazy catch-up: reading a leaderboard first settles any finished-but-unsettled overs (balls are regenerable).
- Ties: shared rank (1, 2, 2, 4); within a tie, whoever reached the score first is listed first.

## 7. WebSocket protocol (`packages/contracts`)
Server → client (all JSON with `type`):
- `ball` `{seq, editionId, innings, over, ball, runs, extras, wicket?, batter, bowler, score, commentary, editionStart?, inningsEnd?, hubTs}` — contract message
- `snapshot`, `commentary {seq, text}`, `chat`, `chat_retract`, `slow_mode {seconds}`, `leaderboard`,
  `prediction_window {innings, over, open, locksAtSeq, crowdSplit?}`, `prediction_result`, `reactions {seq, counts}`,
  `innings_summary`, `backlog_truncated`, `ping`
- Declared in the contracts but never sent: `match_reset`, `reactions`
- Lobby socket (`matchId=lobby`): `lobby {matches: [{id, score, overs, status}]}` after each ball
Client → server: `pong`, `ack {seq, paintMs}` (every 20th delivery, decision 91); `react {seq, emoji}` is declared
but unused. Writes (chat, predict, ask) go over REST.

## 8. Catch-up and reconnect (no missed ball)
- `/ws?matchId=demo&since=N`: hub subscribes the socket first and queues live messages, sends `snapshot`, sends
  backlog `seq > N` from the ring buffer or regenerated by the generator, then flushes the queue. The client drops
  duplicates by `seq`, so delivery is ordered and gap-free.
- Backlog over 5,000 balls → `backlog_truncated`, older range fetched via REST only if the fan scrolls back.
- REST `GET /balls?since=` uses the same 5,000 cap, adding `truncated: true, nextSince` when cut (decision 70).
- No `since` → `snapshot` + last 12 balls.
- Client gap detection: `msg.seq > lastSeq + 1` → `GET /balls?since=lastSeq` and patch.
- Slow consumer: buffered > 1 MB → close 4008; client reconnects with `since`.
- Ping every 20 s; reconnect with exponential backoff + full jitter (cap 10 s); immediate retry on `online` /
  `visibilitychange`.
- Hub dies → the Worker sends reconnects to the other hub → `since` replay.

## 9. Caching layers
| Layer | Holds | Policy |
|---|---|---|
| Service worker (Serwist) | app shell, JS/CSS, fonts, icons | precache; hashed assets cached forever |
| IndexedDB (Dexie) | ball log with commentary, match list, chat tail, last leaderboard, summaries | balls saved about once a second; instant paint on open; supplies `since` |
| In-memory store (Zustand) | live view | memory only |
| Vercel CDN | static app shell | immutable assets |
| Hub memory | ring buffer of recent balls per match; generator checkpoints | regenerate on miss |
| API memory | leaderboard | 1 s TTL; concurrent misses share one fetch |
| Upstash | timeline, LLM answers, moderation verdicts, governor counters, presence | versioned keys (`editionId` / `seq`), TTLs |
| Supabase | system of record | written behind; never on the hot path |
| Ask fast path | "score?", "who's batting?", "run rate?" | rule matcher answers from state, no LLM |

Rules: versioned keys instead of invalidation. Not built: client requests for aligned closed ball pages
(`since=4100&until=4200`, which the API accepts) and ETags on the leaderboard and match list. There is no edge cache
on `workers.dev`.

## 10. LLM layer and budget governor
- **Governor:** a gatekeeper before every LLM call. It checks per-minute and per-day counters for the provider/model
  (Upstash). Budget left → call. None left → next provider in the chain, then template; never an error to the user.
- **Chain:** primary Groq model → fallback Groq model(s) → Gemini free tier → template.
- **Only when watched:** LLM work runs only for balls/innings that had viewers, or innings opened later (lazy, cached).
- Every call: 3 s timeout, 1 retry, circuit breaker (429 opens it for `retry-after`).
- Ask context = state + last 30 balls + innings summaries; cache key `(match, floor(seq/6), normalised question)`.
- Innings summary (G2): JSON `{summary, highlights[3]}` → Supabase (no Upstash copy, decision 82) → `innings_summary` event; template
  summary from stats as last fallback.
- Report review: first report → classifier → verdict cached → `chat_retract` if flagged.
- Voice: Web Speech API; fallback uploads ≤15 s audio to `/api/matches/:id/ask/voice` → Groq Whisper → Ask (decision 86).
- Groq limits: possibly as low as 10 RPM / 100 RPD per model (section 14a); verify on the real key.

## 11. Data model
**Supabase (Postgres)**, defined in `packages/db/src/schema.ts`

```mermaid
erDiagram
  users ||--o{ predictions : makes
  users ||--o{ chat_messages : writes
  users ||--o{ chat_reports : files
  users |o--o{ push_subscriptions : owns
  users |o--o{ timeline : "changes (admin)"
  matches ||--o{ predictions : has
  matches ||--o{ chat_messages : has
  matches ||--o{ push_subscriptions : has
  matches ||--o{ timeline : has
  matches ||--o{ editions : "has (unused)"
  matches ||--o{ balls : has
  chat_messages ||--o{ chat_reports : receives
```

`innings_summaries` is keyed by `(edition_id, innings)` with no foreign key.

- `users(id, email unique, name, password_hash, role, created_at)`
- `matches(id text pk, title, team_a, team_b, seed, epoch_ms, epoch_id, interval_ms)`
- `editions(id, match_id, epoch_id, n, start_seq, end_seq)` — in the schema, not written to
- `timeline(match_id, epoch_id, from_seq, kind, payload, created_by)` — admin overrides and speed/pause segments
- `balls(match_id, seq, edition_id, innings, over, ball, payload jsonb)` — pk `(match_id, seq)`; newest 200,000 per match (decision 35)
- `predictions(user_id, match_id, edition_id, innings, over, bucket, points, voided, settled_at)` — unique `(user_id, edition_id, innings, over)`
- `chat_messages(id, match_id, user_id, text, status)`; `chat_reports(message_id, user_id)`
- `innings_summaries(edition_id, innings, summary, highlights jsonb, provider)`; `push_subscriptions(user_id, match_id, endpoint, keys, expires_at, last_sent_at)`

**Upstash keys**
| Key | Purpose |
|---|---|
| `ev:{matchId}` (pub/sub channel) | non-ball events to both hubs |
| `cp:{matchId}:{editionId}` | generator checkpoint (not built) |
| `tl:{matchId}` | cached override timeline |
| `presence:{matchId}` | which hubs have viewers (written on 0↔1 transitions and renewals, decision 83) |
| `llm:ask:…` | Ask answers, 1 h (review verdicts are held in the API's memory, summaries in Postgres) |
| `gov:{provider}:{model}:rpm/rpd` | governor counters |
Rate limits run in-process per instance (no Upstash cost).

## 11a. Security
- Secrets only in Render / Worker env vars (JWT secret on the API only; LLM, Upstash, Supabase, VAPID keys). The router workflow also holds the Cloudflare token and a copy of
  `EDGE_KEY` as GitHub Actions secrets.
- Worker adds `X-Edge-Key`; Render services reject requests without it, except `/api/health` on the API and `/health` on the hubs, for the host's health check and the pinger.
- CORS: REST only from the `vercel.app` origin; WS checks `Origin` but allows a missing one (scripted tests).
- zod on every input; Drizzle parameterised SQL; React escaping; chat ≤280 chars, Ask ≤300 chars; client WS
  messages ≤1 KB and only `pong`, `ack`, reactions accepted.
- Ask: system prompt confined to cricket and this match's data, no tools, answers ≤300 tokens.
- Passwords bcrypt cost 10; admin seeded from env; signups with admin emails refused; 100 signups/IP/hour;
  disposable email domains blocked; 30 sign-in tries per email and IP per 15 minutes; names pass the chat word filter; Ask 10/min + 100/day per user; 200 WebSockets per IP (`LOADTEST_KEY` bypass).
- Client IP for limits comes from the Worker's `X-Client-IP` (its copy of `CF-Connecting-IP`, decision 89), trusted only
  alongside a valid `X-Edge-Key`.

## 12. Failure modes
| Failure | Behaviour |
|---|---|
| Hub crash / restart | fans reconnect to the other hub with `since`; restarted hub recomputes from the clock |
| Render service asleep | pinger prevents it during hackathon week; otherwise ~1 min wake-up |
| Upstash unreachable or budget near limit | balls unaffected (computed locally); chat/events degrade; monitor usage |
| Supabase down | live balls unaffected; signup/login and other database actions degrade |
| LLM 429 / timeout | next provider in chain → template; UI never shows an LLM error |
| Phone offline | read-only from IndexedDB; reconnect with `since` on `online` |

## 13. Repo layout and milestones
pnpm workspace monorepo (`pnpm -r` runs package scripts in dependency order; no Turborepo, decision 76):
- `apps/web` (Next.js PWA), `apps/api` (Fastify), `apps/hub` (uWS)
- `packages/contracts` (zod REST + WS schemas), `packages/engine` (deterministic generator, scoring rules),
  `packages/core` (Upstash helpers, governor, LLM chain), `packages/db` (Drizzle schema + migrations)
- `infra/` (`docker-compose.yml` with Redis + Postgres only, run on the devbox via the SSH Docker context — decision 73; `DEPLOY.md`; k6 scripts). `render.yaml` is at the repo root. API, 2 hubs and a small local stand-in for the Worker run as local Node processes (`pnpm dev`)
- `apps/router` (Cloudflare Worker: path routing + hub fallback, deployed with `wrangler`)

Milestones:
1. Monorepo, contracts, db, Docker Compose.
2. Deterministic engine + hub + ring buffer; contract and catch-up tests green.
3. Auth, matches, `GET /balls?since`, `/health`, admin `/simulate` with timeline overrides.
4. Next.js scoreboard, ball feed, IndexedDB, reconnect client.
5. Predictions, settlement, leaderboard.
6. Chat and reports.
7. LLM: commentary, Ask (+ SSE, fast path), innings summaries, governor, provider chain.
8. PWA offline, push notifications, voice Ask.
9. Second hub, kill-a-hub test, `/status`, `/metrics`, load test.
10. Deploy to Render + Vercel; smoke-test the contract in production.

**Deployed** (2026-12-26; how to repeat it: `infra/DEPLOY.md`):

| Piece | Address |
| --- | --- |
| Web app (Vercel) | `https://krik-buzz-ten.vercel.app` |
| Public API and `/ws` (Cloudflare Worker) | `https://krikbuzz.sanju26honey.workers.dev` |
| API (Render) | `https://krikbuzz-api-q4bw.onrender.com` |
| Hubs A and B (Render, Docker) | `https://krikbuzz-hub-a.onrender.com`, `https://krikbuzz-hub-b.onrender.com` |

The database is reached through Supabase's **session** pooler (port 5432): Render needs IPv4, and the migration lock
belongs to a session. `scripts/smoke.mjs` passed against the Worker on the day, and so did the load
test (decision 38): 1,000 sockets from one PC through the Worker, 0.2% failed connections, no `seq` gaps, ball
delivery p50 0.2 s and p99 2.6 s (corrected for the PC's clock), worst single ball about 41 s.

**Designed but not built** (checked against the code on 2026-12-26):
- saving editions to Supabase (the `editions` table is unused)
- emoji reactions (decisions 43, 72) and the `match_reset` message
- the Upstash 80% / 95% cut-offs (decision 37; `/status` only shows the count)
- generator checkpoints in Upstash (section 5)
- an admin control panel in the web app (decision 32) and team renaming (decision 53)
- ETags and aligned ball pages (section 9)

## 14. Testing strategy
| Layer | Tool | Proves | Runs |
|---|---|---|---|
| Unit | Vitest | engine rules, scoring calibration (1,000 seeded matches), settlement incl. void overs, governor + LLM chain, rate limiters | every save |
| Determinism | Vitest | byte-identical balls across engine instances incl. overrides; fake clock jumps 3 h and matches continuous generation | every push |
| Contract | Vitest + raw `ws` + `fetch` | every required endpoint and WS behaviour exactly as graders call them | every push (Docker Compose) |
| Chaos | Vitest + Docker | kill a hub → contiguous seq; Upstash down → balls continue, chat degrades; LLM 429 → template, no errors | every push |
| E2E | Playwright (mobile viewport) | live scoreboard, offline from IndexedDB, reconnect after airplane mode, predict/chat/Ask | pull requests |
| Load | k6 | ~1,000 sockets across both hubs on Render: delivery p50/p99, failed connections | by hand before demo |
| Prod smoke | `scripts/smoke.mjs` | health, signup, balls since, 10 s WS gap check against `workers.dev` | by hand before judging |
Enablers: injectable clock (`now()`) in the engine; fake LLM provider by default; `pnpm test:live` opt-in.

## 14b. Verification checklist
- Vitest contract suite with a raw `ws` client against Docker Compose: every required endpoint, `type:"ball"` with
  increasing integer `seq`, gap-free `since` replay, admin-only `/simulate` (403 otherwise), prediction lock and
  settlement, Ask returns `{answer}`.
- Determinism test: two hub processes produce byte-identical balls for the same `seq` range, including after overrides.
- Idle test: stop all traffic, advance clock 3 h, connect → ball equals what continuous generation would give.
- Kill-a-hub: kill hub A mid-stream; client sees contiguous `seq`.
- Governor test: set limits to 5/day, confirm the chain falls through to Gemini then template with no errors.
- Lighthouse PWA audit; DevTools offline + Slow 4G scorecard check.

## 14a. Verified free-tier facts (checked 2026-12-25, official docs unless noted)
- **Groq:** rate-limit page table shows **10 RPM / 100 RPD** per text model (gpt-oss-120b, gpt-oss-20b, qwen3.8-27b;
  8K TPM, 200K TPD) and Whisper 10 RPM / 100 RPD; unclear whether that table is the free or Developer plan.
  **Unverified — check `console.groq.com/settings/limits` on the real key.** If 100/day is right, the Groq → Groq →
  Gemini chain is essential, not a nice-to-have.
- **Gemini:** several Flash / Flash-Lite models are free; per-project limits shown only in AI Studio (reset at midnight
  Pacific). India is supported. Numbers unverified.
- **Render free:** 0.1 CPU, 512 MB, single instance, may restart any time; sleeps after 15 min idle (~1 min wake);
  750 h/month then suspended. **Free services cannot receive private-network traffic** → the Worker reaches hubs and
  API via their public URLs. 750 h is per calendar month: keep services suspended during development so the
  hackathon week has its ~504 h. WebSocket messages count as activity. Keep-alive pinging is a grey area under the
  acceptable-use policy ("circumventing usage restrictions").
- **Supabase free:** 500 MB DB, pauses after 7 days inactivity; direct connections IPv6-only → use the **pooler**
  (IPv4); transaction mode (6543) has no prepared statements (Drizzle + postgres.js with `prepare: false`).
  Singapore available.
- **Upstash free:** 500K commands/month, 10K commands/s, 250 MB, 10 GB bandwidth/month; over the limit commands
  **error** (no bill without a card). **How pub/sub deliveries are counted is undocumented** → measure with a test
  database in milestone 1.
- **Cloudflare free:** WebSockets proxied, no max duration but idle connections close (our 20 s heartbeat covers it);
  connections drop on Cloudflare restarts (client reconnect covers it). A custom domain would need the whole
  sanju26.in DNS on Cloudflare — declined, so we use `workers.dev` (no edge cache there).
- **Supabase storage check:** at 2.5 s/ball, 3 matches × ~34,500 deliveries/day × 7 days ≈ 725K ball rows ≈ 250–300 MB
  with indexes — fits 500 MB, but chat and other tables share it; keep `payload` compact.

## 15. Open questions (to discuss next)
1. ~~Ball persistence~~ → decision 35.
2. ~~Load test target~~ → decision 38.
3. ~~Cloudflare / domain~~ → decisions 47 and 49 (36 and 39 superseded).
4. ~~Upstash budget~~ → decision 37.
5. **Verify free limits:** Groq, Gemini, Upstash, Supabase, Render (all unverified numbers above).
6. ~~Caddy hop~~ → Caddy dropped; Worker → Render public URLs (measure the hop in the load test).
7. **Upstash pub/sub counting:** measure on a throwaway database in milestone 1.
8. **Real Groq / Gemini limits:** read from the actual keys before milestone 7.
