# Deploying Golden Hour Racer (Fly.io)

One small VM runs everything: a single Node process serves the built client, the Colyseus
websocket (rooms, matchmaking), `/health` and `/leaderboard/<trackId>`, all on one port. The
SQLite leaderboard lives on a 1 GB Fly volume mounted at `/data`.

```
browser --https/wss--> Fly edge (443) --> machine :2567  node server/src/index.ts
                                                   |-- /            client/dist (static)
                                                   |-- /matchmake/* + websocket (Colyseus)
                                                   |-- /health, /leaderboard/:id
                                                   '-- /data/leaderboard.sqlite (volume)
```

Files involved: `Dockerfile`, `.dockerignore`, `fly.toml` (and optional `render.yaml`).

## 0. One-time code change (static serving + same-origin client)

At the time of writing, `server/src/app.ts` does **not** serve static files, and the online
screens' `serverUrl()` (in `client/src/ui/screens/online-util.ts`) falls back to
`<page host>:2567`, which is not reachable on Fly (only 80/443 are public). Apply this patch
once with `git apply docs/deploy.patch` (same content as the block below; if the files have
moved on since, apply the hunks by hand):

- `app.ts`: new `staticDir` option; any GET/HEAD that is not `/health`, `/leaderboard/*` or
  Colyseus' `/matchmake/*` is served from that directory (path-traversal safe, hashed
  `/assets/*` cached forever, extension-less paths fall back to `index.html`, missing files 404).
- `index.ts`: reads `STATIC_DIR` (the Dockerfile and fly.toml set it to `/app/client/dist`).
- `online-util.ts`: in a production build with no `VITE_SERVER_URL`, connect to the page's own
  origin (`wss://<host>`); dev still uses `<host>:2567`.

Without the patch the image still runs and the websocket/leaderboard work, but `/` returns 404 and
you must host the client somewhere else (see "Hosting the client elsewhere").

```diff
diff --git a/client/src/ui/screens/online-util.ts b/client/src/ui/screens/online-util.ts
index 2fd3dad..ff37314 100644
--- a/client/src/ui/screens/online-util.ts
+++ b/client/src/ui/screens/online-util.ts
@@ -11,7 +11,10 @@ const set = (k: string, v: string): void => { try { localStorage.setItem(k, v);
 export function serverUrl(): string {
   const env = import.meta.env.VITE_SERVER_URL as string | undefined;
   if (env) return env.replace(/\/+$/, '');
-  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.hostname}:${DEFAULT_PORT}`;
+  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
+  // Production build served by the game server itself (Docker/Fly): same origin, no port juggling.
+  if (import.meta.env.PROD) return `${proto}://${location.host}`;
+  return `${proto}://${location.hostname}:${DEFAULT_PORT}`;
 }
 
 /** ws://host:port -> http://host:port (wss -> https). */
diff --git a/server/src/app.ts b/server/src/app.ts
index 9bb9a89..6399116 100644
--- a/server/src/app.ts
+++ b/server/src/app.ts
@@ -1,5 +1,7 @@
 import http from 'node:http';
+import { createReadStream, statSync } from 'node:fs';
 import type { AddressInfo } from 'node:net';
+import { extname, resolve, sep } from 'node:path';
 import { Server, matchMaker } from '@colyseus/core';
 import { WebSocketTransport } from '@colyseus/ws-transport';
 import { ROOM_NAME } from '@racer/shared';
@@ -17,6 +19,8 @@ export interface StartOptions {
   /** Allowed browser origins for CORS. Default: Vite dev server on localhost/127.0.0.1:5173 plus `CORS_ORIGINS` env. */
   corsOrigins?: string[];
   room?: Partial<Omit<RaceRoomConfig, 'catalog' | 'leaderboard'>>;
+  /** Serve the built client (e.g. client/dist) from this directory on every non-API GET. Off when unset. */
+  staticDir?: string;
   /** Install SIGINT/SIGTERM handlers (production entry point only). */
   handleSignals?: boolean;
 }
@@ -29,12 +33,43 @@ export interface RunningServer {
   close(): Promise<void>;
 }
 
