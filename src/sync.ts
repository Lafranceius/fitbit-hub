// Pulls everything the Google Health API offers into SQLite.
// First run: BACKFILL_DAYS of history. After that: the last few days again on every run,
// because trackers sync late and Google may revise recent data.
import { createHash } from 'node:crypto';
import type { Config } from './config.js';
import { kvSet, tx, type DB } from './db.js';
import { ApiError, type Client } from './google/client.js';
import { DATA_TYPES, READ_SCOPES, apiVersion, dateFilter, type TypeDef } from './google/catalog.js';
import { getTokens, grantedScopes } from './google/oauth.js';
import { pointTimes, readMetric, rollupDate } from './normalize.js';
import { addDays, dateToCivil, localDate, localMidnight } from './time.js';

const MAX_PAGES = 200;
const REFETCH_DAYS = 3;
const INTRADAY_INITIAL_DAYS = 7;
const QUICK_MIN_GAP_MS = 45_000;
// What the Today screen shows. Fetched every time the app is opened, so it has to be small.
const QUICK = new Set(['steps', 'distance', 'floors', 'total-calories', 'active-minutes', 'active-zone-minutes', 'heart-rate', 'exercise', 'sleep',
  'daily-resting-heart-rate', 'daily-heart-rate-variability', 'daily-oxygen-saturation', 'daily-respiratory-rate', 'weight']);

export interface SyncSummary {
  at: number;
  durationMs: number;
  ok: number;
  failed: number;
  skipped: number;
  rows: number;
  trigger: string;
}

type Mode = 'list' | 'daily' | 'intraday' | 'meta';

interface StateRow { synced_through: string | null }

export class Syncer {
  private running: Promise<SyncSummary> | null = null;
  private quick = false;
  private lastQuick = 0;
  progress: { type: string; mode: Mode; done: number; total: number } | null = null;

  constructor(private cfg: Config, private db: DB, private client: Client) {}

  get busy() { return this.running !== null; }

  /** Starts a sync unless one is already running; returns the running one otherwise. */
  sync(trigger = 'timer'): Promise<SyncSummary> {
    if (!this.running) {
      this.running = this.run(trigger).finally(() => { this.running = null; this.progress = null; this.quick = false; });
    }
    return this.running;
  }

  /** Yesterday and today only, for when the app is opened. Skipped if it ran moments ago. */
  async quickSync(): Promise<void> {
    if (this.running) { await this.running; return; }
    if (Date.now() - this.lastQuick < QUICK_MIN_GAP_MS) return;
    this.lastQuick = Date.now();
    this.quick = true;
    await this.sync('open');
  }

  private moved = 0;
  /** Only today's steps, distance and calories, at most once a minute. For the live screen. */
  async syncMovement(): Promise<void> {
    if (this.running) { await this.running; return; }
    if (Date.now() - this.moved < 55_000) return;
    this.moved = Date.now();
    await Promise.all(DATA_TYPES.filter((t) => ['steps', 'distance', 'total-calories'].includes(t.id)).map((t) => this.syncIntraday(t, this.today())));
  }

  private latest: { at: number; value: Promise<{ bpm: number; at: number } | null> } | null = null;
  /** The newest heart rate Google has. One request, at most every 15 seconds. */
  latestHeartRate() {
    if (!this.latest || Date.now() - this.latest.at > 15_000) {
      const value = this.client.get<{ dataPoints?: { heartRate?: { beatsPerMinute?: string; sampleTime?: { physicalTime?: string } } }[] }>('/v4/users/me/dataTypes/heart-rate/dataPoints', { pageSize: '1' }).then((r) => {
        const h = r.dataPoints?.[0]?.heartRate;
        const bpm = Number(h?.beatsPerMinute);
        const at = Date.parse(h?.sampleTime?.physicalTime ?? '');
        return bpm > 0 && Number.isFinite(at) ? { bpm, at } : null;
      });
      this.latest = { at: Date.now(), value };
    }
    return this.latest.value;
  }

