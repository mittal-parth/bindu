# syntax=docker/dockerfile:1
FROM node:24.22.3-bookworm-slim AS workspace
WORKDIR /app
RUN npm install --global pnpm@11.25.0
COPY --chown=node:node . .
RUN chown node:node /app
USER node
RUN pnpm install --frozen-lockfile

FROM workspace AS api
EXPOSE 3001
CMD ["sh", "-c", "node deploy/validate-env.mjs api && exec pnpm --filter @bindu/api dev"]

FROM workspace AS web
RUN pnpm --filter @bindu/web build
ENV NODE_ENV=production
EXPOSE 3000
CMD ["sh", "-c", "node deploy/validate-env.mjs web && exec pnpm --filter @bindu/web start --hostname 0.0.0.0"]
