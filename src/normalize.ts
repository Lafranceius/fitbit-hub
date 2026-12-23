// Turns raw Google Health API JSON into the small numbers the dashboard shows.
//
// The API docs only show full examples for a few types (steps, exercise, sleep stages), so the
// readers here are deliberately tolerant: they look for the value object under the camelCase type
// name, then pick the first numeric field whose key matches a preference list, skipping time
// fields. The raw JSON is always kept, so a mapping can be fixed later without re-syncing.
import { camel } from './google/catalog.js';
import { civilToDate, durationSeconds } from './time.js';

type Json = Record<string, unknown>;

const TIME_KEYS = /^(interval|sampleTime|civilStartTime|civilEndTime|civilTime|startTime|endTime|physicalTime|date|time|.*UtcOffset|utcOffset|dataSource|name|eventTime|exerciseEvents|civilStart|civilEnd)$/;

/** The object that holds a point's values, e.g. point.steps for a steps point. */
export function valueObject(type: string, point: unknown): Json | null {
  if (!point || typeof point !== 'object') return null;
  const p = point as Json;
  const direct = p[camel(type)];
  if (direct && typeof direct === 'object') return direct as Json;
  for (const [k, v] of Object.entries(p)) {
    if (TIME_KEYS.test(k)) continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Json;
  }
  return p;
}

export interface Leaf { path: string; key: string; value: number }

/** All numeric leaves (numbers or numeric strings), skipping time structures. */
export function numericLeaves(obj: unknown, prefix = '', out: Leaf[] = [], depth = 0): Leaf[] {
  if (!obj || typeof obj !== 'object' || depth > 6) return out;
  for (const [k, v] of Object.entries(obj as Json)) {
    if (TIME_KEYS.test(k)) continue;
    const path = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'number' && Number.isFinite(v)) out.push({ path, key: k, value: v });
    else if (typeof v === 'string' && /^-?\d+(\.\d+)?(e-?\d+)?$/i.test(v)) out.push({ path, key: k, value: Number(v) });
    else if (v && typeof v === 'object' && !Array.isArray(v)) numericLeaves(v, path, out, depth + 1);
  }
  return out;
}

/** First numeric leaf whose key matches the earliest regex in `prefer`; falls back to the first leaf. */
export function pickNumber(obj: unknown, prefer: RegExp[] = [], fallback = true): Leaf | null {
  const leaves = numericLeaves(obj);
  for (const re of prefer) {
    const hit = leaves.find((l) => re.test(l.key)) ?? leaves.find((l) => re.test(l.path));
    if (hit) return hit;
  }
  return fallback ? leaves[0] ?? null : null;
}

// ---------- times ----------

export interface PointTimes { start: number | null; end: number | null; date: string | null }

