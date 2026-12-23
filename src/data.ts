// Read model for the dashboard: turns the stored raw data into per-day summaries and trends.
// When nothing is connected yet, the same shapes come from a deterministic demo generator.
import type { Config } from './config.js';
import type { DB } from './db.js';
import { getTokens } from './google/oauth.js';
import { normalizeExercise, normalizeSleep, readMetric, type Exercise, type SleepNight } from './normalize.js';
import { readZones, type Zone } from './insights.js';
import { addDays, localDate, localMidnight } from './time.js';

export interface DaySummary {
  date: string;
  /** The night that sleep and body signals come from: the day before until there is a new one. */
  nightOf: string;
  demo: boolean;
  steps: number | null;
  distanceKm: number | null;
  floors: number | null;
  calories: number | null;
  activeCalories: number | null;
  activeMinutes: number | null;
  azm: number | null;
  restingHr: number | null;
  hrAvg: number | null;
  hrv: number | null;
  spo2: number | null;
  breathingRate: number | null;
  /** Degrees above or below the usual night; null until Google knows what is usual. */
  skinTempDelta: number | null;
  skinTempC: number | null;
  vo2max: number | null;
  weightKg: number | null;
  bodyFatPct: number | null;
  waterMl: number | null;
  sleep: SleepNight | null;
  hr: [number, number][];
  stepsIntraday: [number, number][];
  exercises: Exercise[];
}

export const TREND_METRICS = ['steps', 'distanceKm', 'azm', 'calories', 'restingHr', 'hrv', 'sleepHours', 'deepMin', 'remMin', 'spo2', 'breathingRate', 'weightKg', 'vo2max'] as const;
export type TrendMetric = (typeof TREND_METRICS)[number];

export interface Trends {
  demo: boolean;
  dates: string[];
  series: Record<TrendMetric, (number | null)[]>;
}

export interface DataSource {
  demo: boolean;
  day(date: string): DaySummary;
  trends(days: number, endDate: string): Trends;
  exercises(limit: number): Exercise[];
  sleeps(days: number, endDate: string): SleepNight[];
  heartRate(date: string): [number, number][];
  zones(date: string): Zone[] | null;
  nightOf(date: string): string;
}

/** Minutes added up to quarter hours. */
const quarters = (list: [number, number][]): [number, number][] => {
  const m = new Map<number, number>();
  for (const [t, v] of list) { const q = Math.floor(t / 900_000) * 900_000; m.set(q, (m.get(q) ?? 0) + v); }
  return [...m];
};
const round = (v: number | null, d = 0) => (v === null ? null : Math.round(v * 10 ** d) / 10 ** d);

// ------------------------------------------------------------------ real data

