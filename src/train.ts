// Goals, routines, exercise history and today's recommended session.
import { nowDoing, sessionLog } from './log.js';
import { CATALOG, MORNING, SET_MODES, TEMPLATES, contacts, modeOf, suggest, targetText } from '../public/js/strength.js';
import { listActivities, type GymSet } from './activities.js';
import { kvGet, kvSet, type DB } from './db.js';
import type { Effort, Insights } from './insights.js';
import type { Exercise } from './normalize.js';
import { byMode, type Journal, type Session } from './progress.js';

const DAY = 86_400_000;
export interface Settings { runs: number; gym: number; plyo: number; sport: number; sleepNeedH: number; barKg: number; maxHr: number | null; goal: string; limits: string; aiApp: string; aiUrl: string }
export const AI_APPS = ['auto', 'builtin', 'openai', 'local', 'claude', 'chatgpt', 'gemini', 'other'];
export const DEFAULTS: Settings = { runs: 2, gym: 2, plyo: 1, sport: 1, sleepNeedH: 8, barKg: 20, maxHr: null, goal: '', limits: '', aiApp: 'auto', aiUrl: '' };
export const getSettings = (db: DB): Settings => ({ ...DEFAULTS, ...kvGet<Partial<Settings>>(db, 'train:settings') });
/** Only https links: this ends up in a link the person taps. */
function httpsUrl(v: string): string {
  try { const u = new URL(v.trim()); return u.protocol === 'https:' && u.href.length <= 300 ? u.href : ''; } catch { return ''; }
}
export function putSettings(db: DB, body: unknown): Settings {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const cur = getSettings(db);
  const num = (k: keyof Settings, lo: number, hi: number) => { const v = Number(b[k]); return b[k] !== undefined && b[k] !== null && b[k] !== '' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : (cur[k] as number); };
  const str = (k: 'goal' | 'limits') => (typeof b[k] === 'string' ? (b[k] as string).slice(0, 300) : cur[k]);
  const s: Settings = { runs: num('runs', 0, 7), gym: num('gym', 0, 7), plyo: num('plyo', 0, 4), sport: num('sport', 0, 7), sleepNeedH: num('sleepNeedH', 5, 11), barKg: num('barKg', 0, 30), maxHr: b.maxHr === null || b.maxHr === '' ? null : b.maxHr === undefined ? cur.maxHr : num('maxHr', 120, 230), goal: str('goal'), limits: str('limits'), aiApp: AI_APPS.includes(b.aiApp as string) ? (b.aiApp as string) : cur.aiApp, aiUrl: typeof b.aiUrl === 'string' ? httpsUrl(b.aiUrl) : cur.aiUrl };
  kvSet(db, 'train:settings', s);
  return s;
}
export function maxHeartRate(db: DB): number {
  const age = Number(kvGet<{ age?: number }>(db, 'meta:profile')?.age);
  return getSettings(db).maxHr ?? (age > 5 ? Math.round(208 - 0.7 * age) : 190);
}

export interface RoutineItem { id: string; sets: number; lo: number; hi: number }
export interface Routine { id: string; name: string; note: string; mode?: string; items: RoutineItem[]; own?: boolean }
const known = new Map(CATALOG.map((c) => [c.id, c]));

export function parseRoutine(id: string, body: unknown): Routine | null {
  const b = body as { name?: unknown; note?: unknown; mode?: unknown; items?: unknown } | null;
  if (!b || !/^[a-z0-9-]{1,60}$/.test(id) || typeof b.name !== 'string' || !b.name.trim() || !Array.isArray(b.items)) return null;
  const items = b.items.slice(0, 15).flatMap((i: Record<string, unknown>): RoutineItem[] => {
    const ex = known.get(String(i?.id));
    if (!ex) return [];
    const int = (v: unknown, d: number, hi: number) => { const x = Math.round(Number(v)); return x >= 1 && x <= hi ? x : d; };
    const lo = int(i.lo, ex.lo, 600);
    return [{ id: ex.id, sets: int(i.sets, 3, 10), lo, hi: Math.max(lo, int(i.hi, ex.hi, 600)) }];
  });
  return items.length ? { id, name: b.name.trim().slice(0, 60), note: typeof b.note === 'string' ? b.note.slice(0, 200) : '', mode: SET_MODES.includes(b.mode as string) ? (b.mode as string) : modeOf(items), items } : null;
}
export function listRoutines(db: DB): Routine[] {
  const own = (db.prepare('SELECT json FROM routines ORDER BY updated_at DESC').all() as { json: string }[]).map((r) => ({ ...(JSON.parse(r.json) as Routine), own: true }));
  return [...own, ...(TEMPLATES as Routine[]).filter((t) => !own.some((o) => o.id === t.id))];
}
/** An AI can ask for 300 jumps in a set. Keep sets and reps near the exercise's normal range. */
export function limitRoutine(r: Routine): Routine {
  return { ...r, items: r.items.map((i) => {
    const c = CATALOG.find((x) => x.id === i.id);
    if (!c) return i;
    const hi = Math.min(i.hi, Math.ceil(c.hi * 1.5));
    return { ...i, sets: Math.min(i.sets, 6), lo: Math.min(i.lo, hi), hi };
  }) };
}
export function saveRoutine(db: DB, r: Routine) {
  db.prepare('INSERT INTO routines (id, json, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at').run(r.id, JSON.stringify(r), Date.now());
}

