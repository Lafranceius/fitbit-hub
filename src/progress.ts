// What a band without a screen cannot show: training by mode, sessions it noticed, progress over
// time, what affects recovery, and when to go to bed. Plain code, no AI.
import { CATALOG, MORNING, bestE1rm, loaded } from '../public/js/strength.js';
import { listActivities, syncedHr } from './activities.js';
import type { DataSource } from './data.js';
import { kvGet, kvSet, type DB } from './db.js';
import type { Vital } from './insights.js';
import type { Exercise, SleepNight } from './normalize.js';
import { addDays } from './time.js';

const DAY = 86_400_000;
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;
const known = new Map(CATALOG.map((c) => [c.id, c]));

// ------------------------------------------------------------------ length and intensity

export interface Session { at: number; end: number; mode: string; minutes: number; effort: number | null; estimated: boolean; load: number | null; avgHr: number | null }

/** Effort 1-10 from average heart rate, for sessions nobody rated. Reads low for lifting and skills. */
export function effortFromHr(avg: number | null, restHr: number, maxHr: number): number | null {
  if (avg == null) return null;
  return Math.min(10, Math.max(1, Math.round(((avg - restHr) / Math.max(1, maxHr - restHr) - 0.2) / 0.07)));
}

export function bandMode(type: string): string {
  if (/JUMP.?ROPE|SKIPPING/i.test(type)) return 'jump-rope';
  if (/RUN|TREADMILL/i.test(type)) return 'run';
  if (/VOLLEY/i.test(type)) return 'beach-volleyball';
  if (/GYMNAST/i.test(type)) return 'gymnastics';
  if (/CALISTHENIC/i.test(type)) return 'calisthenics';
  if (/WEIGHT|STRENGTH|CROSSFIT|KETTLEBELL|POWERLIFT/i.test(type)) return 'gym';
  if (/WALK|HIK/i.test(type)) return 'walk';
  return /BIK|CYCL/i.test(type) ? 'cycling' : 'other';
}

/** Every session once, newest first. Load = effort × minutes, so all modes can be compared. */
export function sessions(db: DB, band: Exercise[], since: number, restHr: number, maxHr: number): Session[] {
  const out: Session[] = [];
  const add = (at: number, end: number, mode: string, seconds: number, rpe: number | null, avgHr: number | null) => {
    if (at < since || out.some((s) => at < s.end && end > s.at)) return;
    const effort = rpe ?? effortFromHr(avgHr, restHr, maxHr);
    const minutes = Math.round(seconds / 60);
    out.push({ at, end, mode, minutes, effort, estimated: rpe == null, load: effort == null || mode === MORNING ? null : effort * minutes, avgHr });
  };
  for (const a of listActivities(db, 300, since)) if (a.endedAt) add(a.startedAt, a.endedAt, a.sport, a.activeS, a.rpe, a.avgHr);
  for (const r of db.prepare('SELECT started_at AS a, ended_at AS b, moving_s AS s, hr FROM runs WHERE started_at >= ?').all(since) as { a: number; b: number; s: number; hr: string | null }[]) {
    const live = r.hr ? (JSON.parse(r.hr) as [number, number][]) : [];
    const hr = live.length > 5 ? live : syncedHr(db, r.a, r.b);
    add(r.a, r.b, 'run', r.s, null, hr.length ? Math.round(mean(hr.map((p) => p[1]))) : null);
  }
  for (const e of band) if (e.start && e.end) add(e.start, e.end, bandMode(e.type), e.activeSeconds ?? (e.end - e.start) / 1000, null, e.avgHr);
  return out.sort((x, y) => y.at - x.at);
}

export function byMode(list: Session[], since: number) {
  const m = new Map<string, Session[]>();
  for (const s of list) if (s.at >= since) m.set(s.mode, [...(m.get(s.mode) ?? []), s]);
  return [...m].map(([mode, v]) => {
    const e = v.filter((s) => s.effort != null && s.minutes > 0);
    const min = e.reduce((a, s) => a + s.minutes, 0);
    return { mode, sessions: v.length, minutes: v.reduce((a, s) => a + s.minutes, 0), load: e.reduce((a, s) => a + s.load!, 0), effort: min ? Math.round((e.reduce((a, s) => a + s.load!, 0) / min) * 10) / 10 : null };
  }).sort((a, b) => b.minutes - a.minutes);
}

// ------------------------------------------------------------------ sessions the band noticed

export interface Noticed { start: number; end: number; avg: number; max: number; guess: string | null }

