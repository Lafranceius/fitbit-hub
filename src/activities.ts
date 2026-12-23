// Activities recorded live on the phone: any mode, with heart rate from Bluetooth and
// sets. The phone owns an activity while it is open and sends all of it every time, so a
// resend after lost signal is harmless and an older copy never overwrites a newer one.
import type { DB } from './db.js';
import { readMetric } from './normalize.js';

export interface GymSet { ex: string; at: number; weight: number | null; reps: number | null; secs: number | null; cm: number | null; rir: number | null; warmup: boolean }
export interface Activity {
  id: string; sport: string; name: string; startedAt: number; endedAt: number | null; updatedAt: number;
  activeS: number; distanceM: number | null; rpe: number | null; notes: string; routineId: string | null;
  sets: GymSet[]; hr: [number, number][];
}

const n = (v: unknown, lo: number, hi: number): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const x = Number(v);
  return Number.isFinite(x) && x >= lo && x <= hi ? x : null;
};
const slug = (v: unknown) => (typeof v === 'string' && /^[a-z0-9-]{1,60}$/.test(v) ? v : null);
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

export function parseActivity(id: string, body: unknown): Activity | null {
  if (!body || typeof body !== 'object' || !/^[\w-]{8,64}$/.test(id)) return null;
  const b = body as Record<string, unknown>;
  const startedAt = n(b.startedAt, 1.5e12, 4e12);
  const updatedAt = n(b.updatedAt, 1.5e12, 4e12);
  const endedAt = n(b.endedAt, 1.5e12, 4e12);
  const sport = slug(b.sport);
  if (startedAt === null || updatedAt === null || !sport || (endedAt !== null && endedAt < startedAt)) return null;
  const sets = (Array.isArray(b.sets) ? b.sets : []).slice(0, 300).flatMap((s: Record<string, unknown>): GymSet[] => {
    const ex = slug(s?.ex);
    const at = n(s?.at, 1.5e12, 4e12);
    return ex && at !== null ? [{ ex, at, weight: n(s.weight, 0, 1000), reps: n(s.reps, 0, 1000), secs: n(s.secs, 0, 7200), cm: n(s.cm, 0, 1000), rir: n(s.rir, 0, 10), warmup: s.warmup === true }] : [];
  });
  const hr = (Array.isArray(b.hr) ? b.hr : []).slice(0, 20_000).flatMap((p): [number, number][] => {
    const t = n(p?.[0], 1.5e12, 4e12);
    const v = n(p?.[1], 25, 250);
    return t !== null && v !== null ? [[t, Math.round(v)]] : [];
  });
  return {
    id, sport, name: text(b.name, 80) || sport, startedAt, endedAt, updatedAt,
    activeS: n(b.activeS, 0, 7 * 86400) ?? 0, distanceM: n(b.distanceM, 0, 500_000), rpe: n(b.rpe, 1, 10), notes: text(b.notes, 1000), routineId: slug(b.routineId), sets,
    hr,
  };
}

/** False when the server already has a newer copy. */
export function saveActivity(db: DB, a: Activity): boolean {
  return Number(db.prepare(`INSERT INTO activities (id, sport, started_at, updated_at, json) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET sport = excluded.sport, started_at = excluded.started_at, updated_at = excluded.updated_at, json = excluded.json
    WHERE excluded.updated_at >= activities.updated_at`).run(a.id, a.sport, a.startedAt, a.updatedAt, JSON.stringify(a)).changes) > 0;
}

export function listActivities(db: DB, limit: number, since = 0): (Omit<Activity, 'hr'> & { avgHr: number | null; maxHr: number | null })[] {
  const rows = db.prepare('SELECT json FROM activities WHERE started_at >= ? ORDER BY started_at DESC LIMIT ?').all(since, limit) as { json: string }[];
  return rows.map((r) => {
    const { hr: own, ...a } = JSON.parse(r.json) as Activity;
    const hr = own.length > 5 ? own : syncedHr(db, a.startedAt, a.endedAt ?? a.updatedAt);
    const v = hr.map((p) => p[1]);
    return { ...a, avgHr: v.length ? Math.round(v.reduce((x, y) => x + y, 0) / v.length) : null, maxHr: v.length ? v.reduce((x, y) => Math.max(x, y)) : null };
  });
}

/** One-minute heart rate from the watch for a period, once it has synced through Google. */
export function syncedHr(db: DB, from: number, to: number): [number, number][] {
  return (db.prepare("SELECT ts, json FROM intraday WHERE type = 'heart-rate' AND ts >= ? AND ts <= ? ORDER BY ts").all(from - 60_000, to) as { ts: number; json: string }[]).flatMap((h): [number, number][] => {
    const v = readMetric('heart-rate', JSON.parse(h.json));
    return v === null ? [] : [[h.ts, Math.round(v)]];
  });
}

export function getActivity(db: DB, id: string): (Activity & { hrSource: 'live' | 'synced' | null }) | null {
  const row = db.prepare('SELECT json FROM activities WHERE id = ?').get(id) as { json: string } | undefined;
  if (!row) return null;
  const a = JSON.parse(row.json) as Activity;
  if (a.hr.length > 5) return { ...a, hrSource: 'live' };
  const hr = syncedHr(db, a.startedAt, a.endedAt ?? a.updatedAt);
  return hr.length ? { ...a, hr, hrSource: 'synced' } : { ...a, hrSource: a.hr.length ? 'live' : null };
}

export const deleteActivity = (db: DB, id: string) => Number(db.prepare('DELETE FROM activities WHERE id = ?').run(id).changes) > 0;