+const MIME: Record<string, string> = {
+  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
+  '.json': 'application/json', '.glb': 'model/gltf-binary', '.png': 'image/png', '.jpg': 'image/jpeg',
+  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webp': 'image/webp', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
+};
+
+/** Serves a file from `root` (SPA fallback to index.html). Returns false if nothing was served. */
+function serveStatic(root: string, pathname: string, req: http.IncomingMessage, res: http.ServerResponse): boolean {
+  let rel: string;
+  try { rel = decodeURIComponent(pathname); } catch { return false; }
+  let file = resolve(root, '.' + (rel.endsWith('/') ? rel + 'index.html' : rel));
+  if (file !== root && !file.startsWith(root + sep)) return false; // path traversal
+  let st = statSync(file, { throwIfNoEntry: false });
+  if (!st?.isFile()) {
+    if (extname(rel)) return false; // missing asset -> 404, not index.html
+    file = resolve(root, 'index.html');
+    st = statSync(file, { throwIfNoEntry: false });
+    if (!st?.isFile()) return false;
+  }
+  const hashed = file.startsWith(resolve(root, 'assets') + sep);
+  res.writeHead(200, {
+    'Content-Type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
+    'Content-Length': st.size,
+    'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
+  });
+  if (req.method === 'HEAD') res.end();
+  else createReadStream(file).pipe(res);
+  return true;
+}
+
 export const DEFAULT_CORS_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];
 
 export async function startServer(opts: StartOptions = {}): Promise<RunningServer> {
   const catalog = opts.catalog ?? genericCatalog();
   const leaderboard = new Leaderboard(opts.dbPath === undefined ? ':memory:' : opts.dbPath);
   const origins = new Set(opts.corsOrigins ?? DEFAULT_CORS_ORIGINS);
+  const staticRoot = opts.staticDir ? resolve(opts.staticDir) : null;
 
   const corsHeaders = (req: http.IncomingMessage): Record<string, string> => {
     const origin = req.headers.origin;
@@ -58,12 +93,13 @@ export async function startServer(opts: StartOptions = {}): Promise<RunningServe
       res.end(JSON.stringify(body));
     };
     if (req.method === 'OPTIONS') { res.writeHead(204, corsHeaders(req)); res.end(); return; }
-    if (req.method !== 'GET') return send(405, { error: 'method not allowed' });
+    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, { error: 'method not allowed' });
     if (url.pathname === '/health') {
       return send(200, { ok: true, uptimeS: Math.round(process.uptime()), persistent: leaderboard.persistent });
     }
     const lb = /^\/leaderboard\/([a-z0-9-]{1,32})$/.exec(url.pathname);
     if (lb) return send(200, { trackId: lb[1], entries: leaderboard.top(lb[1], LEADERBOARD_LIMIT) });
+    if (staticRoot && serveStatic(staticRoot, url.pathname, req, res)) return;
     send(404, { error: 'not found' });
   });
 
diff --git a/server/src/index.ts b/server/src/index.ts
index 51c962a..4216076 100644
--- a/server/src/index.ts
+++ b/server/src/index.ts
@@ -7,6 +7,7 @@ import { defaultCatalog } from './sharedTracks';
 const here = dirname(fileURLToPath(import.meta.url));
 const port = Number(process.env.PORT ?? DEFAULT_PORT);
 const dbPath = process.env.LEADERBOARD_DB ?? resolve(here, '../data/leaderboard.sqlite');