export type History = Record<string, { at: number; sport: string; sets: GymSet[] }[]>;
/** Last eight sessions per exercise, newest first. Quick morning sets are counted apart, or they would push the workouts out. */
export function exerciseHistory(db: DB, exceptId?: string): History {
  const out: History = {};
  for (const a of listActivities(db, 200, Date.now() - 365 * DAY)) {
    if (a.id === exceptId) continue;
    for (const ex of new Set(a.sets.map((s) => s.ex))) {
      const h = (out[ex] ??= []);
      if (h.filter((x) => (x.sport === MORNING) === (a.sport === MORNING)).length < 8) h.push({ at: a.startedAt, sport: a.sport, sets: a.sets.filter((s) => s.ex === ex) });
    }
  }
  return out;
}

export type Kind = 'run' | 'gym' | 'plyo' | 'sport';
export interface Done { at: number; kind: Kind; hard: boolean }
const isRun = (type: string) => /RUN|TREADMILL/i.test(type);
const isGym = (type: string) => /WEIGHT|STRENGTH|CROSSFIT|KETTLEBELL|POWERLIFTING/i.test(type);
const isQuiet = (type: string) => /WALK|YOGA|STRETCH|MEDITAT|PILATES/i.test(type);

/** What was done lately, from the phone and the watch. The same session recorded by both counts once. */
export function recentSessions(db: DB, watch: Exercise[], since: number): Done[] {
  const spans: { a: number; b: number; d: Done }[] = [];
  const add = (a: number, b: number, kind: Kind, hard: boolean) => { if (a >= since && !spans.some((s) => a < s.b && b > s.a)) spans.push({ a, b, d: { at: a, kind, hard } }); };
  for (const a of listActivities(db, 100, since)) {
    const jumps = a.sets.filter((s) => known.get(s.ex)?.kind === 'jump').length;
    const kind: Kind = a.sport === 'plyometrics' ? 'plyo' : SET_MODES.includes(a.sport) ? (jumps > a.sets.length / 2 ? 'plyo' : 'gym') : a.sport === 'run' ? 'run' : 'sport';
    if (a.sport === 'walk' || a.sport === 'yoga' || a.sport === MORNING || (!a.sets.length && a.activeS < 600)) continue;
    add(a.startedAt, a.endedAt ?? a.updatedAt, kind, (a.rpe ?? 6) >= 7);
  }
  for (const r of db.prepare('SELECT started_at AS a, ended_at AS b FROM runs WHERE started_at >= ?').all(since) as { a: number; b: number }[]) add(r.a, r.b, 'run', false);
  for (const e of watch) if (e.start && e.end && !isQuiet(e.type)) add(e.start, e.end, isRun(e.type) ? 'run' : isGym(e.type) ? 'gym' : 'sport', (e.azm ?? 0) >= 40);
  return spans.map((s) => s.d).sort((x, y) => y.at - x.at);
}

export function runEfforts(db: DB, watch: Exercise[], since: number): Effort[] {
  const own = (db.prepare('SELECT started_at, distance_m, moving_s FROM runs WHERE started_at >= ?').all(since) as { started_at: number; distance_m: number; moving_s: number }[]).map((r) => ({ at: r.started_at, km: r.distance_m / 1000, seconds: r.moving_s }));
  return [...own, ...watch.filter((e) => isRun(e.type) && e.start && e.start >= since && e.distanceKm && e.activeSeconds).map((e) => ({ at: e.start!, km: e.distanceKm!, seconds: e.activeSeconds! }))];
}

export interface Plan { kind: Kind | 'rest' | 'easy'; title: string; detail: string; why: string[]; link: string }
const LABEL: Record<Kind, string> = { run: 'run', gym: 'strength', plyo: 'jump', sport: 'sport' };

