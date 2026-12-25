# Local infrastructure

Redis and Postgres run as containers on the **devbox** (the second Windows machine on the LAN), driven from the
dev PC over SSH (ARCHITECTURE decision 73). The dev PC needs only the Docker CLI, not Docker Desktop.

## One-time devbox setup

1. Windows OpenSSH Server on; Docker Desktop running under the same user you SSH in as.
2. Fixed address for the devbox (hostname or DHCP reservation).
3. Firewall: allow inbound 5432 and 6379 on the **Private** profile only.

## One-time dev PC setup

```sh
docker context create devbox --docker host=ssh://<user>@<devbox>
docker context use devbox
cp infra/.env.example infra/.env          # then set real passwords
cp packages/db/.env.example packages/db/.env   # then point DATABASE_URL at the devbox
```

## Daily use

```sh
pnpm infra:up      # starts both containers on the devbox
pnpm build         # the migrate CLI runs from packages/db/dist
pnpm db:migrate
pnpm infra:down
```

Redis URL for later milestones: `redis://:<password>@<devbox>:6379`.

**Fallback** if the SSH context misbehaves on Windows: copy `docker-compose.yml` and `.env` to the devbox, run
`docker compose up -d` there by hand, and keep pointing the `.env` files at the devbox.

CI does not use this file: GitHub Actions starts Postgres and Redis as service containers.