/** Raised heart rate for 15 minutes or more that nobody has logged. Short dips, such as rest between sets, are allowed. */
export function findEfforts(hr: [number, number][], restHr: number, maxHr: number): Noticed[] {
  const line = restHr + 0.4 * (maxHr - restHr);
  const smooth = hr.map(([t], i) => [t, median(hr.slice(Math.max(0, i - 2), i + 3).map((p) => p[1]))] as const);
  const out: Noticed[] = [];
  let from = -1;
  let last = -1;
  const close = () => {
    if (from >= 0 && smooth[last]![0] - smooth[from]![0] >= 15 * 60_000) {
      const v = hr.slice(from, last + 1).map((p) => p[1]);
      const high = smooth.slice(from, last + 1).filter((p) => p[1] >= line).length;
      if (high / v.length >= 0.55) out.push({ start: smooth[from]![0], end: smooth[last]![0] + 60_000, avg: Math.round(mean(v)), max: Math.round(Math.max(...v)), guess: null });
    }
    from = -1;
  };
  smooth.forEach(([t, b], i) => {
    if (b < line) return;
    if (from >= 0 && t - smooth[last]![0] > 7 * 60_000) close();
    if (from < 0) from = i;
    last = i;
  });
  close();
  return out;
}

export function noticed(db: DB, src: DataSource, today: string, restHr: number, maxHr: number): Noticed[] {
  if (src.demo) return [];
  const since = Date.now() - 3 * DAY;
  const gone = kvGet<number[]>(db, 'band:dismissed') ?? [];
  const busy = [
    ...listActivities(db, 50, since - DAY).map((a) => [a.startedAt, a.endedAt ?? a.updatedAt] as const),
    ...(db.prepare('SELECT started_at AS a, ended_at AS b FROM runs WHERE started_at >= ?').all(since - DAY) as { a: number; b: number }[]).map((r) => [r.a, r.b] as const),
  ];
  const found: Noticed[] = src.exercises(20).flatMap((e) => (e.start && e.end && e.start >= since && e.end - e.start >= 10 * 60_000 ? [{ start: e.start, end: e.end, avg: e.avgHr ?? 0, max: 0, guess: bandMode(e.type) }] : []));
  for (const d of [addDays(today, -2), addDays(today, -1), today]) for (const x of findEfforts(src.heartRate(d), restHr, maxHr)) if (!found.some((f) => x.start < f.end && x.end > f.start)) found.push(x);
  return found.filter((f) => !busy.some(([a, b]) => f.start < b && f.end > a) && !gone.some((t) => t >= f.start - 60_000 && t < f.end)).sort((a, b) => b.start - a.start).slice(0, 5);
}
export function dismiss(db: DB, start: number) {
  kvSet(db, 'band:dismissed', [...(kvGet<number[]>(db, 'band:dismissed') ?? []), start].slice(-100));
}

// ------------------------------------------------------------------ progress

export function progress(db: DB, list: Session[], now: number) {
  const acts = listActivities(db, 500, now - 365 * DAY).reverse();
  const lines = new Map<string, { points: [number, number][]; unit: string }>();
  for (const a of acts) for (const id of new Set(a.sets.map((s) => s.ex))) {
    const ex = known.get(id);
    if (!ex) continue;
    const sets = a.sets.filter((s) => s.ex === id && !s.warmup);
    const top = (k: 'reps' | 'secs' | 'cm' | 'weight') => Math.max(0, ...sets.map((s) => s[k] ?? 0));
    const [value, unit] = loaded(ex) ? [bestE1rm(sets) ?? 0, 'kg, est. 1RM'] : ex.kind === 'time' ? [top('secs'), 's'] : ex.kind === 'jump' ? [top('cm'), 'cm'] : [top('reps'), 'reps'];
    if (!(value > 0)) continue;
    const l = lines.get(id) ?? { points: [], unit };
    l.points.push([a.startedAt, Math.round(value * 10) / 10]);
    lines.set(id, l);
  }
  const exercises = [...lines].map(([id, l]) => {
    const v = l.points.map((p) => p[1]);
    const before = v.slice(0, -1);
    const ex = known.get(id)!;
    return { id, name: ex.name, jump: ex.kind === 'jump', unit: l.unit, points: l.points, best: Math.max(...v), change: v.length > 1 ? Math.round((v.at(-1)! - v[0]!) * 10) / 10 : null, record: before.length > 0 && v.at(-1)! > Math.max(...before) };
  }).sort((a, b) => b.points.at(-1)![0] - a.points.at(-1)![0]);
  const groups = new Map<string, number>();
  for (const a of acts) if (a.startedAt >= now - 7 * DAY) for (const s of a.sets) { const ex = known.get(s.ex); if (ex && !s.warmup) groups.set(ex.group, (groups.get(ex.group) ?? 0) + 1); }
  const weeks = Array.from({ length: 8 }, (_, i) => { const end = now - (7 - i) * 7 * DAY; return { end, load: list.filter((s) => s.at > end - 7 * DAY && s.at <= end).reduce((a, s) => a + (s.load ?? 0), 0) }; });
  return { modes: byMode(list, now - 7 * DAY), weeks, groups: [...groups].map(([name, sets]) => ({ name, sets })).sort((a, b) => b.sets - a.sets), exercises };
}