export function realSource(cfg: Config, db: DB): DataSource {
  const tz = cfg.timeZone;
  const tzDate = (ts: number) => localDate(ts, tz);

  const dailyRange = (type: string, from: string, to: string, metric = type): Map<string, number | null> => {
    const rows = db.prepare('SELECT date, json FROM daily WHERE type = ? AND date >= ? AND date <= ?').all(type, from, to) as { date: string; json: string }[];
    return new Map(rows.map((r) => [r.date, readMetric(metric, JSON.parse(r.json), type)]));
  };
  const listRange = (type: string, from: string, to: string, metric = type): Map<string, number | null> => {
    const rows = db.prepare('SELECT civil_date AS date, json FROM points WHERE type = ? AND civil_date >= ? AND civil_date <= ? ORDER BY start_ts').all(type, from, to) as { date: string; json: string }[];
    const m = new Map<string, number | null>();
    for (const r of rows) {
      const v = readMetric(metric, JSON.parse(r.json), type);
      if (v !== null) m.set(r.date, v); // latest wins
    }
    return m;
  };
  const sumListRange = (type: string, from: string, to: string): Map<string, number> => {
    const rows = db.prepare('SELECT civil_date AS date, json FROM points WHERE type = ? AND civil_date >= ? AND civil_date <= ?').all(type, from, to) as { date: string; json: string }[];
    const m = new Map<string, number>();
    for (const r of rows) {
      const v = readMetric(type, JSON.parse(r.json));
      if (v !== null) m.set(r.date, (m.get(r.date) ?? 0) + v);
    }
    return m;
  };
  const latestUpTo = (type: string, date: string, metric = type): number | null => {
    const rows = db.prepare('SELECT json FROM points WHERE type = ? AND civil_date <= ? ORDER BY civil_date DESC, start_ts DESC LIMIT 5').all(type, date) as { json: string }[];
    for (const r of rows) {
      const v = readMetric(metric, JSON.parse(r.json), type);
      if (v !== null) return v;
    }
    return null;
  };
  const listOrDaily = (listType: string, date: string, metric = listType) => listRange(listType, date, date, metric).get(date) ?? null;

  const sleepNights = (from: string, to: string): SleepNight[] => {
    const start = localMidnight(from, tz);
    const end = localMidnight(addDays(to, 1), tz);
    const rows = db.prepare('SELECT json FROM points WHERE type = ? AND end_ts >= ? AND end_ts < ? ORDER BY end_ts').all('sleep', start, end) as { json: string }[];
    return rows.map((r) => normalizeSleep(JSON.parse(r.json), tzDate));
  };
  const mainSleepByDate = (nights: SleepNight[]): Map<string, SleepNight> => {
    const m = new Map<string, SleepNight>();
    for (const n of nights) {
      if (!n.date) continue;
      const cur = m.get(n.date);
      const better = !cur || (n.isMainSleep && !cur.isMainSleep) || (n.isMainSleep === cur.isMainSleep && (n.minutesAsleep ?? 0) > (cur.minutesAsleep ?? 0));
      if (better) m.set(n.date, n);
    }
    return m;
  };

  const intraday = (type: string, date: string): [number, number][] => {
    const rows = db.prepare('SELECT ts, json FROM intraday WHERE type = ? AND ts >= ? AND ts < ? ORDER BY ts').all(type, localMidnight(date, tz), localMidnight(addDays(date, 1), tz)) as { ts: number; json: string }[];
    const out: [number, number][] = [];
    for (const r of rows) {
      const v = readMetric(type, JSON.parse(r.json));
      if (v !== null) out.push([r.ts, round(v, 1)!]);
    }
    return out;
  };

  const skinTemp = (date: string) => {
    const row = db.prepare("SELECT json FROM points WHERE type = 'daily-sleep-temperature-derivations' AND civil_date = ? LIMIT 1").get(date) as { json: string } | undefined;
    const t = row ? (JSON.parse(row.json).dailySleepTemperatureDerivations ?? {}) : {};
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null); // Google sends "NaN" while learning
    const night = num(t.nightlyTemperatureCelsius);
    const usual = num(t.baselineTemperatureCelsius);
    return { skinTempC: round(night, 1), skinTempDelta: night === null || usual === null ? null : round(night - usual, 1) };
  };

  const nightOf = (date: string): string => {
    if (date !== tzDate(Date.now())) return date;
    const has = (d: string) => sleepNights(d, d).length > 0 || Boolean(db.prepare("SELECT 1 FROM points WHERE type IN ('daily-heart-rate-variability', 'daily-oxygen-saturation', 'daily-respiratory-rate') AND civil_date = ? LIMIT 1").get(d));
    const before = addDays(date, -1);
    return !has(date) && has(before) ? before : date;
  };

  return {
    demo: false,
    nightOf,
    day(date) {
      const night = nightOf(date);
      const d = (type: string, metric = type) => dailyRange(type, date, date, metric).get(date) ?? null;
      const ex = (db.prepare('SELECT json FROM points WHERE type = ? AND civil_date = ? ORDER BY start_ts').all('exercise', date) as { json: string }[])
        .map((r) => normalizeExercise(JSON.parse(r.json)));
      const sleep = mainSleepByDate(sleepNights(night, night)).get(night) ?? null;
      return {
        date,
        nightOf: night,
        demo: false,
        steps: round(d('steps')),
        distanceKm: round(d('distance'), 2),
        floors: round(d('floors')),
        calories: round(d('total-calories')),
        activeCalories: round(d('active-energy-burned')),
        activeMinutes: round(d('active-minutes')),
        azm: round(d('active-zone-minutes')),
        restingHr: round(listOrDaily('daily-resting-heart-rate', night)),
        hrAvg: round(d('heart-rate')),
        hrv: round(listOrDaily('daily-heart-rate-variability', night), 1),
        spo2: round(listOrDaily('daily-oxygen-saturation', night), 1),
        breathingRate: round(listOrDaily('daily-respiratory-rate', night), 1),
        ...skinTemp(night),
        vo2max: round(latestUpTo('daily-vo2-max', date) ?? latestUpTo('vo2-max', date), 1),
        weightKg: round(latestUpTo('weight', date), 1),
        bodyFatPct: round(latestUpTo('body-fat', date), 1),
        waterMl: round(sumListRange('hydration-log', date, date).get(date) ?? null),
        sleep,
        hr: intraday('heart-rate', date),
        stepsIntraday: quarters(intraday('steps', date)),
        exercises: ex,
      };
    },
    trends(days, endDate) {
      const from = addDays(endDate, -days + 1);
      const dates = Array.from({ length: days }, (_, i) => addDays(from, i));
      const steps = dailyRange('steps', from, endDate);
      const dist = dailyRange('distance', from, endDate);
      const azm = dailyRange('active-zone-minutes', from, endDate);
      const cal = dailyRange('total-calories', from, endDate);
      const rhr = listRange('daily-resting-heart-rate', from, endDate);
      const hrv = listRange('daily-heart-rate-variability', from, endDate);
      const spo2 = listRange('daily-oxygen-saturation', from, endDate);
      const br = listRange('daily-respiratory-rate', from, endDate);
      const weight = listRange('weight', from, endDate);
      const vo2 = listRange('daily-vo2-max', from, endDate);
      const sleep = mainSleepByDate(sleepNights(from, endDate));
      const pick = (m: Map<string, number | null>, dgt = 0) => dates.map((x) => round(m.get(x) ?? null, dgt));
      return {
        demo: false,
        dates,
        series: {
          steps: pick(steps),
          distanceKm: pick(dist, 2),
          azm: pick(azm),
          calories: pick(cal),
          restingHr: pick(rhr),
          hrv: pick(hrv, 1),
          sleepHours: dates.map((x) => round(sleep.get(x)?.minutesAsleep != null ? sleep.get(x)!.minutesAsleep! / 60 : null, 2)),
          deepMin: dates.map((x) => round(sleep.get(x)?.stages?.deep ?? null)),
          remMin: dates.map((x) => round(sleep.get(x)?.stages?.rem ?? null)),
          spo2: pick(spo2, 1),
          breathingRate: pick(br, 1),
          weightKg: pick(weight, 1),
          vo2max: pick(vo2, 1),
        },
      };
    },
    exercises(limit) {
      const rows = db.prepare('SELECT json FROM points WHERE type = ? ORDER BY start_ts DESC LIMIT ?').all('exercise', limit) as { json: string }[];
      return rows.map((r) => normalizeExercise(JSON.parse(r.json)));
    },
    sleeps(days, endDate) {
      return [...mainSleepByDate(sleepNights(addDays(endDate, -days + 1), endDate)).values()].sort((a, b) => (b.end ?? 0) - (a.end ?? 0));
    },
    heartRate: (date) => intraday('heart-rate', date),
    zones(date) {
      const row = db.prepare("SELECT json FROM points WHERE type = 'daily-heart-rate-zones' AND civil_date <= ? ORDER BY civil_date DESC LIMIT 1").get(date) as { json: string } | undefined;
      return row ? readZones(JSON.parse(row.json)) : null;
    },
  };
}

