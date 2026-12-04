# Golden Hour Racer

A small low-poly arcade racer in the browser: drift through sunset-lit tracks (Cliffside Run,
Palm Harbour, Ridge Rally), chain drift boosts, hop over obstacles, beat your ghost, and race
friends online in rooms of up to 8 with a shared leaderboard.

- **Client**: TypeScript + three.js, bundled with Vite.
- **Server**: Node + Colyseus. It is authoritative for race state and lap times and reuses the
  same simulation code as the client. Cars do not collide with each other (v1).
- **Leaderboard**: SQLite via Node 22's built-in `node:sqlite` (no native modules).
- **Models**: generated procedurally by Blender Python scripts into `client/public/models/*.glb`.

## Controls

| Action | Keys |
| --- | --- |
| Throttle / brake-reverse | W / S or Up / Down |
| Steer | A / D or Left / Right |
| Drift | Shift (hold) |
| Jump | Space |
| Restart | R |
| Pause / back | Esc |

Menus work with the arrow keys, Enter and Esc, or the mouse/touch.

## Quick start

Requires Node 22.5+ (for `node:sqlite`) and npm 10.

```sh
npm install
npm run dev:all      # server on :2567 + Vite client on :5173, in one terminal
```

Open http://localhost:5173. Other devices on your LAN can open `http://<your-ip>:5173`; the dev
client connects to `<same host>:2567`.

Single pieces:

```sh
npm run dev          # client only (single player works without a server)
npm run server       # server only (tsx, no watch)
npm run dev -w server   # server with watch/reload
```

## Scripts (root)

| Script | What it does |
| --- | --- |
| `npm run dev:all` | server (`tsx watch`) + client (`vite`) together via `concurrently` |
| `npm run dev` | client dev server only |
| `npm run build` | typecheck + production build of the client into `client/dist` |
| `npm start` | production server (`PORT`, `LEADERBOARD_DB`, `CORS_ORIGINS`, `STATIC_DIR` env) |
| `npm test` | shared simulation tests (vitest) |
| `npm run test:all` | shared + server tests (server tests start real Colyseus servers on random ports) |
| `npm run typecheck` | `tsc --noEmit` for shared and client |
| `npm run build:artifact -- <outDir>` | self-contained build for a claude.ai artifact (see below) |

Server environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `2567` | HTTP + websocket port |
| `LEADERBOARD_DB` | `server/data/leaderboard.sqlite` | SQLite file (`:memory:` for none) |
| `CORS_ORIGINS` | (empty) | extra allowed browser origins, comma-separated; `localhost:5173` is always allowed |
| `STATIC_DIR` | (unset) | serve the built client from this dir (needs the patch in `docs/deploy.md`) |

Client build-time variable: `VITE_SERVER_URL` (e.g. `wss://my-app.fly.dev`) to point a hosted
client at a server on another host.

## Project layout

```
shared/          @racer/shared: deterministic car simulation, tracks, ghosts, net protocol (used by both sides)
client/          @racer/client: three.js game, UI screens, net client (client/src/net)
  public/models/ car.glb, props.glb (generated, committed)
server/          @racer/server: Colyseus RaceRoom, leaderboard, HTTP endpoints (/health, /leaderboard/:track)
  test/          vitest integration tests
tools/
  blender/       car.py, props.py: build the .glb models
  build-artifact.mjs   single-folder build with embedded models for claude.ai artifacts
docs/deploy.md   step-by-step Fly.io deployment
Dockerfile, fly.toml, render.yaml   production image and hosting configs
```

## Rebuilding the 3D models

The models are built from code; nothing is hand-modelled. You need Blender's Python module
(`pip install bpy`, which requires the exact Python version that bpy release targets, e.g.
Python 3.11 for bpy 4.x) or a Blender install:

```sh
python3 tools/blender/car.py            # -> client/public/models/car.glb
python3 tools/blender/car.py --render OUT_DIR   # also renders preview images
python3 tools/blender/props.py          # -> client/public/models/props.glb
# or with Blender itself:
blender -b -P tools/blender/props.py
```

The game falls back to procedural placeholder meshes if a .glb is missing, so the models are
optional for development.

## Tests

```sh
npm test                 # shared sim, tracks, ghosts
npm run test -w server   # rooms, race flow, leaderboard, anti-cheat checks
npm run test:all         # both
npm run typecheck
```

## Playing online with friends

Deploy the server (it can also serve the client) to Fly.io for about US$4/month: see
[docs/deploy.md](docs/deploy.md). Short version, after the one-time patch described there:

```sh
fly launch --no-deploy --copy-config --name <your-app> --region lhr
fly volumes create leaderboard --size 1 --region lhr
fly deploy
```

Then share `https://<your-app>.fly.dev`.

## Publishing as a claude.ai artifact

```sh
node tools/build-artifact.mjs out/artifact
# optional, to enable online play from the artifact:
VITE_SERVER_URL=wss://<your-app>.fly.dev node tools/build-artifact.mjs out/artifact
```

This runs `vite build --base ./`, embeds `client/public/models/*.glb` as base64 in
`out/artifact/models.js` (which defines `window.__GLB` and wraps `window.fetch` to serve those
URLs from memory), injects `<script src="./models.js"></script>` at the top of `<head>`, and
deletes `out/artifact/models`. The result (`index.html`, `models.js`, `assets/`) works from any
static host or subfolder.
