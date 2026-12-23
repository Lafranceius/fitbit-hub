// Readiness, sleep score, cardio load, vitals and race paces, worked out from the stored data.
// These are this app's own formulas, not Google's. A score needs a personal baseline first, and
// says what is missing instead of guessing.
import type { DataSource } from './data.js';
import type { SleepNight } from './normalize.js';
import { bedtime, warning } from './progress.js';
import { addDays } from './time.js';

/** Nights with the band before anything is judged, last night included. */
export const BASELINE_NIGHTS = 5;
const BEFORE = BASELINE_NIGHTS - 1;
const LOAD_DAYS = 14;
const clamp = (v: number, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, v));
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
const sd = (a: number[]) => { const m = mean(a); return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / Math.max(1, a.length - 1)); };
const nums = (a: (number | null | undefined)[]) => a.filter((v): v is number => v != null && Number.isFinite(v));
const r1 = (v: number) => Math.round(v * 10) / 10;

export interface Zone { name: string; min: number; max: number }

export function defaultZones(maxHr: number): Zone[] {
  const at = (f: number) => Math.round(maxHr * f);
  return [{ name: 'Light', min: 30, max: at(0.6) - 1 }, { name: 'Moderate', min: at(0.6), max: at(0.75) - 1 }, { name: 'Vigorous', min: at(0.75), max: at(0.88) - 1 }, { name: 'Peak', min: at(0.88), max: 250 }];
}

/** Zones as Google calculated them, from a daily-heart-rate-zones point. */
export function readZones(point: unknown): Zone[] | null {
  const z = (point as { dailyHeartRateZones?: { heartRateZones?: unknown } } | null)?.dailyHeartRateZones?.heartRateZones;
  if (!Array.isArray(z)) return null;
  const out = z.map((x: Record<string, unknown>) => {
    const n = String(x.heartRateZoneType ?? '');
    return { name: n.charAt(0) + n.slice(1).toLowerCase(), min: Number(x.minBeatsPerMinute), max: Number(x.maxBeatsPerMinute) };
  }).filter((x) => x.name && Number.isFinite(x.min) && Number.isFinite(x.max));
  return out.length ? out.sort((a, b) => a.min - b.min) : null;
}

/** Banister TRIMP from one-minute heart rate. Under 35% of heart rate reserve is daily life and counts as zero. */
export function trimp(hr: [number, number][], restHr: number, maxHr: number): number {
  let sum = 0;
  for (const [, b] of hr) {
    const x = Math.min(1, (b - restHr) / Math.max(1, maxHr - restHr));
    if (x >= 0.35) sum += x * 0.64 * Math.exp(1.92 * x);
  }
  return Math.round(sum);
}

/** 50 points for length, 25 for the deep + REM share, 25 for how unbroken it was. */
export function sleepScore(s: SleepNight | null, needH: number): { score: number; duration: number; depth: number; continuity: number } | null {
  if (!s || s.minutesAsleep == null || s.minutesAsleep < 60) return null;
  const good = s.stages ? s.stages.deep + s.stages.rem : 0;
  const total = good + (s.stages?.light ?? 0);
  const duration = Math.round(50 * Math.min(1, s.minutesAsleep / (needH * 60)));
  const depth = Math.round(good > 0 ? 25 * Math.min(1, good / total / 0.42) : 17); // no stages: neutral
  const continuity = Math.round(25 * clamp(((s.efficiency ?? 85) - 70) / 25, 0, 1));
  return { score: duration + depth + continuity, duration, depth, continuity };
}

/** Hours short over the last seven recorded nights. A long night pays back a short one. */
export function sleepDebt(nights: SleepNight[], needH: number): number | null {
  const v = nums(nights.slice(0, 7).map((n) => n.minutesAsleep));
  return v.length < 3 ? null : r1(Math.max(0, v.reduce((a, m) => a + (needH - m / 60), 0)));
}

