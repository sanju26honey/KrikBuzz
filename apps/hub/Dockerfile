# The hubs run in a container: uWebSockets.js needs glibc 2.38 and Render's native Node runtime is Debian 12
# (2.36). Built from the repository root.
FROM node:26-trixie AS build
WORKDIR /app
RUN npm install --global pnpm@12.16.1
COPY . .
# `krikbuzz` is the root, where TypeScript lives. Its `prepare` script needs a git checkout, so no scripts.
RUN pnpm install --frozen-lockfile --prod=false --ignore-scripts --filter krikbuzz --filter "@krikbuzz/hub..." \
  && pnpm --filter "@krikbuzz/hub..." run build

FROM node:26-trixie-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app .
USER node
CMD ["node", "apps/hub/dist/main.js"]
