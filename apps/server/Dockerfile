# Hive server image: Fastify API + built web UI + claude CLI + git.
# Build from the repo root: docker compose build hive-server

# ---- build: install all deps, build the web UI ---------------------------------------------
FROM node:26-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/plugin-sdk/package.json packages/plugin-sdk/
COPY packages/hive-core-client/package.json packages/hive-core-client/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/desktop/package.json apps/desktop/
RUN npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/web apps/web
RUN npm run build -w @hive/web

# ---- runtime deps only ---------------------------------------------------------------------
FROM node:26-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/plugin-sdk/package.json packages/plugin-sdk/
COPY packages/hive-core-client/package.json packages/hive-core-client/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/desktop/package.json apps/desktop/
RUN npm ci --omit=dev --no-audit --no-fund -w @hive/server -w @hive/contracts -w @hive/plugin-sdk -w @hive/hive-core-client --include-workspace-root

# ---- runtime -------------------------------------------------------------------------------
FROM node:26-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates openssh-client tini \
  && rm -rf /var/lib/apt/lists/*
# Claude Code CLI (agents run through the Agent SDK + per-user CLAUDE_CONFIG_DIR)
RUN npm install -g @anthropic-ai/claude-code --no-audit --no-fund && npm cache clean --force
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3560 HIVE_DATA_DIR=/data HIVE_WEB_DIST=/app/apps/web/dist
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY package.json tsconfig.base.json ./
COPY packages packages
COPY apps/server apps/server
COPY plugins plugins
COPY catalog catalog
COPY --from=build /app/apps/web/dist apps/web/dist
RUN mkdir -p /data && chown -R node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3560
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:3560/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "apps/server/src/main.ts"]