export interface Readiness {
  score: number | null;
  level: 'ready' | 'steady' | 'recover' | null;
  parts: { label: string; score: number; text: string }[];
  missing: string | null;
  /** Nights with a body signal so far, up to what a baseline needs. */
  nights: number;
}

/** Series end with today. */
export function readiness(i: { hrv: (number | null)[]; rhr: (number | null)[]; sleepH: (number | null)[]; needH: number; loadRatio: number | null }): Readiness {
  const parts: { label: string; score: number; text: string; w: number; body?: boolean }[] = [];
  const split = (a: (number | null)[]) => ({ today: a.at(-1) ?? null, base: nums(a.slice(0, -1)).slice(-30) });
  const hrv = split(i.hrv);
  const rhr = split(i.rhr);
  const slept = i.sleepH.at(-1) ?? null;
  if (hrv.today && hrv.base.length >= BEFORE) {
    const logs = hrv.base.map((v) => Math.log(Math.max(1, v)));
    const z = (Math.log(hrv.today) - mean(logs)) / Math.max(0.08, sd(logs));
    parts.push({ label: 'HRV', score: clamp(68 + 18 * z), w: 0.4, body: true, text: `${r1(hrv.today)} ms, usually ${r1(Math.exp(mean(logs)))}` });
  }
  if (rhr.today && rhr.base.length >= BEFORE) {
    const z = (rhr.today - mean(rhr.base)) / Math.max(1.5, sd(rhr.base));
    parts.push({ label: 'Resting heart rate', score: clamp(68 - 18 * z), w: 0.2, body: true, text: `${Math.round(rhr.today)} bpm, usually ${Math.round(mean(rhr.base))}` });
  }
  if (slept != null) {
    const before = nums(i.sleepH.slice(-4, -1));
    const blend = before.length ? 0.7 * slept + 0.3 * mean(before) : slept;
    parts.push({ label: 'Sleep', score: clamp((blend / i.needH - 0.5) * 200), w: 0.3, text: `${r1(slept)} h of ${i.needH} h` });
  }
  if (i.loadRatio != null) parts.push({ label: 'Recent load', score: clamp(i.loadRatio <= 1 ? 85 : 85 - (i.loadRatio - 1) * 90), w: 0.1, text: `${Math.round(i.loadRatio * 100)}% of a normal week` });
  const out = parts.map((p) => ({ label: p.label, score: Math.round(p.score), text: p.text }));
  const nights = Math.min(BASELINE_NIGHTS, Math.max(hrv.base.length + (hrv.today ? 1 : 0), rhr.base.length + (rhr.today ? 1 : 0)));
  if (slept == null || !parts.some((p) => p.body)) {
    const left = BASELINE_NIGHTS - nights;
    return { score: null, level: null, parts: out, missing: left > 0 ? `Learning your normal. Sleep with the band on for ${left} more night${left === 1 ? '' : 's'}.` : 'Nothing from last night yet.', nights };
  }
  const score = Math.round(parts.reduce((a, p) => a + p.score * p.w, 0) / parts.reduce((a, p) => a + p.w, 0));
  return { score, level: score >= 65 ? 'ready' : score >= 40 ? 'steady' : 'recover', parts: out, missing: null, nights };
}

export interface Load { days: { date: string; load: number | null }[]; week: number | null; ratio: number | null; target: [number, number] | null; missing: string | null }

/** The last seven days against an average week of the last 28 days. */
export function loadSummary(days: Load['days']): Load {
  const known = nums(days.slice(-28).map((d) => d.load));
  const last = nums(days.slice(-7).map((d) => d.load));
  const week = last.length ? last.reduce((a, b) => a + b, 0) : null;
  const left = LOAD_DAYS - known.length;
  if (left > 0 || week === null) return { days, week, ratio: null, target: null, missing: `A weekly target needs ${left} more day${left === 1 ? '' : 's'} of heart rate.` };
  const usual = mean(known) * 7;
  if (usual < 30) return { days, week, ratio: null, target: null, missing: 'Too little cardio lately to set a target from.' };
  return { days, week, ratio: Math.round((week / usual) * 100) / 100, target: [Math.round(usual * 0.8), Math.round(usual * 1.3)], missing: null };
}