+const staticDir = process.env.STATIC_DIR || undefined;
 const extraOrigins = (process.env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
 
 const server = await startServer({
@@ -14,7 +15,8 @@ const server = await startServer({
   dbPath,
   catalog: defaultCatalog(),
   corsOrigins: [...DEFAULT_CORS_ORIGINS, ...extraOrigins],
+  staticDir,
   handleSignals: true,
   room: { log: true },
 });
-console.log(`[server] listening on ${server.url} (ws + http), leaderboard ${server.leaderboard.persistent ? dbPath : 'memory-only'}`);
+console.log(`[server] listening on ${server.url} (ws + http), leaderboard ${server.leaderboard.persistent ? dbPath : 'memory-only'}${staticDir ? `, static ${staticDir}` : ''}`);
```

Verified locally: server typecheck clean, server test suite passes, `/` + `/assets/*` +
`/models/*.glb` served with correct types, `/x.js` 404, `/../package.json` 404, a colyseus.js
client joins a room over the same port.

## 1. Install flyctl and log in

```sh
curl -L https://fly.io/install.sh | sh      # macOS: brew install flyctl
fly auth signup                             # or: fly auth login
```

A credit card is required on the account even if you stay within the free allowance.

## 2. Create the app (without deploying)

Pick a globally unique name and put it in `fly.toml` (`app = '...'`), replacing
`drift-racer-CHANGE-ME`. Then:

```sh
fly launch --no-deploy --copy-config --name <your-app-name> --region lhr
```

Answer "no" if it offers to create Postgres/Redis/Tigris; it should keep the existing
`fly.toml`. (Alternatively `fly apps create <your-app-name>`.)

## 3. Create the leaderboard volume

```sh
fly volumes create leaderboard --size 1 --region lhr
```

The name must match `[mounts] source = 'leaderboard'`. A volume belongs to one machine in one
region, which is exactly what we want: **run one machine only**. Rooms live in memory, so a
second machine would split players into two worlds and two leaderboards.

## 4. Deploy

```sh
fly deploy
fly scale count 1          # make sure there is exactly one machine
fly status
curl https://<your-app-name>.fly.dev/health   # {"ok":true,...,"persistent":true}
```

Open `https://<your-app-name>.fly.dev`, create a room, and send friends the invite link / room
code. `persistent: true` in `/health` means the SQLite file on the volume is in use.

Useful afterwards:

```sh
fly logs                    # room join/leave/finish lines
fly ssh console             # shell in the machine; ls -la /data
fly deploy                  # redeploy after every change (rooms in progress are dropped)
fly volumes snapshots list <volume-id>   # Fly snapshots volumes daily
```

Deploys restart the machine, which ends any race in progress: deploy when nobody is playing.

## What the config does

- `fly.toml`: app `drift-racer-CHANGE-ME`, region `lhr`, one `shared-cpu-1x` machine with
  512 MB, `auto_stop_machines = 'off'` + `min_machines_running = 1` (a stopped machine would
  drop live rooms), volume `leaderboard` at `/data`, HTTPS forced, websockets go through the
  normal `http_service` on internal port 2567, health check `GET /health`, concurrency counted in
  connections.
- `Dockerfile` (multi-stage, `node:22-slim`): stage 1 `npm ci` + `npm run build -w client` with
  `VITE_SERVER_URL=""`; stage 2 `npm ci --omit=dev`, copies `shared/`, `server/src`, `client/dist`,
  runs `node --import tsx src/index.ts` from `/app/server` (so tsx picks up `server/tsconfig.json`,
  needed for the `@colyseus/schema` decorators). Env: `PORT=2567`,
  `LEADERBOARD_DB=/data/leaderboard.sqlite`, `STATIC_DIR=/app/client/dist`. Docker
  `HEALTHCHECK` hits `/health`. Node 22's built-in `node:sqlite` is used, no native modules.

Run the image locally (needs Docker):

```sh
docker build -t drift-racer .
docker run --rm -p 2567:2567 -v racer-data:/data drift-racer
open http://localhost:2567
```

Same thing without Docker:

```sh
npm ci
npm run build                       # client -> client/dist
cd server && PORT=2567 STATIC_DIR=../client/dist LEADERBOARD_DB=./data/leaderboard.sqlite \
  NODE_ENV=production node --import tsx src/index.ts
```

## Costs (check https://fly.io/docs/about/pricing/ for current numbers)

Roughly, at the time of writing:

- `shared-cpu-1x` 512 MB running 24/7: about US$3-4 / month.
- 1 GB volume: about US$0.15 / month (+ snapshot storage, a few cents).
- Bandwidth: first ~100 GB/month out of North America/Europe is cheap or free; a race costs a few
  MB per player (the 1.5 MB client download dominates).
- Dedicated IPv4 is not needed (shared IPv4 + IPv6 is free). If `fly launch` allocates a
  dedicated IPv4, release it: `fly ips list`, `fly ips release <ip>`, then `fly ips allocate-v4 --shared`.

So expect **about US$4/month**. To pause spending: `fly scale count 0` (keeps the volume) and
`fly scale count 1` to bring it back. `fly apps destroy <name>` removes everything, volume included.

Render (`render.yaml`) is an alternative: persistent disks need a paid instance (Starter, about
US$7/month). Render injects its own `PORT`, which the server honours.

## Pointing a hosted client at the server

The client picks its server URL at **build time** from `VITE_SERVER_URL`:

| Where the client is hosted | Build with | Server needs |
| --- | --- | --- |
| Served by the same Fly app (default) | nothing (`VITE_SERVER_URL` empty) | the patch above |
| GitHub Pages / Netlify / itch.io / etc. | `VITE_SERVER_URL=wss://<app>.fly.dev npm run build` | `CORS_ORIGINS` = that site's origin |
| claude.ai artifact | `VITE_SERVER_URL=wss://<app>.fly.dev node tools/build-artifact.mjs out/` | `CORS_ORIGINS` incl. the artifact origin |
| Local dev (`npm run dev:all`) | nothing | nothing (localhost:5173 is allowed by default) |

`CORS_ORIGINS` is a comma-separated list of exact origins (scheme + host + port, no path), e.g.

```sh
fly secrets set CORS_ORIGINS="https://you.github.io,https://example.netlify.app"
```

(or put it in `[env]` in `fly.toml`). It only affects the HTTP matchmaking/leaderboard calls; the
websocket itself is not origin-checked. Use `wss://` (not `ws://`) for any page served over HTTPS.
For the artifact, find its origin in the browser devtools console (`location.origin`) and add it;
some sandboxed iframes report origin `null`, in which case add `null` or `*` to `CORS_ORIGINS`
(`*` allows any site to use your server, which is fine for a hobby game).

## Troubleshooting

- `/health` shows `"persistent": false`: the volume is not mounted or `/data` is not writable;
  check `fly volumes list` (same region as the machine) and `[mounts]`.
- Browser console `WebSocket connection to 'wss://...:2567' failed`: the client was built without
  the same-origin patch and without `VITE_SERVER_URL`; see step 0.
- Matchmaking `CORS` error from a hosted client: add that page's origin to `CORS_ORIGINS`.
- Machine keeps restarting: `fly logs`; health check grace is 20 s.
