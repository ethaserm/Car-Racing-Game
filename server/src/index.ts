import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { DEFAULT_PORT } from '@racer/shared';
import { DEFAULT_CORS_ORIGINS, startServer } from './app';
import { defaultCatalog } from './sharedTracks';

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? DEFAULT_PORT);
const dbPath = process.env.LEADERBOARD_DB ?? resolve(here, '../data/leaderboard.sqlite');
const staticDir = process.env.STATIC_DIR || undefined;
const extraOrigins = (process.env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);

const server = await startServer({
  port,
  dbPath,
  catalog: defaultCatalog(),
  corsOrigins: [...DEFAULT_CORS_ORIGINS, ...extraOrigins],
  staticDir,
  handleSignals: true,
  room: { log: true },
});
console.log(`[server] listening on ${server.url} (ws + http), leaderboard ${server.leaderboard.persistent ? dbPath : 'memory-only'}${staticDir ? `, static ${staticDir}` : ''}`);
