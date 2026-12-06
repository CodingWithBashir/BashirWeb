# syntax=docker/dockerfile:1.7
# BashirWeb hosted server image: HTTP API + workers + headless Chromium.
#
#   docker build -f docker/Dockerfile -t bashirweb .
#   docker run --rm -p 7070:7070 -e BASHIRWEB_SERVER_TOKENS="$(openssl rand -hex 24)" -v bashirweb-data:/data bashirweb
#
# The server refuses to listen on 0.0.0.0 without BASHIRWEB_SERVER_TOKENS.

# 22.16+ (or 24+) is required: earlier node:sqlite builds have no FTS5.
ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-bookworm-slim AS build
WORKDIR /src
# npm rather than corepack: older Node 22 images ship a corepack whose signing keys are outdated.
RUN npm install -g pnpm@9.15.9
# Install dependencies first for better layer caching.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY packages/security/package.json packages/security/
COPY packages/storage/package.json packages/storage/
COPY packages/extraction/package.json packages/extraction/
COPY packages/browser/package.json packages/browser/
COPY packages/search/package.json packages/search/
COPY packages/workflow/package.json packages/workflow/
COPY packages/agent/package.json packages/agent/
COPY packages/server/package.json packages/server/
COPY packages/computer/package.json packages/computer/
COPY packages/testing/package.json packages/testing/
COPY packages/bashirweb/package.json packages/bashirweb/
COPY apps/dashboard/package.json apps/dashboard/
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY tsconfig.base.json tsconfig.build.json ./
COPY packages ./packages
COPY apps ./apps
# Builds the packages and the dashboard (into packages/bashirweb/dist/dashboard, served at /).
RUN pnpm build \
 && pnpm --filter bashirweb deploy --prod /out

FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    BASHIRWEB_DATA_DIR=/data \
    BASHIRWEB_SERVER_HOST=0.0.0.0 \
    BASHIRWEB_SERVER_PORT=7070 \
    BASHIRWEB_LOG_FORMAT=json \
    BASHIRWEB_LOG_LEVEL=info
WORKDIR /app
COPY --from=build /out /app
# Chromium and its system libraries via the bundled Playwright installer (`bashirweb browser install`).
RUN node /app/dist/cli/main.js browser install --with-deps chromium \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --system bashirweb && useradd --system --gid bashirweb --home /app bashirweb \
 && mkdir -p /data && chown -R bashirweb:bashirweb /data
USER bashirweb
VOLUME ["/data"]
EXPOSE 7070
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.BASHIRWEB_SERVER_PORT||7070)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["node", "/app/dist/cli/main.js"]
CMD ["server", "start"]
