# KrikBuzz Live: System Architecture

KrikBuzz Live is a mobile-first, real-time cricket match centre: live scoreboard, ball-by-ball feed with commentary,
predictions, leaderboard, fan chat, emoji reactions and "Ask the match".

Try it: [web app](https://krik-buzz-ten.vercel.app) · [live system status](https://krik-buzz-ten.vercel.app/status)
· [setup and test logins](README.md)

## Highlights

- **No broker traffic to deliver a ball.** Matches are deterministic and clock-driven, so every hub computes the
  same ball at the same moment from a shared seed. A second or restarted hub needs no state copied to it.
- **No missed balls.** Every ball has an increasing `seq`. A client that reconnects says where it got to and receives
  everything after it, from whichever hub answers.
- **Nothing on screen waits for the database or an LLM.** A template commentary line goes out with the ball, and the
  model's line replaces it when it arrives.
- **The AI degrades gracefully.** Each model has its own budget and circuit breaker. When one is spent or failing,
  the next takes over, and templates back them all.
- **Grounded answers.** Ask answers and batched commentary are checked against the match data, and a line quoting a
  figure that data does not hold is rejected.
- **Runs entirely on free tiers**, across Vercel, Cloudflare, Render, Supabase and Upstash.

## From start to finish

The whole life of a match, from the settings it starts with to the next match beginning.

```mermaid
flowchart TD
  subgraph setup["1. Before the first ball"]
    teams["Six invented teams<br/>11 players each, with batting and bowling ratings"]
    config["Each match gets two teams, a seed,<br/>a start time and a pace (one ball every 2.5 s)"]
    teams --> config
  end

  subgraph make["2. A ball is made"]
    clock["The clock says ball number N is due"]
    draw["Engine draws the outcome from seed + N:<br/>dot, runs, four, six, wide, no-ball or wicket"]
    admin["Admin panel: pause, speed, reset,<br/>force a wicket, six or innings end"]
    rules["Cricket rules update the score:<br/>strike, over, bowler, free hit, target"]
    clock --> draw --> rules
    admin -. "applies from a set ball" .-> draw
  end

  subgraph send["3. The ball reaches fans"]
    hubs["Hub A and Hub B each compute<br/>the same ball with a template line"]
    router["Cloudflare router sends each fan to a healthy hub"]
    phone["Phone shows score, feed and scorecard<br/>and saves a copy"]
    hubs --> router --> phone
    phone -. "lost connection: asks for everything since N" .-> router
  end

  subgraph side["4. What the ball sets off (API)"]
    lock["First ball of an over locks predictions"]
    settle["Last ball of an over scores them<br/>and updates the leaderboard"]
    ai["AI writes richer commentary<br/>for matches being watched"]
    push["Push alert for a wicket or a milestone"]
    store["Ball saved to Postgres"]
  end

  subgraph fans["5. What fans do"]
    predict["Predict an over"]
    chat["Chat and react"]
    ask["Ask the match"]
  end

  subgraph finish["6. The end"]
    over{"Innings over?<br/>overs used, all out<br/>or target reached"}
    innings{"Which innings?"}
    summary["AI innings summary with three highlights"]
    chase["Second innings: the other team chases"]
    result["Match result"]
  end

  config --> clock
  rules --> hubs
  rules --> lock & settle & ai & push & store
  ai -. "replaces the template line" .-> hubs
  settle -. "result and leaderboard" .-> hubs
  predict --> lock
  chat --> hubs
  ask --> ai
  rules --> over
  over -- "no: next ball" --> clock
  over -- yes --> summary --> innings
  innings -- first --> chase
  chase --> clock
  innings -- second --> result
  result -- "the match loops: a new edition starts" --> clock
```

The engine needs only the settings, the ball number and any admin changes, so both hubs and the API reach the same
ball without telling each other. The sections below cover each step.

## Goals and constraints

- **Scope:** the required REST and WebSocket contract, a WebSocket hub on two instances with Redis pub/sub, an AI
  innings summary with three highlights, and three extras: wicket push alerts, an offline scorecard and voice Ask.
- **Cost:** free tiers only.
- **Latency:** delivery never waits on slow dependencies.

## Topology

```mermaid
flowchart TB
  phone["Phone: Next.js PWA<br/>service worker, IndexedDB"]
  vercel["Vercel CDN<br/>static app shell"]
  router["Cloudflare Worker<br/>path routing, hub pick and fallback"]
  api["API on Render (Fastify)<br/>auth, REST, Ask, chat, predictions<br/>the only LLM caller"]
  hubA["Hub A (uWebSockets.js)<br/>computes and fans out balls"]
  hubB["Hub B (uWebSockets.js)<br/>computes and fans out balls"]
  redis[("Upstash Redis<br/>pub/sub, admin timeline,<br/>LLM cache and budgets, presence")]
  db[("Supabase Postgres<br/>users, balls, predictions, chat,<br/>summaries, push subscriptions")]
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

| Part                                       | Responsibility                                                          |
| ------------------------------------------ | ----------------------------------------------------------------------- |
| `apps/web` (Next.js)                       | Installable PWA: live match, predictions, chat, Ask, admin, status      |
| `apps/router` (Cloudflare Worker)          | One public address; `/api/*` to the API, `/ws` to a hub, with fallback  |
| `apps/api` (Fastify)                       | All writes and side effects: auth, predictions, chat, AI, push, storage |
| `apps/hub` (uWebSockets.js), two instances | WebSocket fan-out, catch-up, reactions                                  |
| `packages/engine`                          | Deterministic match simulation, shared by the API and the hubs          |
| `packages/contracts`                       | zod schemas for every REST body and WebSocket message                   |
| `packages/core`                            | Redis events, LLM provider chain, budget governor, latency metrics      |
| `packages/db`                              | Drizzle schema, SQL migrations, migrator                                |

Splitting the API from the hubs keeps slow work (model calls, database writes) away from the processes that push
balls.

## Deterministic, clock-driven matches

- `seq` comes from the clock: `floor((now − epoch) / interval)`. A ball is a function of the seed, its `seq` and the
  state before it, so the same inputs always give the same ball.
- Randomness is counter-based: each draw is `hash(matchSeed, seq, drawNo)`. An admin change alters only what follows
  from the new state, never the random numbers of later balls.
- Each delivery is drawn from an outcome table (dot, 1, 2, 3, 4, 6, wide, no-ball, wicket) shifted by batter and
  bowler ratings, phase (powerplay, middle, death), chase pressure and whether the batter is set.
- Cricket rules are enforced: strike rotation, at most four overs per bowler and never two in a row, free hit after a
  no-ball, and a chase that ends when the target is reached.
- A seeded test of 1,000 matches checks that scores look like T20 cricket.
- Matches loop forever. The `demo` match bowls every 2.5 s, two more matches run beside it, and six fictional city
  franchises supply the teams.
- **Admin changes** (pause, resume, speed, reset, force a wicket, six or innings end) are stored as a timeline and
  announced to the hubs at least two balls ahead with a target `seq`, so both apply them on the same ball. The `demo`
  match cannot be paused or slowed below the contract's rate.

## One ball, end to end

1. A hub's timer fires for the next `seq`.
2. The hub computes the ball with its template commentary, serialises it once, keeps it in a ring buffer and
   publishes it to every subscribed socket through uWebSockets.js native fan-out.
3. The API runs the same engine to drive side effects: prediction locks and settlement, push alerts, AI commentary
   and summaries for watched matches, and storage.
4. The API publishes results (commentary, leaderboard, summaries) on Redis, and both hubs forward them to their fans.

## Catch-up and reconnect

- `/ws?matchId=demo&since=N`: the hub sends a `snapshot`, then every ball after `N` from its ring buffer or
  regenerated by the engine, then switches the socket to live. Delivery is ordered and gap-free.
- Catch-up respects backpressure: balls go in batches, and sending pauses while the socket's buffer is full.
- Without `since`, a fan gets the snapshot and the last 12 balls.
- One response or catch-up holds at most 5,000 balls. REST then says `truncated: true` with `nextSince`.
- The client drops duplicates by `seq` and fetches any gap over REST.
- Reconnects use exponential backoff with full jitter, a silence watchdog, and an immediate retry when the phone
  comes back online or the app returns to the foreground.
- A slow consumer is closed rather than allowed to grow server memory, and resumes with `since`.
- If a hub dies, the router sends the reconnect to the other one.

## Scaling across two hubs

Balls are **computed, not broadcast**: each hub derives them itself, so ball traffic costs no Redis commands and the
hubs cannot fall behind a broker. Redis pub/sub carries what cannot be derived from the clock: chat and retractions,
slow mode, prediction results, leaderboards, AI text, admin changes and reaction counts. Redis events are validated
against the shared schemas before they reach a fan.

A kill-a-hub test runs two real hub processes behind the router, stops one and checks that the client's `seq` stays
contiguous.

## Realtime protocol

| Direction     | Messages                                                                                                                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server to fan | `ball`, `snapshot`, `commentary`, `chat`, `chat_retract`, `slow_mode`, `leaderboard`, `prediction_window`, `prediction_result`, `reactions`, `innings_summary`, `backlog_truncated`, `ping` |
| Lobby socket  | `lobby`: a compact score line for every match, for the home page                                                                                                                            |
| Fan to server | `pong`, `ack` (paint time), `react`                                                                                                                                                         |

Writes (predictions, chat, Ask) go over REST, where they are authenticated, validated and rate limited.

## Product features

### Predictions and leaderboard

- Fans predict the runs in any over not yet started: `0-5`, `6-10` or `11+`.
- An over locks at its first ball, and the crowd split is revealed then. Later picks get a 409.
- 10 points for the right bucket, 3 for the one beside it. An over cut short is void.
- Settlement is one guarded SQL update, so it cannot award twice. Any over missed (for example during a restart) is
  settled on the next leaderboard read, because its balls can be recomputed.
- Two boards, this match and the last seven days, with shared ranks for ties.

### Fan chat

- Every message passes a local word filter (including letter-swap evasions, Hindi abuse and phone numbers) and then a
  quick LLM screen. If no model answers in 2 s, the word filter stands.
- A report triggers one LLM review per message; a flagged message is retracted for everyone.
- Slow mode switches on by itself during spikes.

### Emoji reactions

🔥 😱 👏 on recent balls, open to guests at one tap a second. Hubs sum taps in memory, send totals every second, and
share counts over Redis every five seconds, only while people are tapping.

### Alerts, offline and voice

- **Web Push** for wickets, sixes, fifties, hundreds and innings ends, folded to at most one buzz per three minutes.
- **Offline:** a service worker precaches the app shell, and IndexedDB keeps the current and previous match on the
  phone, so the scorecard, feed, commentary and last leaderboard open with no network.
- **Voice Ask:** speech recognition on the device, with a Groq Whisper fallback for browsers without it.

## AI layer

| Feature         | How it works                                                                                                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Commentary      | Template line at once. In watched matches a wicket gets its own model call; other balls are written six to a call                                                                           |
| Ask the match   | Common questions ("score?", "who's batting?") are answered from match state with no model. Others use the state, the last 30 balls and innings summaries; streamed with `?stream=1`, cached |
| Innings summary | A summary and three highlights as JSON, written when first needed; model summaries are stored                                                                                               |
| Moderation      | Screen on send, review on report                                                                                                                                                            |
| Voice           | Whisper transcription, then the same Ask path                                                                                                                                               |

**Provider chain and budget governor**

- Chain: Groq `openai/gpt-oss-120b` → `gpt-oss-20b` → Gemini Flash models → template.
- A governor checks per-minute and per-day budgets for each model before every call. Commentary and chat screening
  are capped to a share of the day, so they cannot starve Ask and summaries.
- Text calls have deadlines and one retry after a timeout or server error. A circuit breaker opens on rate limits,
  authentication errors or repeated failures.
- LLM work happens only for content someone is watching or has opened.
- If Redis is unavailable, budgets and caches fall back to memory.

## Performance and caching

| Layer          | Holds                                                                   |
| -------------- | ----------------------------------------------------------------------- |
| Service worker | App shell, scripts, styles, fonts, icons                                |
| IndexedDB      | Ball log with commentary, match list, chat tail, leaderboard, summaries |
| Hub memory     | Ring buffer of recent balls for each match                              |
| API memory     | Leaderboard for 1 s; concurrent misses share one query                  |
| Upstash        | Admin timeline, Ask answers, model budgets, presence                    |
| Supabase       | System of record, written behind the live path                          |

The k6 script in `infra/k6` load tests the hubs and checks for gaps; CI runs it at small scale on every pull request.

## Data model

Postgres, defined in [`packages/db/src/schema.ts`](packages/db/src/schema.ts).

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
  matches ||--o{ balls : has
  chat_messages ||--o{ chat_reports : receives
```

- Predictions are unique per fan, edition, innings and over, so changing a pick is a single upsert.
- Balls are written an over at a time, any gap after a restart is filled from the engine, and the newest 200,000 per
  match are kept.
- Innings summaries are keyed by edition and innings. An edition is one full play of a looping match.

## Security

- **Accounts:** bcrypt password hashes; HS256 JWTs with a pinned algorithm and 7-day expiry; an unknown email takes
  as long to reject as a wrong password; admin accounts come only from server configuration.
- **Abuse limits:** 30 sign-in tries per email and IP in 15 minutes, 100 signups per IP per hour, disposable email
  domains blocked, 10 Ask questions a minute and 100 a day, 200 WebSockets per IP.
- **Edge:** the router strips spoofed headers and adds a secret key that the services require (health checks
  excepted); keys are compared in constant time; CORS and WebSocket `Origin` checks.
- **Input:** zod on every input, parameterised SQL, React escaping, length limits on chat and Ask, 1 KB limit on
  client WebSocket messages.
- **AI:** the Ask prompt is confined to this match's data and the model has no tools.
- **Push:** only real browser push services are accepted as endpoints, so the API cannot be aimed elsewhere.
- **Secrets** live in host environment settings, and are validated at startup.

## Failure behaviour

| Failure                   | What the fan sees                                                             |
| ------------------------- | ----------------------------------------------------------------------------- |
| A hub crashes or restarts | Reconnect to a live hub with `since`; balls are recomputed from the clock     |
| Redis unreachable         | Balls keep flowing; status shows it as down                                   |
| Database down             | Live balls continue on running hubs; sign-in and other writes are unavailable |
| LLM rate limit or timeout | The next model, then a template; never a model error on screen                |
| Phone offline             | Saved scorecard with a banner; catch-up on return                             |

## Observability

The in-app `/status` page and Prometheus `/metrics` endpoints report sockets per hub, LLM answers and failures per
model, push counts, and p50 and p99 latency for three stages: tick to publish, network, and receive to paint.

## Testing and delivery

- More than 230 automated tests with Vitest and Playwright.
- Engine determinism and calibration, including a clock jump of several hours that must match continuous play.
- WebSocket contract tests with a raw client against real hub processes; kill-a-hub; Redis unreachable; LLM rate
  limits.
- Phone-sized browser tests for install, offline scorecard and reconnect, voice Ask, push alerts and the status page.
- GitHub Actions runs lint, typecheck and tests with real Postgres and Redis, checks migrations against the schema,
  boots the API, builds the hub image, bundles the Worker and runs the load script.
- Render, Vercel and the Worker deploy from the repository ([infra/DEPLOY.md](infra/DEPLOY.md)), and
  `scripts/smoke.mjs` checks a deployment.

## Trade-offs

| Choice                                       | What it buys                                                 | What it costs                                             |
| -------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------- |
| Hubs compute balls instead of receiving them | No per-ball broker traffic; hubs agree without copying state | Every process must run the same engine and match settings |
| Raw WebSocket instead of socket.io           | Matches the required `/ws` contract exactly                  | Reconnect, catch-up and heartbeat are our own code        |
| Template first, model rewrite after          | Nothing waits on an LLM; fewer calls                         | A model line can arrive some seconds after its ball       |
| Rate limits and leaderboard cache in memory  | No Redis commands                                            | They reset on restart and assume one API instance         |
| Balls replayed from the engine, also stored  | Replay needs no query and works for any `since`              | Stored balls lag play by up to an over                    |
| Free hosting                                 | No cost                                                      | Small instances and tight model quotas                    |

## Where it would grow next

Hubs hold no state that must be copied, so live fan-out is the easy part to scale. The first limits are the free
tiers: the Worker's daily request allowance, then the single API instance, whose rate limits and caches would move to
Redis, then the two small hubs.

## Decision index

Numbers match the references in code comments.

| #          | Decision                                                                             |
| ---------- | ------------------------------------------------------------------------------------ |
| 4, 8, 74   | Node 26; API and hubs on Render in Singapore, next to the database and Redis         |
| 12, 50, 52 | `demo` plus two matches; wides and no-balls with free hits; `demo` cannot be stalled |
| 13         | Each hub computes every ball; Redis carries only what cannot be derived              |
| 15         | Watching is public; predicting, chatting and Ask need an account                     |
| 18, 19, 46 | Lazy innings summaries; a chain of models with separate budgets                      |
| 21, 55     | 10 and 3 point scoring; a pick can change until the over locks                       |
| 22, 45     | Two-stage moderation and automatic slow mode                                         |
| 26, 33, 37 | Latency histograms, `/status`, `/metrics` and optional Redis usage                   |
| 28, 29     | On-device retention and read-only offline mode                                       |
| 30, 66–68  | Web Push from the API only, with folding to prevent spam                             |
| 31         | On-device speech recognition with a Whisper fallback                                 |
| 35         | Balls stored an over at a time                                                       |
| 38         | k6 load test across the hubs                                                         |
| 47         | A Cloudflare Worker as the single public address                                     |
| 59, 61     | Signup, Ask and socket limits without a CAPTCHA, so scripted tests still work        |
| 63         | A fake LLM provider in tests; real calls only on request                             |
| 65         | A smoke test for deployments                                                         |
| 70         | Capped replay responses; clients discard their copy if a match's `epochId` changes   |
