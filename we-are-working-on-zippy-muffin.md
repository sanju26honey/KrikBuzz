# KrikBuzz Live — System Architecture (design under discussion)

> **Next action (only this):** save this document as `D:\KrikBuzz\docs\ARCHITECTURE.md` so Sanju can track it.
> No implementation, no other files, no commits. Design discussion continues afterwards.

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
| 4 | Backend host | **Render free, Singapore**, 4 services: Caddy, API, hub A, hub B. Free uptime pinger (UptimeRobot / cron-job.org) hits `/api/health` every 5–10 min during hackathon week so nothing sleeps (4 × 168 h ≈ 672 h < 750 h free) |
| 5 | Edge routing | Caddy (free open-source proxy) gives one public address: `/api/*` → API, `/ws` → hub A/B round-robin, automatic HTTPS |
| 6 | Redis | **Upstash free** (500K commands/month), Singapore. Never touched per ball |
| 7 | Database | **Supabase free** Postgres, Singapore, via Drizzle ORM |
| 8 | Region | Render, Upstash, Supabase all in Singapore (~1–2 ms apart) |
| 9 | Simulation | **Deterministic and clock-driven** (section 5). Probability engine, fictional teams; ratings, phase and pressure skew outcomes |
| 10 | Format | T20: 120-ball innings ≈ 6 min; full loop ≈ 13 min at 3 s/ball |
| 11 | Demo loop | `seq` never resets; each loop is a new `editionId`; predictions, leaderboard and summaries keyed by edition |
| 12 | Live matches | `demo` + 2 more simulated matches |
| 13 | Ball fan-out (G1) | Each hub computes every ball itself from shared `epoch + seed + timeline`. Upstash pub/sub carries only non-deterministic events (chat, retracts, admin overrides, results, AI text). Accepted risk: a literal G1 reading expects balls via Redis |
| 14 | Side-effect owner | The API is the only process that calls the LLM, settles predictions and writes to Supabase |
| 15 | Access | Watching is public; predict, chat, report and Ask need a JWT |
| 16 | Auth | argon2id; HS256 JWT, 7-day expiry, claims `{sub, name, role}`; admins via `ADMIN_EMAILS` env; verified with no DB hit |
| 17 | Commentary | Watched balls: instant template line + LLM rewrite of highlights (wickets, boundaries, milestones) + over summary. Unwatched balls: template only |
| 18 | AI innings summary | Mandatory for every innings someone watched or later opens; generated lazily, cached forever |
| 19 | LLM providers | One primary Groq model for all features → fallback Groq model(s) → Gemini free tier → template. Governor guards every call |
| 20 | Ask streaming | Contract JSON endpoint unchanged; `?stream=1` returns SSE tokens for the UI |
| 21 | Prediction scoring | Flat 10 points per correct bucket; picks lock at the over's first ball; settled at over end |
| 22 | Chat moderation | Local filter only on send (instant). Report → first report triggers one LLM review, verdict cached per message, 5 reports/min per fan, `chat_retract` to all if flagged |
| 23 | Big gaps | WS backlog capped at 5,000 balls; beyond that `backlog_truncated {fromSeq,toSeq}` and older balls via cacheable REST |
| 24 | No `since` | `snapshot` + last 12 balls, then live |
| 25 | Lifecycle order | Every ball carries `editionId`; `editionStart` / `inningsEnd` flags on the ball itself; `match_reset` only drives UI animation |
| 26 | Latency metric | A (tick → hub publish) + B (hub → phone, RTT/2 on hub clock) + C (receive → paint, phone clock); 1-in-20 sampling; HDR histograms → `/status` + `/metrics` |
| 27 | First paint (new visitor) | Static app shell (CDN + service worker) with skeleton; score fills in when WS `snapshot` arrives |
| 28 | IndexedDB retention | Per match: current + previous edition, ≤3,000 balls; evict matches unopened 7 days; `navigator.storage.persist()` |
| 29 | Offline | Read-only scorecard, feed, commentary, last leaderboard from IndexedDB + banner; actions disabled |
| 30 | Wicket push | Web Push (VAPID); tap-to-enable toggle per match; iOS non-installed users get Add-to-Home-Screen hint |
| 31 | Voice Ask | Web Speech API on device; fallback: record clip → Groq Whisper |
| 32 | `/simulate` | Admin control panel: start / pause / resume / speed / reset / inject (force wicket, six, innings end) |
| 33 | Ops | In-app `/status` page + Prometheus `/metrics` |
| 34 | Build order | Contract-first vertical slice (section 13) |

