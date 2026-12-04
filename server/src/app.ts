import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server, matchMaker } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { ROOM_NAME } from '../../client/src/net/protocol';
import { DEFAULT_ROOM_CONFIG, makeRaceRoom, type RaceRoomConfig } from './RaceRoom';
import { Leaderboard, LEADERBOARD_LIMIT } from './leaderboard';
import { genericCatalog, type TrackCatalog } from './tracks';

export interface StartOptions {
  /** 0 = random free port. */
  port?: number;
  host?: string;
  /** SQLite file path, ':memory:' or null (memory-only board). */
  dbPath?: string | null;
  catalog?: TrackCatalog;
  /** Allowed browser origins for CORS. Default: Vite dev server on localhost/127.0.0.1:5173 plus `CORS_ORIGINS` env. */
  corsOrigins?: string[];
  room?: Partial<Omit<RaceRoomConfig, 'catalog' | 'leaderboard'>>;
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

export const DEFAULT_CORS_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];

export async function startServer(opts: StartOptions = {}): Promise<RunningServer> {
  const catalog = opts.catalog ?? genericCatalog();
  const leaderboard = new Leaderboard(opts.dbPath === undefined ? ':memory:' : opts.dbPath);
  const origins = new Set(opts.corsOrigins ?? DEFAULT_CORS_ORIGINS);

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
    if (req.method !== 'GET') return send(405, { error: 'method not allowed' });
    if (url.pathname === '/health') {
      return send(200, { ok: true, uptimeS: Math.round(process.uptime()), persistent: leaderboard.persistent });
    }
    const lb = /^\/leaderboard\/([a-z0-9-]{1,32})$/.exec(url.pathname);
    if (lb) return send(200, { trackId: lb[1], entries: leaderboard.top(lb[1], LEADERBOARD_LIMIT) });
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