  private today() { return localDate(Date.now(), this.cfg.timeZone); }

  private state(type: string, mode: Mode): StateRow | undefined {
    return this.db.prepare('SELECT synced_through FROM sync_state WHERE type = ? AND mode = ?').get(type, mode) as StateRow | undefined;
  }

  private record(type: string, mode: Mode, result: { ok: boolean; through?: string; error?: string; rows?: number }) {
    const now = Date.now();
    this.db.prepare(`INSERT INTO sync_state (type, mode, synced_through, last_ok, last_attempt, last_error, rows)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(type, mode) DO UPDATE SET
        synced_through = COALESCE(excluded.synced_through, sync_state.synced_through),
        last_ok = COALESCE(excluded.last_ok, sync_state.last_ok),
        last_attempt = excluded.last_attempt,
        last_error = excluded.last_error,
        rows = sync_state.rows + excluded.rows`)
      .run(type, mode, result.through ?? null, result.ok ? now : null, now, result.error ?? null, result.rows ?? 0);
  }

  private windowStart(type: string, mode: Mode, initialDays: number): string {
    const st = this.state(type, mode);
    const today = this.today();
    if (this.quick && st?.synced_through) return st.synced_through < today ? addDays(st.synced_through, -1) : addDays(today, -1);
    return st?.synced_through ? addDays(st.synced_through, -REFETCH_DAYS) : addDays(today, -initialDays + 1);
  }

  private async run(trigger: string): Promise<SyncSummary> {
    const started = Date.now();
    const summary: SyncSummary = { at: started, durationMs: 0, ok: 0, failed: 0, skipped: 0, rows: 0, trigger };
    if (!getTokens(this.db)) return summary;
    const granted = grantedScopes(this.db);
    const hasScope = (t: TypeDef) => granted.size === 0 || granted.has(READ_SCOPES[t.scope]);

    const jobs: { t: TypeDef | null; mode: Mode; fn: () => Promise<number> }[] = [];
    jobs.push({ t: null, mode: 'meta', fn: () => this.syncMeta() });
    for (const t of DATA_TYPES) {
      if (this.quick && !QUICK.has(t.id)) continue;
      if (t.daily) jobs.push({ t, mode: 'daily', fn: () => this.syncDaily(t) });
      if (t.intradayWindowS) jobs.push({ t, mode: 'intraday', fn: () => this.syncIntraday(t) });
      if (t.list) jobs.push({ t, mode: 'list', fn: () => this.syncList(t) });
    }

    let done = 0;
    for (const job of jobs) {
      const typeId = job.t?.id ?? 'profile';
      this.progress = { type: typeId, mode: job.mode, done: done++, total: jobs.length };
      if (job.t && !hasScope(job.t)) {
        this.record(typeId, job.mode, { ok: false, error: 'Permission not granted at sign-in' });
        summary.skipped++;
        continue;
      }
      try {
        const rows = await job.fn();
        summary.ok++;
        summary.rows += rows;
      } catch (e) {
        summary.failed++;
        const msg = e instanceof Error ? e.message : String(e);
        this.record(typeId, job.mode, { ok: false, error: msg.slice(0, 500) });
        if (msg === 'not connected' || /reconnect|invalid_grant/.test(msg)) break;
      }
    }
    summary.durationMs = Date.now() - started;
    kvSet(this.db, 'last_sync', summary);
    console.log(`sync (${trigger}): ${summary.ok} ok, ${summary.failed} failed, ${summary.skipped} skipped, ${summary.rows} rows in ${Math.round(summary.durationMs / 1000)}s`);
    return summary;
  }