## 4. Topology
```
 Phone (Next.js PWA from Vercel CDN, service worker, IndexedDB)
    │ HTTPS /api/*                     │ WSS /ws
    ▼                                  ▼
 Caddy on Render (one address, TLS, path routing, round-robin to hubs)
    │                                  │
 API on Render (Fastify)             Hub A / Hub B on Render (uWebSockets.js)
  - auth, REST, Ask, chat, predict     - each runs the deterministic ball generator
  - only LLM caller                    - fans out balls to its own sockets
  - settles predictions                - ring buffer of recent balls
  - writes Supabase                    - subscribes to Upstash pub/sub for events
    │            │                                   ▲
    │            └──── publish events ──► Upstash (pub/sub, checkpoints, timeline,
    │                                     LLM caches, governor counters, presence)
    └──► Supabase Postgres (users, balls, predictions, chat, summaries, push subs)
    └──► Groq → Groq fallback → Gemini → template
```

## 5. Deterministic, clock-driven simulation
- `seq = floor((now − epoch) / interval)` for each match. Ball `seq` = `gen(seed, seq, stateBefore)` using a seeded
  PRNG, so the same inputs always give the same ball.
- **Nothing has to run while nobody watches.** When a fan connects after 3 idle hours, the generator folds forward
  from the nearest checkpoint (thousands of balls in a few ms) and lands on exactly the ball that would have
  happened had it been running all along.
- **Checkpoints:** score state at each edition start, kept in memory and in Upstash (~110 writes/day).
- **Admin overrides** (pause, speed, inject, reset) are stored as a timeline of segments + per-seq overrides
  (Supabase + Upstash). Overrides are announced over pub/sub at least 2 balls ahead with a target `seq`, so both
  hubs apply them on the same ball.
- **Replay for any `since`** is regenerated on demand, identical for every fan and every hub.
- Both hubs tick from server clocks (NTP-synced). A hub that wakes or restarts recomputes the current ball from the
  clock, so a restart never loses or repeats balls.

## 6. One ball, end to end
1. Hub timer fires at the tick for `seq`.
2. Hub runs `gen` → ball JSON (with template commentary and lifecycle flags), serialises it **once**, appends to
   its ring buffer, `app.publish('m:'+id, buf)` (uWS native fan-out).
3. API runs the same generator (only while a match has viewers, via presence in Upstash) to drive side effects:
   prediction windows and settlement, LLM highlight commentary, innings summaries, wicket push, ball persistence.
4. API publishes results (`commentary`, `leaderboard`, `innings_summary`, …) to Upstash `ev:{matchId}`; both hubs
   forward them to their sockets.

## 7. WebSocket protocol (`packages/contracts`)
Server → client (all JSON with `type`):
- `ball` `{seq, editionId, innings, over, ball, runs, extras, wicket?, batter, bowler, score, commentary, editionStart?, inningsEnd?, hubTs}` — contract message
- `snapshot`, `commentary {seq, text}`, `chat`, `chat_retract`, `leaderboard`, `prediction_window {innings, over, open}`,
  `innings_summary`, `match_reset`, `backlog_truncated`, `ping`
Client → server: `pong`, `ack {seq, paintMs}` (sampled sockets only). Writes (chat, predict, ask) go over REST.