// ------------------------------------------------------------------ journal

export const TAGS = { alcohol: 'Alcohol', caffeine: 'Late caffeine', 'late-meal': 'Late meal', stress: 'Stress', 'late-training': 'Late training', stretching: 'Stretching', sick: 'Sick' } as const;
export interface Journal { date: string; tags: string[]; sore: number | null }
export function getJournal(db: DB, date: string): Journal | null {
  const r = db.prepare('SELECT json FROM journal WHERE date = ?').get(date) as { json: string } | undefined;
  return r ? { date, ...(JSON.parse(r.json) as Omit<Journal, 'date'>) } : null;
}
export function putJournal(db: DB, date: string, body: unknown): Journal {
  const b = (body && typeof body === 'object' ? body : {}) as { tags?: unknown; sore?: unknown };
  const j = { tags: Array.isArray(b.tags) ? [...new Set(b.tags.filter((t): t is string => typeof t === 'string' && Object.hasOwn(TAGS, t)))] : [], sore: typeof b.sore === 'number' && [0, 1, 2, 3].includes(b.sore) ? b.sore : null };
  db.prepare('INSERT INTO journal (date, json) VALUES (?, ?) ON CONFLICT(date) DO UPDATE SET json = excluded.json').run(date, JSON.stringify(j));
  return { date, ...j };
}

/** The night after days with a tag against the night after days without it. Needs five of each. */
export function effects(db: DB, src: DataSource, today: string) {
  const rows = (db.prepare('SELECT date, json FROM journal WHERE date >= ?').all(addDays(today, -120)) as { date: string; json: string }[]).map((r) => ({ date: r.date, tags: (JSON.parse(r.json) as Journal).tags }));
  if (src.demo || rows.length < 10) return [];
  const t = src.trends(121, today);
  const at = new Map(t.dates.map((d, i) => [d, i]));
  const next = (k: 'hrv' | 'restingHr' | 'sleepHours', date: string) => { const i = at.get(addDays(date, 1)); return i === undefined ? null : t.series[k][i] ?? null; };
  return Object.entries(TAGS).flatMap(([id, label]) => ([['hrv', 'HRV', 'ms'], ['restingHr', 'resting heart rate', 'bpm'], ['sleepHours', 'sleep', 'h']] as const).flatMap(([k, name, unit]) => {
    const pick = (has: boolean) => rows.filter((r) => r.tags.includes(id) === has).map((r) => next(k, r.date)).filter((v): v is number => v != null);
    const [a, b] = [pick(true), pick(false)];
    if (a.length < 5 || b.length < 5) return [];
    const diff = mean(a) - mean(b);
    if (Math.abs(diff) < mean(b) * 0.03) return [];
    return [{ label, name, unit, diff: Math.round(diff * 10) / 10, days: a.length }];
  }));
}

// ------------------------------------------------------------------ sleep and warning signs

/** Tonight's bedtime: your usual wake-up time minus the sleep you need, plus some of what you owe. */
export function bedtime(nights: SleepNight[], needH: number, debtH: number | null): { bed: string; wake: string; hours: number } | null {
  const wakes = nights.filter((n) => n.end && n.isMainSleep !== false && (n.minutesAsleep ?? 0) > 180).slice(0, 14).map((n) => { const d = new Date(n.end!); return d.getHours() * 60 + d.getMinutes(); });
  if (wakes.length < 3) return null;
  const wake = Math.round(median(wakes) / 5) * 5;
  const hours = Math.round((needH + Math.min(1, (debtH ?? 0) / 5)) * 4) / 4;
  const clock = (m: number) => { const x = ((m % 1440) + 1440) % 1440; return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
  return { bed: clock(wake - hours * 60 - 15), wake: clock(wake), hours };
}

/** Two or more night-time signs off in the bad direction. A hint to go easy, not a diagnosis. */
export function warning(vitals: Vital[]): string | null {
  const bad = vitals.filter((v) => (v.state === 'above' && /Resting|Breathing/.test(v.label)) || (v.state === 'below' && /HRV|SpO2/.test(v.label)));
  return bad.length >= 2 ? `${bad.map((v) => `${v.label} is ${v.state} your usual range`).join(', and ')}. That can mean you are getting ill or have done too much. Go easy today.` : null;
}
