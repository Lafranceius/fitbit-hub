import { serve } from '@hono/node-server';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { accessConfigured, googleConfigured, loadConfig } from './config.js';
import { kvGet, kvSet, openDb } from './db.js';
import { makeClient } from './google/client.js';
import { getTokens } from './google/oauth.js';
import { Syncer } from './sync.js';
import { localDate } from './time.js';

const cfg = loadConfig();
const db = openDb(cfg.dbPath);
const syncer = new Syncer(cfg, db, makeClient(cfg, db));
const publicDir = process.env.PUBLIC_DIR || join(dirname(fileURLToPath(import.meta.url)), 'public');

const app = createApp({ cfg, db, syncer, publicDir });

const server = serve({ fetch: app.fetch, port: cfg.port, hostname: cfg.host }, (info) => {
  console.log(`fitbit-hub on http://${cfg.host}:${info.port} (public ${cfg.publicUrl}, TZ ${cfg.timeZone})`);
  if (!accessConfigured(cfg)) console.warn('Cloudflare Access is not configured: requests through the tunnel are refused.');
  if (!googleConfigured(cfg)) console.warn('Google OAuth client is not configured: showing demo data.');
});

// ---- periodic sync ----
const runSync = (trigger: string) => {
  if (getTokens(db)) syncer.sync(trigger).catch((e: Error) => console.error('sync failed:', e.message));
};
setTimeout(() => runSync('startup'), 10_000).unref();
setInterval(() => runSync('timer'), cfg.syncIntervalMin * 60_000).unref();

// ---- nightly backup (VACUUM INTO), keeps 14 days ----
const backupDir = join(dirname(cfg.dbPath), '..', 'backups');
function backupIfDue() {
  if (cfg.dbPath === ':memory:') return;
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: cfg.timeZone, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  const today = localDate(Date.now(), cfg.timeZone);
  if (hour < 3 || kvGet<string>(db, 'last_backup') === today) return;
  try {
    mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    const file = join(backupDir, `hub-${today}.db`);
    rmSync(file, { force: true });
    db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    kvSet(db, 'last_backup', today);
    const old = readdirSync(backupDir).filter((f) => /^hub-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().slice(0, -14);
    for (const f of old) rmSync(join(backupDir, f), { force: true });
    console.log(`backup written: ${file}`);
  } catch (e) {
    console.error('backup failed:', (e as Error).message);
  }
}
setInterval(backupIfDue, 30 * 60_000).unref();

function shutdown() {
  server.close();
  try { db.close(); } catch { /* already closed */ }
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