## 8. Catch-up and reconnect (no missed ball)
- `/ws?matchId=demo&since=N`: hub subscribes the socket first and queues live messages, sends `snapshot`, sends
  backlog `seq > N` from the ring buffer or regenerated by the generator, then flushes the queue. The client drops
  duplicates by `seq`, so delivery is ordered and gap-free.
- Backlog over 5,000 balls → `backlog_truncated`, older range fetched via REST only if the fan scrolls back.
- No `since` → `snapshot` + last 12 balls.
- Client gap detection: `msg.seq > lastSeq + 1` → `GET /balls?since=lastSeq` and patch.
- Slow consumer: buffered > 1 MB → close 4008; client reconnects with `since`.
- Ping every 20 s; reconnect with exponential backoff + full jitter (cap 10 s); immediate retry on `online` /
  `visibilitychange`.
- Hub dies → Caddy sends reconnects to the other hub → `since` replay.

## 9. Caching layers
| Layer | Holds | Policy |
|---|---|---|
| Service worker (Serwist) | app shell, JS/CSS, fonts, icons | precache; hashed assets cached forever |
| IndexedDB (Dexie) | ball log, last state, chat tail, last leaderboard, commentary | written on every message; instant paint on open; supplies `since` |
| In-memory store (Zustand) | live view | memory only |
| Vercel CDN | static app shell | immutable assets |
| Hub memory | ring buffer of recent balls per match; generator checkpoints | regenerate on miss |
| API memory + singleflight | match list, leaderboard top 50, state | 1 s TTL; concurrent misses share one fetch |
| Upstash | checkpoints, timeline, LLM answers, moderation verdicts, governor counters, presence | versioned keys (`editionId` / `seq`), TTLs |
| Supabase | system of record | written behind; never on the hot path |
| Ask fast path | "score?", "who's batting?", "run rate?" | rule matcher answers from state, no LLM |

Rules: versioned keys instead of invalidation; the client requests aligned closed ball pages
(`since=4100&until=4200`) so responses are immutable and cacheable; user-specific responses are `private`; ETags on
leaderboard and match list.

## 10. LLM layer and budget governor
- **Governor:** a gatekeeper before every LLM call. It checks per-minute and per-day counters for the provider/model
  (Upstash). Budget left → call. None left → next provider in the chain, then template; never an error to the user.
- **Chain:** primary Groq model → fallback Groq model(s) → Gemini free tier → template.
- **Only when watched:** LLM work runs only for balls/innings that had viewers, or innings opened later (lazy, cached).
- Every call: 3 s timeout, 1 retry, circuit breaker (429 opens it for `retry-after`).
- Ask context = state + last 30 balls + innings summaries; cache key `(match, floor(seq/6), normalised question)`.
- Innings summary (G2): JSON `{summary, highlights[3]}` → Supabase + Upstash → `innings_summary` event; template
  summary from stats as last fallback.
- Report review: first report → classifier → verdict cached → `chat_retract` if flagged.
- Voice: Web Speech API; fallback uploads ≤15 s audio to `/api/matches/:id/ask/voice` → Groq Whisper → Ask.
- Groq free limits (unverified): ~30 RPM / 1,000 RPD per model. Verify at console.groq.com/docs/rate-limits.

## 11. Data model
**Supabase (Postgres)**
- `users(id, email unique, name, password_hash, role, created_at)`
- `matches(id text pk, title, team_a, team_b, seed, epoch, interval_ms)`; `editions(id, match_id, n, start_seq, end_seq)`
- `timeline(match_id, from_seq, kind, payload)` — admin overrides and speed/pause segments
- `balls(match_id, seq, edition_id, innings, over, ball, payload jsonb)` — pk `(match_id, seq)`
- `predictions(user_id, edition_id, innings, over, bucket, points)` — unique `(user_id, edition_id, innings, over)`
- `chat_messages(id, match_id, user_id, text, status)`; `chat_reports(message_id, user_id)`
- `innings_summaries(edition_id, innings, summary, highlights jsonb, provider)`; `push_subscriptions(user_id, match_id, endpoint, keys)`