  // ---- profile, settings, devices ----
  private async syncMeta(): Promise<number> {
    const calls: [string, string][] = [
      ['identity', '/v4/users/me/identity'],
      ['profile', '/v4/users/me/profile'],
      ['settings', '/v4/users/me/settings'],
      ['devices', '/v4/users/me/pairedDevices'],
    ].filter(([k]) => !this.quick || k === 'devices') as [string, string][];
    const errors: string[] = [];
    let n = 0;
    for (const [key, path] of calls) {
      try {
        kvSet(this.db, `meta:${key}`, await this.client.get(path));
        n++;
      } catch (e) {
        errors.push(`${key}: ${(e as Error).message}`);
      }
    }
    if (n === 0) throw new Error(errors.join(' | '));
    this.record('profile', 'meta', { ok: true, error: errors.join(' | ') || undefined, rows: 0 });
    return 0;
  }

  // ---- raw points ----
  private async syncList(t: TypeDef): Promise<number> {
    const from = this.windowStart(t.id, 'list', this.cfg.backfillDays);
    const to = addDays(this.today(), 1);
    const path = `/${apiVersion(t)}/users/me/dataTypes/${t.id}/dataPoints`;
    const small = t.id === 'exercise' || t.id === 'sleep';
    const pageSize = small ? '25' : t.kind === 'catalog' ? '100' : '10000';

    let filter = dateFilter(t, from, to);
    let note: string | undefined;
    let rows = 0;
    let pageToken: string | undefined;
    let pages = 0;
    let maxPages = t.kind === 'catalog' ? 5 : MAX_PAGES;

    while (pages < maxPages) {
      let res: { dataPoints?: unknown[]; nextPageToken?: string };
      try {
        res = await this.client.get(path, { pageSize, pageToken, filter: filter ?? undefined });
      } catch (e) {
        // If our filter guess is rejected, fall back to the newest points without a filter.
        if (e instanceof ApiError && e.status === 400 && filter && pages === 0) {
          filter = null;
          maxPages = 3;
          note = `Date filter rejected (${e.reason || 'INVALID_ARGUMENT'}); fetched newest points only`;
          continue;
        }
        throw e;
      }
      rows += this.storePoints(t.id, res.dataPoints ?? []);
      pages++;
      if (!res.nextPageToken) break;
      pageToken = res.nextPageToken;
    }
    this.record(t.id, 'list', { ok: true, through: filter ? this.today() : undefined, rows, error: note });
    return rows;
  }

  storePoints(type: string, points: unknown[]): number {
    if (!points.length) return 0;
    const stmt = this.db.prepare(`INSERT INTO points (type, id, start_ts, end_ts, civil_date, json) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(type, id) DO UPDATE SET start_ts = excluded.start_ts, end_ts = excluded.end_ts, civil_date = excluded.civil_date, json = excluded.json`);
    // Daily values have no name. Key them by date, so a value Google revises replaces the old one.
    const dropOld = this.db.prepare('DELETE FROM points WHERE type = ? AND civil_date = ? AND start_ts IS NULL AND id <> ?');
    tx(this.db, () => {
      for (const p of points) {
        const json = JSON.stringify(p);
        const name = (p as { name?: string }).name;
        const times = pointTimes(type, p);
        const byDate = !name && times.start === null && times.date;
        const id = name ?? (byDate ? `date:${times.date}` : createHash('sha1').update(json).digest('hex'));
        if (byDate) dropOld.run(type, times.date, id);
        stmt.run(type, id, times.start, times.end, times.date, json);
      }
    });
    return points.length;
  }