export function dayPlan(done: Done[], s: Settings, ins: Pick<Insights, 'readiness' | 'load' | 'running'>, now: number, today?: Journal | null): { plan: Plan; week: { kind: Kind; done: number; goal: number }[] } {
  const inWeek = done.filter((d) => now - d.at < 7 * DAY);
  const week = (['run', 'gym', 'plyo', 'sport'] as Kind[]).map((kind) => ({ kind, done: inWeek.filter((d) => d.kind === kind).length, goal: { run: s.runs, gym: s.gym, plyo: s.plyo, sport: s.sport }[kind] })).filter((w) => w.goal > 0 || w.done > 0);
  const hours = (kind: Kind) => { const d = done.find((x) => x.kind === kind); return d ? (now - d.at) / 3600_000 : Infinity; };
  const score = ins.readiness.score;
  const why: string[] = [];
  if (score != null) why.push(`Readiness ${score}`);
  if (ins.load.ratio != null && ins.load.ratio > 1.3) why.push(`This week's load is ${Math.round(ins.load.ratio * 100)}% of normal`);
  if (today?.tags.includes('sick')) return { week, plan: { kind: 'rest', title: 'Rest today', detail: 'You said you are sick. Training can wait until you feel well.', why, link: '/live?sport=walk' } };
  const sore = today?.sore === 3;
  if (sore) why.push('Very sore');
  if (score != null && score < 40) return { week, plan: { kind: 'rest', title: 'Take it easy today', detail: 'Walk, stretch, go to bed early. If you train, keep it light and stop early.', why, link: '/live?sport=walk' } };
  if (done.some((d) => now - d.at < 14 * 3600_000 && now - d.at > 0 && d.hard)) return { week, plan: { kind: 'easy', title: 'You have trained hard already', detail: 'Rest, or an easy walk.', why: [...why, 'Hard session in the last 14 hours'], link: '/live?sport=walk' } };
  // Jumps and beach volleyball load the same tendons, so jumps keep 48 h from both.
  const allowed = week.filter((w) => w.done < w.goal && !(sore && w.kind !== 'run') && hours(w.kind) > (w.kind === 'gym' || w.kind === 'plyo' ? 40 : 18) && (w.kind !== 'plyo' || (hours('sport') > 40 && (score == null || score >= 50))));
  const pick = allowed.sort((a, b) => b.goal - b.done - (a.goal - a.done) || hours(b.kind) - hours(a.kind))[0];
  if (!pick) return { week, plan: { kind: 'easy', title: week.some((w) => w.done < w.goal) ? 'Recovery day' : 'Weekly goals done', detail: 'Easy movement or rest. The next session is better if you are fresh.', why, link: '/live?sport=walk' } };
  why.push(`${pick.done} of ${pick.goal} ${LABEL[pick.kind]} sessions in the last 7 days`);
  const p = ins.running?.paces;
  const fmt = (x: number) => `${Math.floor(x / 60)}:${String(x % 60).padStart(2, '0')}`;
  if (pick.kind === 'run') {
    const fast = (score == null || score >= 65) && pick.done > 0 && !inWeek.some((d) => d.kind === 'run' && d.hard) && !(ins.load.ratio != null && ins.load.ratio > 1.2);
    return { week, plan: fast
      ? { kind: 'run', title: 'Interval run', detail: `10 min easy, then 5 × 3 min hard${p ? ` at ${fmt(p.intervals[0]!)}–${fmt(p.intervals[1]!)} /km` : ''} with 2 min easy between, 5 min easy.`, why, link: '/run' }
      : { kind: 'run', title: 'Easy run', detail: `30–45 min where you can talk in full sentences${p ? `, about ${fmt(p.easy[0]!)}–${fmt(p.easy[1]!)} /km` : ''}.`, why, link: '/run' } };
  }
  if (pick.kind === 'gym') return { week, plan: { kind: 'gym', title: 'Strength', detail: 'Gym, calisthenics or gymnastics. Your next targets are ready.', why, link: '/live?sport=gym' } };
  if (pick.kind === 'plyo') return { week, plan: { kind: 'plyo', title: 'Jump training', detail: '20–25 min, fresh legs, full rest between sets. Stop when jumps get lower.', why, link: '/live?sport=plyometrics' } };
  return { week, plan: { kind: 'sport', title: 'Beach volleyball', detail: 'Or any other sport. Start it here so length and effort count.', why, link: '/live?sport=beach-volleyball' } };
}

