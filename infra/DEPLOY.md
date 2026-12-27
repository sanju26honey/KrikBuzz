# Deploying (milestone 10)

| Piece                           | Host                              | Defined in                           |
| ------------------------------- | --------------------------------- | ------------------------------------ |
| API, 2 hubs                     | Render free, Singapore            | `render.yaml`, `apps/hub/Dockerfile` |
| Web app                         | Vercel Hobby                      | `apps/web/vercel.json`               |
| Public address for API and hubs | Cloudflare Worker                 | `apps/router/wrangler.toml`          |
| Database                        | Supabase free Postgres, Singapore | migrations run when the API starts   |
| Redis                           | Upstash free, Singapore           |                                      |

Render free allows 750 hours a month across services; three services awake all week use 504. **Suspend them
until the hackathon week.**

## 1. Data stores and keys

- **Supabase:** create a project in Singapore. Copy the **session pooler** connection string (port 5432); the
  direct one is IPv6 only and the transaction pooler (6543) cannot hold the migration lock.
- **Upstash:** create a Redis database in Singapore and copy its `rediss://` URL.
- **Groq and Gemini:** an API key each (optional; without them the text comes from templates). Check the real
  limits and set `GROQ_RPM` / `GROQ_RPD` / `GEMINI_RPM` / `GEMINI_RPD` on the API if they differ from 10 / 100.
- **Web Push:** `pnpm --filter @krikbuzz/api exec web-push generate-vapid-keys`. `VAPID_SUBJECT` is
  `mailto:` your address.

## 2. Render

New → Blueprint → this repository. It reads `render.yaml` and asks for the values marked `sync: false`.
`REDIS_URL` must be the same on all three. Leave `WEB_ORIGIN` blank until step 4. `ADMIN_EMAIL` and
`ADMIN_PASSWORD` (12 characters or more) go together.

If a service name is taken, Render adds a suffix to its address: put the real addresses in `HUB_URLS` (API) and
in `apps/router/wrangler.toml`.

## 3. Cloudflare Worker

In the GitHub repository settings, Secrets and variables → Actions:

- Secrets: `CLOUDFLARE_API_TOKEN` (the "Edit Cloudflare Workers" template), `CLOUDFLARE_ACCOUNT_ID`, and
  `EDGE_KEY` (copy it from the Render environment group `krikbuzz-edge`).
- Variable: `DEPLOY_ROUTER` = `true`.

Then Actions → Deploy router → Run workflow. It prints the address, `https://krikbuzz.<account>.workers.dev`.

## 4. Vercel

Import the repository with **Root Directory** `apps/web` and set, for Production:

- `NEXT_PUBLIC_API_URL` = `https://krikbuzz.<account>.workers.dev`
- `NEXT_PUBLIC_WS_URL` = `wss://krikbuzz.<account>.workers.dev`

Deploy, then put the Vercel address in `WEB_ORIGIN` on all three Render services and redeploy them.

## 5. Check it

```sh
node scripts/smoke.mjs https://krikbuzz.<account>.workers.dev
```

Then open the web app on a phone: score moving, sign up, predict, chat, Ask, alerts, `/status`.

Load test (decision 38), with `LOADTEST_KEY` from `krikbuzz-edge`:

```sh
k6 run -e WS_URLS=wss://krikbuzz.<account>.workers.dev -e LOADTEST_KEY=... infra/k6/ws-load.js
```

## 6. Judging week

- Resume the three services.
- Have a free pinger (UptimeRobot, cron-job.org) call each service's own address every 5 to 10 minutes:
  `/api/health` on the API, `/health` on each hub.
- Leave `MATCH_EPOCH_MS` alone once fans have signed up: edition ids do not change with it, so old picks and
  points would attach to the new matches. `since=0` already returns the newest 5,000 balls.
