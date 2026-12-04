import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { DEFAULT_PORT } from '@racer/shared';
import { DEFAULT_CORS_ORIGINS, startServer } from './app';
import { defaultCatalog } from './sharedTracks';
import { TursoStore } from './remoteStore';

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? DEFAULT_PORT);
const tursoUrl = process.env.TURSO_URL, tursoToken = process.env.TURSO_TOKEN;
const remoteStore = tursoUrl && tursoToken ? new TursoStore(tursoUrl, tursoToken) : null;
// With a remote store the local DB is only a fast index, so keep it in memory (free hosts wipe disks anyway).
const dbPath = remoteStore ? ':memory:' : process.env.LEADERBOARD_DB ?? resolve(here, '../data/leaderboard.sqlite');
const staticDir = process.env.STATIC_DIR || undefined;
const extraOrigins = (process.env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);

const server = await startServer({
  port,
  dbPath,
  remoteStore,
  catalog: defaultCatalog(),
  corsOrigins: [...DEFAULT_CORS_ORIGINS, ...extraOrigins],
  staticDir,
  handleSignals: true,
  room: { log: true },
});
console.log(`[server] listening on ${server.url} (ws + http), leaderboard ${remoteStore ? 'turso-backed' : server.leaderboard.persistent ? dbPath : 'memory-only'}${staticDir ? `, static ${staticDir}` : ''}`);
