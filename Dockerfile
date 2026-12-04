# syntax=docker/dockerfile:1
#
# Production image: one Node process serves the Colyseus websocket + matchmaking + /health +
# /leaderboard/* AND (once app.ts has the `staticDir` option, see docs/deploy.md) the built
# client from client/dist, all on $PORT.
#
#   docker build -t drift-racer .
#   docker run -p 2567:2567 -v racer-data:/data drift-racer
#
# The server runs TypeScript directly through tsx (a runtime dependency of @racer/server),
# so there is no server compile step.

ARG NODE_VERSION=22

# ---------- build: install everything, build the client ----------
FROM node:${NODE_VERSION}-slim AS build
WORKDIR /app

# Manifests first so the npm layer is cached until dependencies change.
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY client/package.json client/
COPY server/package.json server/
RUN npm ci --no-audit --no-fund

COPY shared shared
COPY client client
COPY server server

# Empty VITE_SERVER_URL => the client connects to the origin that served it.
ENV VITE_SERVER_URL=""
RUN npm run build -w client

# ---------- runtime: production deps only ----------
FROM node:${NODE_VERSION}-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PORT=2567 \
    LEADERBOARD_DB=/data/leaderboard.sqlite \
    STATIC_DIR=/app/client/dist

COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY client/package.json client/
COPY server/package.json server/
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# Server source + what it imports: the shared sim/protocol (client/src/net is tiny and kept in
# case anything server-side still imports it).
COPY shared shared
COPY server/src server/src
COPY server/tsconfig.json server/
COPY client/src/net client/src/net
COPY --from=build /app/client/dist client/dist

# SQLite leaderboard lives on a mounted volume (Fly: [mounts] in fly.toml).
# Runs as root because Fly volumes are mounted root-owned.
RUN mkdir -p /data
VOLUME ["/data"]

EXPOSE 2567
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||2567)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

# cwd must be server/ so tsx picks up server/tsconfig.json (decorator settings for @colyseus/schema).
WORKDIR /app/server
CMD ["node", "--import", "tsx", "src/index.ts"]