export interface Vital { label: string; unit: string; value: number; low: number | null; high: number | null; state: 'usual' | 'above' | 'below' | 'learning' }
export function vital(label: string, unit: string, series: (number | null)[], minBand: number): Vital | null {
  const value = series.at(-1);
  if (value == null) return null;
  const base = nums(series.slice(0, -1)).slice(-30);
  if (base.length < BEFORE) return { label, unit, value, low: null, high: null, state: 'learning' };
  const m = mean(base);
  const band = Math.max(minBand, 2 * sd(base));
  return { label, unit, value, low: r1(m - band), high: r1(m + band), state: value > m + band ? 'above' : value < m - band ? 'below' : 'usual' };
}

export interface Effort { at: number; km: number; seconds: number }
/** Riegel's formula from the best recent run, for distances up to four times the longest one. */
export function racePredictions(efforts: Effort[]) {
  const ok = efforts.filter((e) => e.km >= 2 && e.seconds / e.km > 150 && e.seconds / e.km < 900);
  if (!ok.length) return null;
  const at = (km: number, e: Effort) => e.seconds * (km / e.km) ** 1.06;
  const best = ok.reduce((a, b) => (at(5, b) < at(5, a) ? b : a));
  const longest = Math.max(...ok.map((e) => e.km));
  const pace = (f: number) => Math.round((at(5, best) / 5) * f);
  return {
    from: best,
    races: ([['5 km', 5], ['10 km', 10], ['Half marathon', 21.0975], ['Marathon', 42.195]] as [string, number][]).filter(([, km]) => km <= longest * 4).map(([name, km]) => ({ name, seconds: Math.round(at(km, best)) })),
    paces: { easy: [pace(1.25), pace(1.4)], tempo: [pace(1.05), pace(1.1)], intervals: [pace(0.96), pace(1)] },
  };
}

export interface Person { maxHr: number; sleepNeedH: number }

export function buildInsights(src: DataSource, date: string, person: Person, efforts: Effort[]) {
  const night = src.nightOf(date);
  const t = src.trends(31, night);
  const s = t.series;
  const nights = src.sleeps(31, night);
  const need = person.sleepNeedH;
  const rest = nums(s.restingHr).slice(-7);
  const restHr = rest.length ? Math.round(mean(rest)) : 60;
  const load = loadSummary(Array.from({ length: 28 }, (_, i) => addDays(date, i - 27)).map((d) => {
    const hr = src.heartRate(d);
    return { date: d, load: hr.length < 60 ? null : trimp(hr, restHr, person.maxHr) };
  }));
  const zones = src.zones(date) ?? defaultZones(person.maxHr);
  const hr = src.heartRate(date);
  const vitals = [vital('HRV', 'ms', s.hrv, 5), vital('Resting heart rate', 'bpm', s.restingHr, 3), vital('Breathing rate', '/min', s.breathingRate, 1), vital('SpO2', '%', s.spo2, 1.5)].filter((v): v is Vital => v !== null);
  return {
    date, nightOf: night, demo: src.demo, restHr, maxHr: person.maxHr,
    readiness: readiness({ hrv: s.hrv, rhr: s.restingHr, sleepH: s.sleepHours, needH: need, loadRatio: load.ratio }),
    sleep: { score: sleepScore(nights.find((n) => n.date === night) ?? null, need), needH: need, debtH: sleepDebt(nights, need), tonight: bedtime(nights, need, sleepDebt(nights, need)) },
    load,
    zones: zones.map((z) => ({ ...z, minutes: hr.filter(([, b]) => Math.round(b) >= z.min && Math.round(b) <= z.max).length })),
    vitals,
    warning: warning(vitals),
    running: racePredictions(efforts),
  };
}
export type Insights = ReturnType<typeof buildInsights>;