/** A few hundred tokens that describe the person's training. No names, places or raw data. */
export function trainingSummary(db: DB, ins: Insights, done: Done[], plan: Plan, today: string, list: Session[] = [], journal: Journal | null = null, tz = 'UTC', parts: string[] = []): string {
  const s = getSettings(db);
  const L: string[] = [`Date ${today}. Max HR ${ins.maxHr}, resting ${ins.restHr}. Weekly goals: ${s.runs} runs, ${s.gym} strength, ${s.plyo} jump, ${s.sport} other sport.`];
  if (s.goal) L.push(`Goal: ${s.goal}`);
  if (s.limits) L.push(`Injuries and limits: ${s.limits}`);
  if (ins.demo) L.push('No band data yet.');
  else {
    const r = ins.readiness;
    L.push(r.score == null ? `Readiness: unknown (${r.missing})` : `Readiness ${r.score}/100: ${r.parts.map((p) => `${p.label} ${p.text}`).join('; ')}`);
    if (ins.nightOf !== ins.date) L.push(`No sleep recorded for today yet: sleep and body signals are from the night that ended ${ins.nightOf}.`);
    if (ins.vitals.length) L.push(`Last night: ${ins.vitals.map((v) => `${v.label} ${v.value} ${v.unit}${v.low == null ? '' : ` (usual ${v.low}-${v.high})`}`).join(', ')}`);
    if (ins.sleep.score) L.push(`Sleep score ${ins.sleep.score.score}/100${ins.sleep.debtH != null ? `, 7-night debt ${ins.sleep.debtH} h` : ''}`);
    if (ins.load.ratio != null) L.push(`Cardio load 7 days ${ins.load.week}, target ${ins.load.target!.join('-')}`);
  }
  const ago = (t: number) => `${Math.floor((Date.now() - t) / DAY)}d ago`;
  if (done.length) L.push(`Sessions, last 14 days: ${done.slice(0, 14).map((d) => `${d.kind}${d.hard ? ' (hard)' : ''} ${ago(d.at)}`).join(', ')}`);
  const doing = nowDoing(db);
  if (doing) L.push(`IN PROGRESS RIGHT NOW: ${doing}`);
  if (parts.length) L.push('Today, part by part (from the band, up to its last sync):', ...parts.map((x) => `- ${x}`));
  const log = sessionLog(db, 5, tz, Date.now() - 14 * DAY);
  if (log.length) L.push('Latest sessions:', ...log.map((x) => `- ${x}`));
  const modes = byMode(list, Date.now() - 7 * DAY);
  if (modes.length) {
    const before = list.filter((x) => Date.now() - x.at > 7 * DAY && Date.now() - x.at < 28 * DAY).reduce((a, x) => a + (x.load ?? 0), 0) / 3;
    L.push(`Last 7 days (load = effort x minutes): ${modes.map((m) => `${m.mode} ${m.sessions}x ${m.minutes} min${m.effort ? `, effort ${m.effort}` : ''}, load ${m.load}`).join('; ')}.${before ? ` Usual week: load ${Math.round(before)}.` : ''}`);
  }
  if (journal && (journal.tags.length || journal.sore != null)) L.push(`Journal today: ${[journal.sore != null ? `soreness ${journal.sore}/3` : '', ...journal.tags].filter(Boolean).join(', ')}`);
  const pace = (x: number) => `${Math.floor(x / 60)}:${String(Math.round(x % 60)).padStart(2, '0')}/km`;
  if (ins.running) L.push(`Best recent run ${ins.running.from.km.toFixed(1)} km at ${pace(ins.running.from.seconds / ins.running.from.km)}. Easy pace ${ins.running.paces.easy.map((x) => pace(x!)).join(' to ')}.`);
  const hist = Object.entries(exerciseHistory(db)).map(([id, h]) => [id, h.filter((x) => x.sport !== MORNING)] as const).filter(([, h]) => h.length).sort((a, b) => b[1][0]!.at - a[1][0]!.at).slice(0, 16);
  if (hist.length) L.push('Exercises (last session, then the next target from the rules engine):');
  for (const [id, h] of hist) {
    const ex = known.get(id);
    if (!ex) continue;
    const set = (x: GymSet) => (ex.kind === 'time' ? `${x.secs}s` : ex.kind === 'jump' ? `${x.reps}${x.cm ? `@${x.cm}cm` : ''}` : `${x.weight ?? 0}x${x.reps}${x.rir != null ? `(${x.rir} left)` : ''}`);
    L.push(`- ${ex.name} ${ago(h[0]!.at)}: ${h[0]!.sets.filter((x) => !x.warmup).map(set).join(', ')}. Next: ${targetText(ex, suggest(ex, h, { readiness: ins.readiness.score }))}`);
  }
  const jumps = listActivities(db, 50, Date.now() - 7 * DAY).reduce((a, x) => a + contacts(x.sets.filter((y) => known.get(y.ex)?.kind === 'jump')), 0);
  if (jumps) L.push(`Jump contacts in 7 days: ${jumps}`);
  L.push(`Suggested today: ${plan.title}. ${plan.detail}`);
  return L.join('\n');
}
