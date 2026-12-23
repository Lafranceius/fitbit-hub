// What each part of the day added: steps, distance, calories and heart rate for sleep, every
// session and the ordinary hours in between. Built from the minutes the band has synced.
import { getActivity, listActivities } from './activities.js';
import type { DataSource } from './data.js';
import type { DB } from './db.js';
import { readMetric } from './normalize.js';
import { bandMode } from './progress.js';
import { addDays, localMidnight } from './time.js';

const MIN = 60_000;

export interface Totals { steps: number | null; km: number | null; kcal: number | null; avgHr: number | null; maxHr: number | null }
export interface Part extends Totals { kind: 'sleep' | 'session' | 'everyday'; mode: string | null; name: string; start: number; end: number; open: boolean; href: string | null }

/** Sum over a period. A window that only partly falls inside counts for that part. */
function sum(db: DB, type: string, from: number, to: number): number | null {
  const rows = db.prepare('SELECT ts, window_s AS w, json FROM intraday WHERE type = ? AND ts > ? AND ts < ?').all(type, from - 3600_000, to) as { ts: number; w: number; json: string }[];
  let total: number | null = null;
  for (const r of rows) {
    const inside = Math.min(to, r.ts + r.w * 1000) - Math.max(from, r.ts);
    const v = inside > 0 ? readMetric(type, JSON.parse(r.json)) : null;
    if (v !== null) total = (total ?? 0) + (v * inside) / (r.w * 1000);
  }
  return total;
}

/** Until when the band's steps have reached us. */
export function syncedTo(db: DB): number | null {
  const r = db.prepare("SELECT ts, window_s AS w FROM intraday WHERE type = 'steps' ORDER BY ts DESC LIMIT 1").get() as { ts: number; w: number } | undefined;
  return r ? Math.min(Date.now(), r.ts + r.w * 1000) : null;
}

export function totals(db: DB, from: number, to: number, ownHr: [number, number][] = []): Totals {
  // Google estimates calories up to this minute, also for time the band has not synced yet.
  const upTo = Math.min(to, syncedTo(db) ?? to);
  const none = upTo <= from;
  const steps = none ? null : sum(db, 'steps', from, upTo);
  const km = none ? null : sum(db, 'distance', from, upTo);
  const kcal = none ? null : sum(db, 'total-calories', from, upTo);
  const hr = ownHr.length > 5 ? ownHr.map((p) => p[1]) : (db.prepare("SELECT json FROM intraday WHERE type = 'heart-rate' AND ts >= ? AND ts < ?").all(from, to) as { json: string }[]).flatMap((r) => readMetric('heart-rate', JSON.parse(r.json)) ?? []);
  return {
    steps: steps === null ? null : Math.round(steps), km: km === null ? null : Math.round(km * 100) / 100, kcal: kcal === null ? null : Math.round(kcal),
    avgHr: hr.length ? Math.round(hr.reduce((a, b) => a + b, 0) / hr.length) : null, maxHr: hr.length ? Math.round(hr.reduce((a, b) => Math.max(a, b))) : null,
  };
}

const title = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replaceAll('_', ' ');

export function dayParts(db: DB, src: DataSource, date: string, tz: string, now = Date.now()): Part[] {
  if (src.demo) return [];
  const from = localMidnight(date, tz);
  const to = Math.min(now, localMidnight(addDays(date, 1), tz));
  if (to <= from) return [];
  type Block = Pick<Part, 'kind' | 'mode' | 'name' | 'start' | 'end' | 'open' | 'href'> & { hr?: [number, number][] };
  const fixed: Block[] = [];
  // Own sessions first: the band often records the same one again.
  const add = (b: Block) => { if (b.end > from && b.start < to && !fixed.some((x) => b.start < x.end && b.end > x.start)) fixed.push(b); };
  for (const a of listActivities(db, 60, from - 86_400_000).filter((x) => x.startedAt < to)) {
    const open = !a.endedAt && now - a.updatedAt < 10 * MIN;
    add({ kind: 'session', mode: a.sport, name: a.name, start: a.startedAt, end: a.endedAt ?? (open ? now : a.updatedAt), open, href: `/activities/${a.id}`, hr: getActivity(db, a.id)?.hr });
  }
  for (const r of db.prepare('SELECT id, started_at AS a, ended_at AS b, hr FROM runs WHERE started_at > ? AND started_at < ?').all(from - 86_400_000, to) as { id: string; a: number; b: number; hr: string }[])
    add({ kind: 'session', mode: 'run', name: 'Run', start: r.a, end: r.b, open: false, href: `/runs/${r.id}`, hr: JSON.parse(r.hr) });
  const d = src.day(date);
  for (const e of d.exercises) if (e.start && e.end) add({ kind: 'session', mode: bandMode(e.type), name: title(e.name || e.type), start: e.start, end: e.end, open: false, href: null });
  for (const n of src.sleeps(2, addDays(date, 1))) if (n.start && n.end) add({ kind: 'sleep', mode: null, name: 'Sleep', start: n.start, end: n.end, open: false, href: '/sleep' });

  fixed.sort((a, b) => a.start - b.start);
  const all: Block[] = [];
  const everyday = (a: number, b: number) => {
    // Ordinary hours are cut at 06, 12 and 18, so a day without training still says something.
    for (const [name, h1, h2] of [['Night', 0, 6], ['Morning', 6, 12], ['Afternoon', 12, 18], ['Evening', 18, 25]] as const) {
      const start = Math.max(a, from + h1 * 60 * MIN);
      const end = Math.min(b, from + h2 * 60 * MIN);
      if (end - start >= 5 * MIN) all.push({ kind: 'everyday', mode: null, name, start, end, open: false, href: null });
    }
  };
  let at = from;
  for (const b of fixed) { everyday(at, b.start); all.push(b); at = Math.max(at, b.end); }
  everyday(at, to);
  // Only this day's share of a night that started yesterday.
  return all.map(({ hr, ...b }) => ({ ...b, ...totals(db, Math.max(from, b.start), Math.min(to, b.end), hr) }));
}

/** One line per part, for the AI. */
export function partsText(parts: Part[], tz: string): string[] {
  const clock = (t: number) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(t);
  return parts.map((p) => [`${clock(p.start)}-${p.open ? 'now' : clock(p.end)} ${p.name}`, p.steps !== null && p.kind !== 'sleep' && `${p.steps} steps`, p.km && p.kind !== 'sleep' && `${p.km} km`, p.kcal !== null && `${p.kcal} kcal`, p.avgHr && `heart rate avg ${p.avgHr} max ${p.maxHr}`].filter(Boolean).join(', '));
}
