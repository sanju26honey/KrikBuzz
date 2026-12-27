# Local infrastructure

`docker-compose.yml` runs Postgres and Redis for development. CI starts its own as GitHub Actions service containers.

```sh
cp infra/.env.example infra/.env   # then set real passwords
pnpm infra:up                      # starts both containers
pnpm infra:down
```

The API applies database migrations when it starts. To run them alone, copy `packages/db/.env.example` to
`packages/db/.env`, then `pnpm build` and `pnpm db:migrate`.
