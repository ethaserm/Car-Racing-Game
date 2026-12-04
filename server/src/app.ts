import http from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { extname, resolve, sep } from 'node:path';
import { Server, matchMaker } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { ROOM_NAME } from '@racer/shared';
import { DEFAULT_ROOM_CONFIG, makeRaceRoom, type RaceRoomConfig } from './RaceRoom';
import type { RemoteStore } from './remoteStore';
import { Leaderboard, LEADERBOARD_LIMIT, LEADERBOARD_MAX_LIMIT } from './leaderboard';
import { sanitizeName } from './util';
import { genericCatalog, type TrackCatalog } from './tracks';

export interface StartOptions {
  /** 0 = random free port. */
  port?: number;
  host?: string;
  /** SQLite file path, ':memory:' or null (memory-only board). */
  dbPath?: string | null;
  /** Mirror finish times here (e.g. Turso) so they survive restarts of hosts with throw-away disks. */
  remoteStore?: RemoteStore | null;
  catalog?: TrackCatalog;
  /** Allowed browser origins for CORS. Default: Vite dev server on localhost/127.0.0.1:5173 plus `CORS_ORIGINS` env. */
  corsOrigins?: string[];
  room?: Partial<Omit<RaceRoomConfig, 'catalog' | 'leaderboard'>>;
  /** Serve the built client (e.g. client/dist) from this directory on every non-API GET. Off when unset. */
  staticDir?: string;
  /** Install SIGINT/SIGTERM handlers (production entry point only). */
  handleSignals?: boolean;
}

export interface RunningServer {
  port: number;
  url: string;
  leaderboard: Leaderboard;
  gameServer: Server;
  close(): Promise<void>;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.glb': 'model/gltf-binary', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webp': 'image/webp', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
};

/** Serves a file from `root` (SPA fallback to index.html). Returns false if nothing was served. */
function serveStatic(root: string, pathname: string, req: http.IncomingMessage, res: http.ServerResponse): boolean {
  let rel: string;
  try { rel = decodeURIComponent(pathname); } catch { return false; }
  let file = resolve(root, '.' + (rel.endsWith('/') ? rel + 'index.html' : rel));
  if (file !== root && !file.startsWith(root + sep)) return false; // path traversal
  let st = statSync(file, { throwIfNoEntry: false });
  if (!st?.isFile()) {
    if (extname(rel)) return false; // missing asset -> 404, not index.html
    file = resolve(root, 'index.html');
    st = statSync(file, { throwIfNoEntry: false });
    if (!st?.isFile()) return false;
  }
  const hashed = file.startsWith(resolve(root, 'assets') + sep);
  res.writeHead(200, {
    'Content-Type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': st.size,
    'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (req.method === 'HEAD') res.end();
  else createReadStream(file).pipe(res);
  return true;
}

export const DEFAULT_CORS_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];

export async function startServer(opts: StartOptions = {}): Promise<RunningServer> {
  const catalog = opts.catalog ?? genericCatalog();
  const leaderboard = new Leaderboard(opts.dbPath === undefined ? ':memory:' : opts.dbPath, opts.remoteStore ?? null);
  if (opts.remoteStore) {
    try { console.log(`[leaderboard] restored ${await leaderboard.restore()} times from remote store`); }
    catch (err) { console.warn('[leaderboard] remote restore failed:', (err as Error).message); }
  }
  const origins = new Set(opts.corsOrigins ?? DEFAULT_CORS_ORIGINS);
  const staticRoot = opts.staticDir ? resolve(opts.staticDir) : null;

  const corsHeaders = (req: http.IncomingMessage): Record<string, string> => {
    const origin = req.headers.origin;
    const h: Record<string, string> = {
      'Access-Control-Allow-Methods': 'OPTIONS, POST, GET',
      'Access-Control-Allow-Headers': 'Origin, X-Requested-With, Content-Type, Accept, Authorization',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
    if (origin && (origins.has(origin) || origins.has('*'))) {
      h['Access-Control-Allow-Origin'] = origin;
      h['Access-Control-Allow-Credentials'] = 'true';
    }
    return h;
  };

  const httpServer = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...corsHeaders(req) });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'OPTIONS') { res.writeHead(204, corsHeaders(req)); res.end(); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, { error: 'method not allowed' });
    if (url.pathname === '/health') {
      return send(200, { ok: true, uptimeS: Math.round(process.uptime()), persistent: leaderboard.persistent });
    }
    if (url.pathname === '/leaderboard' || url.pathname === '/leaderboard/') {
      // Summary: podium (top 3) for every known track, plus any other track that has entries.
      const ids = [...new Set([...(catalog.ids ?? []), ...leaderboard.trackIds()])].filter((id) => catalog.get(id));
      return send(200, { tracks: ids.map((trackId) => ({ trackId, entries: leaderboard.top(trackId, 3) })) });
    }
    if (url.pathname === '/rank') {
      // Every track where this name has a finish, with its rank on each.
      const raw = url.searchParams.get('name');
      if (!raw || !raw.trim()) return send(400, { error: 'name required' });
      const name = sanitizeName(raw, '');
      const ids = [...new Set([...(catalog.ids ?? []), ...leaderboard.trackIds()])].filter((id) => catalog.get(id));
      const ranks = ids.flatMap((trackId) => { const r = leaderboard.rank(trackId, name); return r ? [{ trackId, ...r }] : []; });
      return send(200, { name, ranks });
    }
    const lb = /^\/leaderboard\/([a-z0-9-]{1,32})$/.exec(url.pathname);
    if (lb) {
      const raw = url.searchParams.get('limit');
      const n = raw === null ? LEADERBOARD_LIMIT : Number.parseInt(raw, 10);
      const limit = Number.isFinite(n) ? Math.min(LEADERBOARD_MAX_LIMIT, Math.max(1, n)) : LEADERBOARD_LIMIT;
      return send(200, { trackId: lb[1], entries: leaderboard.top(lb[1], limit) });
    }
    const rk = /^\/leaderboard\/([a-z0-9-]{1,32})\/rank$/.exec(url.pathname);
    if (rk) {
      const raw = url.searchParams.get('name');
      if (!raw || !raw.trim()) return send(400, { error: 'name required' });
      // Names on the board went through sanitizeName when the racer joined; match the same form.
      const info = leaderboard.rank(rk[1], sanitizeName(raw, ''));
      return info ? send(200, { trackId: rk[1], name: sanitizeName(raw, ''), ...info }) : send(404, { error: 'no entry' });
    }
    if (staticRoot && serveStatic(staticRoot, url.pathname, req, res)) return;
    send(404, { error: 'not found' });
  });

  const gameServer = new Server({
    transport: new WebSocketTransport({ server: httpServer, maxPayload: 4 * 1024 }),
    gracefullyShutdown: false,
    greet: false,
  });
  // Matchmaking routes (/matchmake/*) answer with the same CORS policy.
  matchMaker.controller.getCorsHeaders = function (req: http.IncomingMessage) { return corsHeaders(req); };

  gameServer.define(ROOM_NAME, makeRaceRoom({ ...DEFAULT_ROOM_CONFIG, ...opts.room, catalog, leaderboard }));

  await gameServer.listen(opts.port ?? 0, opts.host);
  const port = (httpServer.address() as AddressInfo).port;

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await gameServer.gracefullyShutdown(false);
    leaderboard.close();
  };

  if (opts.handleSignals) {
    for (const sig of ['SIGINT', 'SIGTERM'] as const) {
      process.once(sig, () => { void close().finally(() => process.exit(0)); });
    }
  }

  return { port, url: `http://localhost:${port}`, leaderboard, gameServer, close };
}
