// SQLite through Node's built-in node:sqlite. One file, WAL mode, no native modules.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';

export type DB = DatabaseSync;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
-- Raw data points from list calls, one row per Google Health data point.
CREATE TABLE IF NOT EXISTS points (
  type TEXT NOT NULL,
  id TEXT NOT NULL,
  start_ts INTEGER,
  end_ts INTEGER,
  civil_date TEXT,
  json TEXT NOT NULL,
  PRIMARY KEY (type, id)
);
CREATE INDEX IF NOT EXISTS points_type_start ON points (type, start_ts);
CREATE INDEX IF NOT EXISTS points_type_date ON points (type, civil_date);
-- dailyRollUp windows (local calendar days).
CREATE TABLE IF NOT EXISTS daily (
  type TEXT NOT NULL,
  date TEXT NOT NULL,
  json TEXT NOT NULL,
  PRIMARY KEY (type, date)
);
-- rollUp windows (physical time), e.g. 1-minute heart rate.
CREATE TABLE IF NOT EXISTS intraday (
  type TEXT NOT NULL,
  ts INTEGER NOT NULL,
  window_s INTEGER NOT NULL,
  json TEXT NOT NULL,
  PRIMARY KEY (type, ts)
);
CREATE TABLE IF NOT EXISTS sync_state (
  type TEXT NOT NULL,
  mode TEXT NOT NULL,
  synced_through TEXT,
  last_ok INTEGER,
  last_attempt INTEGER,
  last_error TEXT,
  rows INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (type, mode)
);
-- Runs recorded by the phone (GPS), matched to Fitbit exercises by time.
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  distance_m REAL NOT NULL,
  moving_s REAL NOT NULL,
  avg_pace REAL,
  target_pace REAL,
  splits TEXT NOT NULL,
  track TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
-- Live activities from the phone (gym, beach volleyball, anything). See activities.ts for the JSON.
CREATE TABLE IF NOT EXISTS activities (
  id TEXT PRIMARY KEY,
  sport TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS activities_start ON activities (started_at);
CREATE TABLE IF NOT EXISTS routines (id TEXT PRIMARY KEY, json TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS journal (date TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ai_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, role TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL);
-- One row per paid model call, so the monthly budget can be enforced.
CREATE TABLE IF NOT EXISTS ai_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, model TEXT NOT NULL, kind TEXT NOT NULL,
  input INTEGER NOT NULL, output INTEGER NOT NULL, cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL, usd REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_cache (hash TEXT PRIMARY KEY, text TEXT NOT NULL, at INTEGER NOT NULL);
`;

export function openDb(path: string): DB {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
    try { chmodSync(dirname(path), 0o700); } catch { /* not ours to change */ }
  }
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  // Heart rate from Bluetooth, added to runs later.
  if (!(db.prepare('PRAGMA table_info(runs)').all() as { name: string }[]).some((c) => c.name === 'hr')) db.exec("ALTER TABLE runs ADD COLUMN hr TEXT NOT NULL DEFAULT '[]'");
  return db;
}

export function kvGet<T>(db: DB, k: string): T | undefined {
  const row = db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as { v: string } | undefined;
  return row ? (JSON.parse(row.v) as T) : undefined;
}

export function kvSet(db: DB, k: string, v: unknown): void {
  db.prepare('INSERT INTO kv (k, v, updated_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at')
    .run(k, JSON.stringify(v), Date.now());
}

export function kvDelete(db: DB, k: string): void {
  db.prepare('DELETE FROM kv WHERE k = ?').run(k);
}

export function tx<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