function parseTs(v: unknown): number | null {
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

export function pointTimes(type: string, point: unknown): PointTimes {
  const v = valueObject(type, point) ?? {};
  const interval = (v.interval ?? (point as Json | null)?.interval) as Json | undefined;
  if (interval && typeof interval === 'object') {
    const start = parseTs(interval.startTime);
    const end = parseTs(interval.endTime);
    const date = civilToDate((interval.civilStartTime as Json | undefined)?.date) ?? (start ? new Date(start).toISOString().slice(0, 10) : null);
    return { start, end, date };
  }
  const st = v.sampleTime as Json | undefined;
  if (st && typeof st === 'object') {
    const t = parseTs(st.physicalTime);
    const date = civilToDate((st.civilTime as Json | undefined)?.date) ?? (t ? new Date(t).toISOString().slice(0, 10) : null);
    return { start: t, end: t, date };
  }
  if (v.date) {
    const date = typeof v.date === 'string' ? v.date.slice(0, 10) : civilToDate(v.date);
    return { start: null, end: null, date };
  }
  return { start: null, end: null, date: null };
}

/** Date of a dailyRollUp window. */
export function rollupDate(r: unknown): string | null {
  const o = r as Json | null;
  const cs = o?.civilStartTime as Json | undefined;
  return civilToDate(cs?.date) ?? null;
}

// ---------- unit-aware readers ----------

/** Kilometres from a distance-ish leaf (key names carry the unit). */
export function toKm(leaf: Leaf | null): number | null {
  if (!leaf) return null;
  const k = leaf.key.toLowerCase();
  if (k.includes('millimeter')) return leaf.value / 1e6;
  if (k.includes('centimeter')) return leaf.value / 1e5;
  if (k.includes('kilometer')) return leaf.value;
  if (k.includes('meter')) return leaf.value / 1000;
  if (k.includes('mile')) return leaf.value * 1.609344;
  return leaf.value > 1e5 ? leaf.value / 1e6 : leaf.value / 1000;
}

export function toKg(leaf: Leaf | null): number | null {
  if (!leaf) return null;
  const k = leaf.key.toLowerCase();
  if (k.includes('kilogram')) return leaf.value;
  if (k.includes('gram')) return leaf.value / 1000;
  if (k.includes('pound')) return leaf.value * 0.45359237;
  return leaf.value > 500 ? leaf.value / 1000 : leaf.value;
}

export function toMl(leaf: Leaf | null): number | null {
  if (!leaf) return null;
  const k = leaf.key.toLowerCase();
  if (k.includes('milliliter')) return leaf.value;
  if (k.includes('liter')) return leaf.value * 1000;
  if (k.includes('ounce')) return leaf.value * 29.5735;
  return leaf.value;
}

/** Daily value for one metric, from a dailyRollUp window or a daily/sample point. */
export const METRIC_READERS: Record<string, (type: string, raw: unknown) => number | null> = {
  steps: (t, r) => pickNumber(valueObject(t, r), [/countSum/i, /count/i])?.value ?? null,
  distance: (t, r) => toKm(pickNumber(valueObject(t, r), [/sum/i, /millimeters|meters/i])),
  floors: (t, r) => pickNumber(valueObject(t, r), [/countSum/i, /sum/i, /count|floors/i])?.value ?? null,
  altitude: (t, r) => toKm(pickNumber(valueObject(t, r), [/gain.*sum|sum/i, /millimeters|meters/i])),
  'total-calories': (t, r) => pickNumber(valueObject(t, r), [/kcal.*sum|sum.*kcal/i, /sum/i, /kcal|calories/i])?.value ?? null,
  'active-energy-burned': (t, r) => pickNumber(valueObject(t, r), [/kcal.*sum|sum.*kcal/i, /sum/i, /kcal|calories/i])?.value ?? null,
  'active-minutes': (t, r) => {
    // Light is strolling around; Google's own active minutes start at moderate.
    // One entry per activity level: { activeMinutesRollupByActivityLevel: [{ activityLevel, activeMinutesSum }] }
    const levels = valueObject(t, r)?.activeMinutesRollupByActivityLevel;
    if (Array.isArray(levels)) return levels.reduce((a: number, l) => a + (l?.activityLevel === 'LIGHT' ? 0 : Number(l?.activeMinutesSum) || 0), 0);
    return pickNumber(valueObject(t, r), [/total|sum/i, /minutes/i])?.value ?? null;
  },
  'active-zone-minutes': (t, r) => {
    const v = valueObject(t, r);
    const total = pickNumber(v, [/total|activeZoneMinutesSum/i], false);
    if (total) return total.value;
    const zones = numericLeaves(v).filter((l) => /sum/i.test(l.key)); // one sum per heart zone
    return zones.length ? zones.reduce((a, l) => a + l.value, 0) : pickNumber(v, [/minutes/i])?.value ?? null;
  },
  'heart-rate': (t, r) => pickNumber(valueObject(t, r), [/avg|average|mean/i, /beatsPerMinute|bpm/i])?.value ?? null,
  'heart-rate-min': (t, r) => pickNumber(valueObject(t, r), [/min/i], false)?.value ?? null,
  'heart-rate-max': (t, r) => pickNumber(valueObject(t, r), [/max/i], false)?.value ?? null,
  'daily-resting-heart-rate': (t, r) => pickNumber(valueObject(t, r), [/beatsPerMinute|bpm|restingHeartRate|rate/i])?.value ?? null,
  'daily-heart-rate-variability': (t, r) => pickNumber(valueObject(t, r), [/rmssd/i, /average|avg|daily/i, /milli/i])?.value ?? null,
  'daily-oxygen-saturation': (t, r) => pickNumber(valueObject(t, r), [/average|avg|mean/i, /percent/i])?.value ?? null,
  'daily-respiratory-rate': (t, r) => pickNumber(valueObject(t, r), [/breathsPerMinute|rate/i])?.value ?? null,
  'daily-sleep-temperature-derivations': (t, r) => pickNumber(valueObject(t, r), [/relative|delta|deviation|variation/i, /celsius/i])?.value ?? null,
  'daily-vo2-max': (t, r) => pickNumber(valueObject(t, r), [/vo2/i, /ml|max|value/i])?.value ?? null,
  'vo2-max': (t, r) => pickNumber(valueObject(t, r), [/vo2/i, /ml|max|value/i])?.value ?? null,
  weight: (t, r) => toKg(pickNumber(valueObject(t, r), [/kilogram|grams|weight/i])),
  'body-fat': (t, r) => pickNumber(valueObject(t, r), [/percent/i])?.value ?? null,
  'hydration-log': (t, r) => toMl(pickNumber(valueObject(t, r), [/milliliter|liter|volume|amount/i])),
};

export function readMetric(metric: string, raw: unknown, type = metric): number | null {
  const fn = METRIC_READERS[metric];
  if (!fn) return pickNumber(valueObject(type, raw))?.value ?? null;
  const v = fn(type, raw);
  return v === null || !Number.isFinite(v) ? null : v;
}

// ---------- sessions ----------

export type Stage = 'deep' | 'light' | 'rem' | 'awake';
const STAGE_NAMES: Record<string, Stage> = { DEEP: 'deep', LIGHT: 'light', REM: 'rem', AWAKE: 'awake', WAKE: 'awake', RESTLESS: 'awake', ASLEEP: 'light' };

export interface SleepNight {
  id: string;
  date: string | null; // local date the night ended
  start: number | null;
  end: number | null;
  minutesAsleep: number | null;
  minutesAwake: number | null;
  minutesInBed: number | null;
  stages: Record<Stage, number> | null;
  isMainSleep: boolean | null;
  efficiency: number | null;
}

function stageMinutes(o: Json): number | null {
  for (const k of ['minutes', 'minutesTotal', 'durationMinutes', 'totalMinutes', 'minutesInStage']) {
    const n = Number(o[k]);
    if (o[k] !== undefined && Number.isFinite(n)) return n;
  }
  const d = durationSeconds(o.duration ?? o.totalDuration);
  if (d !== null) return d / 60;
  const iv = (o.interval ?? o) as Json;
  const s = parseTs(iv.startTime);
  const e = parseTs(iv.endTime);
  return s !== null && e !== null ? (e - s) / 60000 : null;
}

function collectStages(node: unknown, out: Json[], depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return;
  if (Array.isArray(node)) {
    for (const n of node) collectStages(n, out, depth + 1);
    return;
  }
  const o = node as Json;
  const t = o.type ?? o.stage ?? o.sleepStageType ?? o.stageType;
  if (typeof t === 'string' && STAGE_NAMES[t.toUpperCase()]) out.push(o);
  for (const [k, v] of Object.entries(o)) if (k !== 'interval' && v && typeof v === 'object') collectStages(v, out, depth + 1);
}

function sumStages(items: Json[]): Record<Stage, number> | null {
  if (!items.length) return null;
  const sum: Record<Stage, number> = { deep: 0, light: 0, rem: 0, awake: 0 };
  let any = false;
  for (const o of items) {
    const t = String(o.type ?? o.stage ?? o.sleepStageType ?? o.stageType).toUpperCase();
    const m = stageMinutes(o);
    const st = STAGE_NAMES[t];
    if (st && m !== null) { sum[st] += m; any = true; }
  }
  return any ? sum : null;
}

export function normalizeSleep(point: unknown, tzDate: (ts: number) => string): SleepNight {
  const p = point as Json;
  const v = valueObject('sleep', point) ?? {};
  const { start, end } = pointTimes('sleep', point);
  const summary = (v.summary ?? {}) as Json;

  // Prefer the summary's per-stage totals; fall back to summing the stage list.
  const summaryItems: Json[] = [];
  collectStages(summary, summaryItems);
  let stages = sumStages(summaryItems);
  if (!stages) {
    const listItems: Json[] = [];
    collectStages({ ...v, summary: undefined }, listItems);
    stages = sumStages(listItems);
  }
  const num = (re: RegExp[]) => pickNumber(summary, re, false)?.value ?? null;
  let minutesAsleep = num([/minutesAsleep/i]);
  let minutesAwake = num([/minutesAwake/i]);
  if (minutesAsleep === null && stages) minutesAsleep = stages.deep + stages.light + stages.rem;
  if (minutesAwake === null && stages) minutesAwake = stages.awake;
  const minutesInBed = num([/minutesInBed|timeInBed/i]) ?? (start !== null && end !== null ? (end - start) / 60000 : null);
  const eff = num([/efficiency/i]) ?? (minutesAsleep !== null && minutesInBed ? Math.round((minutesAsleep / minutesInBed) * 100) : null);
  const mainSleep = v.isMainSleep ?? v.mainSleep ?? (summary as Json).isMainSleep;
  return {
    id: String(p.name ?? `${start}`),
    date: end !== null ? tzDate(end) : null,
    start, end,
    minutesAsleep, minutesAwake, minutesInBed,
    stages,
    isMainSleep: typeof mainSleep === 'boolean' ? mainSleep : null,
    efficiency: eff,
  };
}

export interface Exercise {
  id: string;
  type: string;
  name: string;
  start: number | null;
  end: number | null;
  activeSeconds: number | null;
  distanceKm: number | null;
  calories: number | null;
  steps: number | null;
  avgHr: number | null;
  azm: number | null;
  paceSecPerKm: number | null;
  elevationM: number | null;
  hasGps: boolean;
}

export function normalizeExercise(point: unknown): Exercise {
  const p = point as Json;
  const v = valueObject('exercise', point) ?? {};
  const { start, end } = pointTimes('exercise', point);
  const m = (v.metricsSummary ?? {}) as Json;
  const n = (k: string) => (m[k] === undefined || m[k] === null ? null : Number(m[k]));
  const type = String(v.exerciseType ?? 'EXERCISE');
  const distMm = n('distanceMillimeters');
  const active = durationSeconds(v.activeDuration) ?? (start !== null && end !== null ? (end - start) / 1000 : null);
  const distanceKm = distMm !== null ? distMm / 1e6 : null;
  const paceSpm = n('averagePaceSecondsPerMeter');
  const azm = m.activeZoneMinutes;
  return {
    id: String(p.name ?? start),
    type,
    name: String(v.displayName ?? prettyExercise(type)),
    start, end,
    activeSeconds: active,
    distanceKm,
    calories: n('caloriesKcal'),
    steps: n('steps'),
    avgHr: n('averageHeartRateBeatsPerMinute'),
    azm: typeof azm === 'object' && azm ? pickNumber(azm, [/total|sum/i])?.value ?? null : azm === undefined ? null : Number(azm),
    paceSecPerKm: paceSpm !== null && paceSpm > 0 ? paceSpm * 1000 : distanceKm && active ? active / distanceKm : null,
    elevationM: n('elevationGainMillimeters') !== null ? n('elevationGainMillimeters')! / 1000 : null,
    hasGps: Boolean((v.exerciseMetadata as Json | undefined)?.hasGps),
  };
}

export function prettyExercise(type: string): string {
  const s = type.replace(/_/g, ' ').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}