// ------------------------------------------------------------------ demo data

function rng(seed: string) {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function demoSource(cfg: Config): DataSource {
  const tz = cfg.timeZone;
  const dayOfWeek = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
  const isRunDay = (date: string) => [2, 4, 6].includes(dayOfWeek(date));

  const sleepFor = (date: string): SleepNight => {
    const r = rng(`sleep${date}`);
    const end = localMidnight(date, tz) + (6.6 + r() * 1.4) * 3600_000;
    const asleep = 380 + r() * 110;
    const deep = asleep * (0.13 + r() * 0.07);
    const rem = asleep * (0.18 + r() * 0.07);
    const awake = 25 + r() * 35;
    const inBed = asleep + awake;
    return {
      id: `demo-sleep-${date}`, date, start: end - inBed * 60_000, end,
      minutesAsleep: Math.round(asleep), minutesAwake: Math.round(awake), minutesInBed: Math.round(inBed),
      stages: { deep: Math.round(deep), light: Math.round(asleep - deep - rem), rem: Math.round(rem), awake: Math.round(awake) },
      isMainSleep: true, efficiency: Math.round((asleep / inBed) * 100),
    };
  };

  const exerciseFor = (date: string): Exercise[] => {
    if (!isRunDay(date)) return [];
    const r = rng(`ex${date}`);
    const start = localMidnight(date, tz) + (17 + r() * 2) * 3600_000;
    const km = 4 + r() * 6;
    const pace = 300 + r() * 60;
    const secs = km * pace;
    return [{
      id: `demo-ex-${date}`, type: 'RUNNING', name: 'Run', start, end: start + secs * 1000,
      activeSeconds: Math.round(secs), distanceKm: Math.round(km * 100) / 100, calories: Math.round(km * 68),
      steps: Math.round(km * 1350), avgHr: Math.round(148 + r() * 18), azm: Math.round(secs / 60 * 1.6),
      paceSecPerKm: Math.round(pace), elevationM: Math.round(r() * 60), hasGps: true,
    }];
  };

  const day = (date: string): DaySummary => {
    const r = rng(`day${date}`);
    const today = localDate(Date.now(), tz);
    const isToday = date === today;
    const midnight = localMidnight(date, tz);
    const upTo = isToday ? Date.now() : localMidnight(addDays(date, 1), tz);
    const ex = exerciseFor(date);
    const sleep = sleepFor(date);
    const dayFrac = isToday ? Math.min(1, (Date.now() - midnight) / 86_400_000) : 1;

    const hr: [number, number][] = [];
    const stepsIntraday: [number, number][] = [];
    const rest = 52 + Math.round(r() * 6);
    for (let t = midnight; t < upTo; t += 60_000) {
      const h = (t - midnight) / 3600_000;
      const asleep = sleep.start !== null && sleep.end !== null && t < sleep.end;
      let bpm = asleep ? rest - 2 + Math.sin(h * 3) * 3 : rest + 18 + Math.sin(h * 1.3) * 8 + (r() - 0.5) * 10;
      for (const e of ex) if (e.start !== null && e.end !== null && t >= e.start && t <= e.end) bpm = (e.avgHr ?? 150) + Math.sin((t - e.start) / 120_000) * 6;
      hr.push([t, Math.round(bpm)]);
    }
    for (let t = midnight; t < upTo; t += 900_000) {
      const h = (t - midnight) / 3600_000;
      let s = h < 7 || h > 23 ? 0 : Math.round(r() * r() * 900);
      for (const e of ex) if (e.start !== null && e.end !== null && t + 900_000 > e.start && t < e.end) s += 2200;
      stepsIntraday.push([t, s]);
    }
    const steps = stepsIntraday.reduce((a, [, s]) => a + s, 0);
    return {
      date, nightOf: date, demo: true,
      steps,
      distanceKm: Math.round(steps * 0.00072 * 100) / 100,
      floors: Math.round((4 + r() * 12) * dayFrac),
      calories: Math.round((1750 + steps * 0.045) * (isToday ? Math.max(dayFrac, 0.3) : 1)),
      activeCalories: Math.round(steps * 0.045),
      activeMinutes: Math.round(steps / 220),
      azm: Math.round(steps / 450 + (ex[0]?.azm ?? 0)),
      restingHr: rest,
      hrAvg: Math.round(hr.reduce((a, [, b]) => a + b, 0) / Math.max(1, hr.length)),
      hrv: Math.round((38 + r() * 22) * 10) / 10,
      spo2: Math.round((95.5 + r() * 2.5) * 10) / 10,
      breathingRate: Math.round((13.5 + r() * 2.5) * 10) / 10,
      skinTempDelta: Math.round((r() - 0.5) * 1.2 * 10) / 10,
      skinTempC: 34.2,
      vo2max: 47.5,
      weightKg: Math.round((76 + Math.sin(Date.parse(date) / 6e8) * 0.8) * 10) / 10,
      bodyFatPct: 17.2,
      waterMl: Math.round(1200 + r() * 1300),
      sleep, hr, stepsIntraday, exercises: ex,
    };
  };

  return {
    demo: true,
    nightOf: (date) => date,
    day,
    trends(days, endDate) {
      const from = addDays(endDate, -days + 1);
      const dates = Array.from({ length: days }, (_, i) => addDays(from, i));
      const rows = dates.map((d) => day(d));
      const s = <K extends keyof DaySummary>(k: K) => rows.map((x) => x[k] as number | null);
      return {
        demo: true,
        dates,
        series: {
          steps: s('steps'), distanceKm: s('distanceKm'), azm: s('azm'), calories: s('calories'),
          restingHr: s('restingHr'), hrv: s('hrv'),
          sleepHours: rows.map((x) => Math.round((x.sleep!.minutesAsleep! / 60) * 100) / 100),
          deepMin: rows.map((x) => x.sleep!.stages!.deep), remMin: rows.map((x) => x.sleep!.stages!.rem),
          spo2: s('spo2'), breathingRate: s('breathingRate'), weightKg: s('weightKg'), vo2max: s('vo2max'),
        },
      };
    },
    exercises(limit) {
      const out: Exercise[] = [];
      const today = localDate(Date.now(), tz);
      for (let i = 0; out.length < limit && i < 120; i++) out.push(...exerciseFor(addDays(today, -i)));
      return out.filter((e) => (e.end ?? 0) < Date.now()).slice(0, limit);
    },
    sleeps(days, endDate) {
      return Array.from({ length: days }, (_, i) => sleepFor(addDays(endDate, -i)));
    },
    heartRate: (date) => day(date).hr,
    zones: () => null,
  };
}

export function hasRealData(db: DB): boolean {
  if (getTokens(db)) return true;
  return Boolean(db.prepare('SELECT 1 FROM points LIMIT 1').get() || db.prepare('SELECT 1 FROM daily LIMIT 1').get());
}

export function pickSource(cfg: Config, db: DB, forceDemo = false): DataSource {
  return !forceDemo && hasRealData(db) ? realSource(cfg, db) : demoSource(cfg);
}