  // ---- one value per local day ----
  private async syncDaily(t: TypeDef): Promise<number> {
    const chunk = Math.min(t.rollupMaxDays ?? 90, 14);
    const today = this.today();
    let from = this.windowStart(t.id, 'daily', this.cfg.backfillDays);
    const end = addDays(today, 1);
    const path = `/${apiVersion(t)}/users/me/dataTypes/${t.id}/dataPoints:dailyRollUp`;
    const stmt = this.db.prepare('INSERT INTO daily (type, date, json) VALUES (?, ?, ?) ON CONFLICT(type, date) DO UPDATE SET json = excluded.json');
    let rows = 0;
    while (from < end) {
      const to = addDays(from, chunk) < end ? addDays(from, chunk) : end;
      let pageToken: string | undefined;
      for (let page = 0; page < 20; page++) {
        const midnight = { hours: 0, minutes: 0, seconds: 0, nanos: 0 };
        const res = await this.client.post<{ rollupDataPoints?: unknown[]; nextPageToken?: string }>(path, {
          range: { start: { date: dateToCivil(from), time: midnight }, end: { date: dateToCivil(to), time: midnight } },
          windowSizeDays: 1,
          ...(pageToken ? { pageToken } : {}),
        });
        tx(this.db, () => {
          for (const r of res.rollupDataPoints ?? []) {
            const date = rollupDate(r);
            if (date) { stmt.run(t.id, date, JSON.stringify(r)); rows++; }
          }
        });
        if (!res.nextPageToken) break;
        pageToken = res.nextPageToken;
      }
      from = to;
    }
    this.record(t.id, 'daily', { ok: true, through: today, rows });
    return rows;
  }

  // ---- fixed windows within the day (e.g. 1-minute heart rate) ----
  private async syncIntraday(t: TypeDef, only?: string): Promise<number> {
    const windowS = t.intradayWindowS!;
    const today = this.today();
    let day = only ?? this.windowStart(t.id, 'intraday', INTRADAY_INITIAL_DAYS);
    if (day < addDays(today, -INTRADAY_INITIAL_DAYS)) day = addDays(today, -INTRADAY_INITIAL_DAYS);
    const path = `/${apiVersion(t)}/users/me/dataTypes/${t.id}/dataPoints:rollUp`;
    const stmt = this.db.prepare('INSERT INTO intraday (type, ts, window_s, json) VALUES (?, ?, ?, ?) ON CONFLICT(type, ts) DO UPDATE SET json = excluded.json, window_s = excluded.window_s');
    let rows = 0;
    for (; day <= today; day = addDays(day, 1)) {
      const start = new Date(localMidnight(day, this.cfg.timeZone)).toISOString();
      const endTs = Math.min(localMidnight(addDays(day, 1), this.cfg.timeZone), Date.now());
      const end = new Date(endTs).toISOString();
      let pageToken: string | undefined;
      const got: { startTime?: string; endTime?: string }[] = [];
      for (let page = 0; page < 10; page++) {
        const res = await this.client.post<{ rollupDataPoints?: { startTime?: string }[]; nextPageToken?: string }>(path, {
          range: { startTime: start, endTime: end },
          windowSize: `${windowS}s`,
          pageSize: 10000,
          ...(pageToken ? { pageToken } : {}),
        });
        got.push(...(res.rollupDataPoints ?? []));
        if (!res.nextPageToken) break;
        pageToken = res.nextPageToken;
      }
      if (!got.length) continue; // an empty answer must never wipe a day
      const points = got.flatMap(({ startTime, endTime: _, ...value }) => { const ts = Date.parse(startTime ?? ''); return Number.isFinite(ts) ? [{ ts, value }] : []; });
      const last = Math.max(...points.map((p) => p.ts));
      tx(this.db, () => {
        // Replaced as a whole, so windows of an older, longer size are not counted twice.
        this.db.prepare('DELETE FROM intraday WHERE type = ? AND ts >= ? AND ts < ?').run(t.id, Date.parse(start), endTs);
        for (const p of points) {
          // Minutes without a step are left out, except the newest: it tells how far the band has synced.
          if (p.ts !== last && (t.id === 'steps' || t.id === 'distance') && !readMetric(t.id, p.value)) continue;
          stmt.run(t.id, p.ts, windowS, JSON.stringify(p.value));
          rows++;
        }
      });
    }
    this.record(t.id, 'intraday', { ok: true, through: today, rows });
    return rows;
  }
}
