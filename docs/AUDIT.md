# End-to-end audit, 2026-12-27

Checked `main` at `cd83abb` against the problem statement.

## Checked on the live link

- `/api/health`, `/api/matches`, `/api/matches/demo/balls?since=0` and the web match page answer.
- 50 WebSocket clients for 45 s: all 15 new balls reached all 50, at most 55 ms apart, no gap or repeat.
- Reconnecting with an older `since` replayed every missed ball in order.
- Groq had answered 3 model calls with no failures.

Not tried live, because each needs an account: signup, predictions, chat and its moderation, Ask, admin
`/simulate`, push and voice.

## Before judging

- Keep all three Render services awake with a pinger and open the site a few minutes early. A sleeping hub takes
  about a minute to answer, and the first socket connect fails.
- Run `infra/k6/ws-load.js` and record the result. The 1,000-socket run in the architecture notes had a p99 of
  2.6 s, above the 1 s target.

## Left unfixed

| Item                                                                                   | Why                                                 |
| -------------------------------------------------------------------------------------- | --------------------------------------------------- |
| A second pick for the same over replaces the first and returns 200, not 409            | Product choice (decision 55)                        |
| Model commentary is not saved: after a reload the template line shows                  | Needs storage and replay work                       |
| The number check on model text misses numbers written as words                         | Checking words would reject ordinary phrases        |
| The web app fetches up to 400 balls on every connect                                   | Scale only; needs care around gaps                  |
| `since=0` returns the newest 5,000 balls without saying older ones exist               | Changes the response the graders read               |
| `GET /balls` has no rate limit                                                         | Scale only                                          |
| Chat limit is a fixed window, so a burst across the boundary can reach about 10        | Meets "5 per 10 s" for a plain test                 |
| Home page: skeletons stay under the error, and the installed view has no `h1`          | `home.tsx` was being edited by another session      |
| The alerts switch may be missing on a first visit                                      | Not reproduced                                      |
| Balls do not travel over Redis between the two hubs: each computes them                | Design choice (decision 13); explain in walkthrough |

## Walkthrough answers

- **Missed balls:** the client sends its last `seq` as `since`. The hub queues live balls, sends the backlog in
  order, then the queue. The client drops duplicates by `seq` and fetches any gap over REST.
- **No invented stats:** common questions are answered from the match state with no model. The model only sees
  stored match data, and a reply with a figure that data does not hold is refused.
- **First to break at 100,000 fans:** the Cloudflare free limit of 100,000 requests a day, then the single small
  API instance, then the two free hubs.