**Upstash keys**
| Key | Purpose |
|---|---|
| `ev:{matchId}` (pub/sub channel) | non-ball events to both hubs |
| `cp:{matchId}:{editionId}` | generator checkpoint |
| `tl:{matchId}` | cached override timeline |
| `presence:{matchId}` | whether any hub has viewers (set on 0↔1 transitions only) |
| `llm:ask:…`, `llm:review:{msgId}`, `llm:sum:{editionId}:{innings}` | LLM caches |
| `gov:{provider}:{model}:rpm/rpd` | governor counters |
Rate limits run in-process per instance (no Upstash cost).

## 12. Failure modes
| Failure | Behaviour |
|---|---|
| Hub crash / restart | fans reconnect to the other hub with `since`; restarted hub recomputes from the clock |
| Render service asleep | pinger prevents it during hackathon week; otherwise ~1 min wake-up |
| Upstash unreachable or budget near limit | balls unaffected (computed locally); chat/events degrade; monitor usage |
| Supabase down | live balls unaffected; writes retried; signup/login degrade |
| LLM 429 / timeout | next provider in chain → template; UI never shows an LLM error |
| Phone offline | read-only from IndexedDB; reconnect with `since` on `online` |

## 13. Repo layout and milestones
pnpm + Turborepo monorepo:
- `apps/web` (Next.js PWA), `apps/api` (Fastify), `apps/hub` (uWS)
- `packages/contracts` (zod REST + WS schemas), `packages/engine` (deterministic generator, scoring rules),
  `packages/core` (Upstash helpers, governor, LLM chain), `packages/db` (Drizzle schema + migrations)
- `infra/` (Docker Compose for local dev: local Redis + Postgres + Caddy + 2 hubs + API; `Caddyfile`; `render.yaml`; k6 scripts)

Milestones:
1. Monorepo, contracts, db, Docker Compose.
2. Deterministic engine + hub + ring buffer; contract and catch-up tests green.
3. Auth, matches, `GET /balls?since`, `/health`, admin `/simulate` with timeline overrides.
4. Next.js scoreboard, ball feed, IndexedDB, reconnect client.
5. Predictions, settlement, leaderboard.
6. Chat and reports.
7. LLM: commentary, Ask (+ SSE, fast path), innings summaries, governor, provider chain.
8. PWA offline, wicket push, voice Ask.
9. Second hub, kill-a-hub test, `/status`, `/metrics`, load test.
10. Deploy to Render + Vercel; smoke-test the contract in production.

## 14. Verification
- Vitest contract suite with a raw `ws` client against Docker Compose: every required endpoint, `type:"ball"` with
  increasing integer `seq`, gap-free `since` replay, admin-only `/simulate` (403 otherwise), prediction lock and
  settlement, Ask returns `{answer}`.
- Determinism test: two hub processes produce byte-identical balls for the same `seq` range, including after overrides.
- Idle test: stop all traffic, advance clock 3 h, connect → ball equals what continuous generation would give.
- Kill-a-hub: kill hub A mid-stream; client sees contiguous `seq`.
- Governor test: set limits to 5/day, confirm the chain falls through to Gemini then template with no errors.
- Lighthouse PWA audit; DevTools offline + Slow 4G scorecard check.

## 15. Open questions (to discuss next)
1. **Ball persistence:** write every ball to Supabase (API persists in batches per over, ~180 MB/week for 3 matches,
   within 500 MB free) or only balls someone watched?
2. **Load test target on free tier:** Render free instances are small (0.1 CPU / 512 MB). Run the 10k-socket k6 test
   against local Docker Compose and only a smoke load against Render?
3. **Cloudflare in front of Caddy** (free edge cache + TLS in Indian cities): add or skip?
4. **Upstash budget:** how to watch usage across the week (Upstash usage API + `/status` panel) and what to cut first.
5. **Verify free limits:** Groq, Gemini, Upstash, Supabase, Render (all unverified numbers above).
6. **Caddy → services on Render free** go over public URLs (no private network on free); confirm the extra hop cost.
