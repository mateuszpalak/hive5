# Hive5 server image: Fastify API + built web UI + git. Agents run on people's devices, never here (D146).
# Build from the repo root: docker compose build hive-server
#
# Processes at runtime (docker/hive-entrypoint.sh, PID 1 = tini): hive-server as the node user,
# restarted when it exits.

# ---- build: install the web UI's deps, build it ----------------------------------------------
FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/plugin-sdk/package.json packages/plugin-sdk/
COPY packages/hive5-core-client/package.json packages/hive5-core-client/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/desktop/package.json apps/desktop/
RUN npm ci --no-audit --no-fund -w @hive/web -w @hive/contracts -w @hive/plugin-sdk --include-workspace-root
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/web apps/web
RUN npm run build -w @hive/web

# ---- runtime deps only ---------------------------------------------------------------------
FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS deps
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/plugin-sdk/package.json packages/plugin-sdk/
COPY packages/hive5-core-client/package.json packages/hive5-core-client/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/desktop/package.json apps/desktop/
RUN npm ci --omit=dev --no-audit --no-fund -w @hive/server -w @hive/contracts -w @hive/plugin-sdk --include-workspace-root

# ---- runtime -------------------------------------------------------------------------------
FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates openssh-client tini \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3560 HIVE_DATA_DIR=/data HIVE_WEB_DIST=/app/apps/web/dist
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY package.json tsconfig.base.json preview-features.json ./
COPY packages packages
COPY apps/server apps/server
COPY plugins plugins
COPY catalog catalog
COPY --from=build /app/apps/web/dist apps/web/dist
COPY docker/hive-entrypoint.sh /usr/local/bin/hive-entrypoint
RUN chmod 0755 /usr/local/bin/hive-entrypoint && mkdir -p /data && chown -R node:node /data
# starts as root only to prepare /data and the secrets file; hive-server itself runs as `node` (setpriv)
VOLUME ["/data"]
EXPOSE 3560
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:3560/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/hive-entrypoint"]
CMD ["node", "apps/server/src/main.ts"]
