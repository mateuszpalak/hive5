# Hive5 server image: Fastify API + built web UI + claude CLI + git + the hive5-core daemon.
# Build from the repo root: docker compose build hive-server
#
# Processes at runtime (docker/hive-entrypoint.sh, PID 1 = tini):
#   hive5-core daemon root, empty environment, drops every agent session to its own uid
#   hive-server       node user; restarted on exit while the daemon (and agent sessions) keep running

# ---- hive-core (Rust) ------------------------------------------------------------------------
FROM rust:1-bookworm AS core
WORKDIR /src
COPY crates/hive-core crates/hive-core
# (no BuildKit cache mounts: the classic builder of `docker compose build` must work too)
# `hive5-core` is the command; `hive-core` stays as a backward-compatible alias (symlink)
RUN cargo build --release --locked --manifest-path crates/hive-core/Cargo.toml --bin hive5-core \
  && install -m 0755 crates/hive-core/target/release/hive5-core /usr/local/bin/hive5-core \
  && ln -sf hive5-core /usr/local/bin/hive-core \
  && /usr/local/bin/hive5-core --version && /usr/local/bin/hive-core --version \
  && rm -rf crates/hive-core/target /usr/local/cargo/registry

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
# bubblewrap: optional per-session sandbox (used when user namespaces work in the container)
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates openssh-client tini bubblewrap \
  && rm -rf /var/lib/apt/lists/*
# Claude Code CLI (agents run through the Agent SDK + per-user CLAUDE_CONFIG_DIR)
RUN npm install -g @anthropic-ai/claude-code --no-audit --no-fund && npm cache clean --force
# Codex CLI (PLQ-427, Apache-2.0): Codex agents run through `codex app-server` with a per-user
# CODEX_HOME. Build with --build-arg HIVE_CODEX=0 to leave it out (Codex then reports a missing CLI).
ARG HIVE_CODEX=1
RUN if [ "$HIVE_CODEX" = "1" ]; then npm install -g @openai/codex --no-audit --no-fund && npm cache clean --force; fi
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3560 HIVE_DATA_DIR=/data HIVE_WEB_DIST=/app/apps/web/dist
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY package.json tsconfig.base.json preview-features.json ./
COPY packages packages
COPY apps/server apps/server
COPY plugins plugins
COPY catalog catalog
COPY --from=build /app/apps/web/dist apps/web/dist
COPY --from=core /usr/local/bin/hive5-core /usr/local/bin/hive5-core
RUN ln -sf hive5-core /usr/local/bin/hive-core
COPY docker/hive-entrypoint.sh /usr/local/bin/hive-entrypoint
RUN chmod 0755 /usr/local/bin/hive-entrypoint && mkdir -p /data && chown -R node:node /data
# starts as root only to run the daemon; hive-server itself runs as `node` (setpriv)
ENV HIVE_CORE_STATE_DIR=/data/core HIVE_CORE_SOCKET=/run/hive-core/hive-core.sock HIVE_AGENT_RUNTIME=auto
VOLUME ["/data"]
EXPOSE 3560
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:3560/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/hive-entrypoint"]
CMD ["node", "apps/server/src/main.ts"]
