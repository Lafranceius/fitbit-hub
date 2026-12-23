// Runs recorded by the phone's GPS, the live state of the current run (so a Siri Shortcut can
// ask "what's my pace?"), and matching a run to the Fitbit exercise + heart rate recorded at the
// same time once the tracker has synced.
import { randomUUID } from 'node:crypto';
import type { DB } from './db.js';
import { syncedHr } from './activities.js';
import { normalizeExercise, type Exercise } from './normalize.js';

export interface Split { km: number; seconds: number }
export interface RunInput {
  startedAt: number;
  endedAt: number;
  distanceM: number;
  movingS: number;
  targetPace?: number | null;
  splits: Split[];
  track: [number, number, number][]; // lat, lon, t (ms)
  hr?: [number, number][]; // t (ms), bpm, live from the watch
}
export interface RunRow extends RunInput { id: string; avgPace: number | null }

export interface LiveState {
  running: boolean;
  paused: boolean;
  distanceM: number;
  movingS: number;
  paceSecPerKm: number | null; // rolling
  avgPaceSecPerKm: number | null;
  targetPace: number | null;
  tolerance: number | null;
  sport: string;
  name: string | null;
  bpm: number | null;
  steps: number | null;
  updatedAt: number;
}

const num = (v: unknown, min: number, max: number): number | null => {
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};

/** Validates and trims a run posted by the phone. Returns null if it is not a plausible run. */
export function parseRunInput(body: unknown): RunInput | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const startedAt = num(b.startedAt, 1.5e12, 4e12);
  const endedAt = num(b.endedAt, 1.5e12, 4e12);
  const distanceM = num(b.distanceM, 0, 500_000);
  const movingS = num(b.movingS, 0, 7 * 86400);
  if (startedAt === null || endedAt === null || distanceM === null || movingS === null || endedAt < startedAt) return null;
  const splits = (Array.isArray(b.splits) ? b.splits : [])
    .slice(0, 500)
    .map((s) => ({ km: num((s as Split).km, 0, 500), seconds: num((s as Split).seconds, 0, 86400) }))
    .filter((s): s is Split => s.km !== null && s.seconds !== null);
  const track = (Array.isArray(b.track) ? b.track : [])
    .slice(0, 20_000)
    .filter((p): p is [number, number, number] => Array.isArray(p) && p.length >= 3 && p.slice(0, 3).every((x) => Number.isFinite(Number(x))))
    .map((p) => [Math.round(Number(p[0]) * 1e6) / 1e6, Math.round(Number(p[1]) * 1e6) / 1e6, Math.round(Number(p[2]))] as [number, number, number]);
  const hr = (Array.isArray(b.hr) ? b.hr : []).slice(0, 20_000).flatMap((p): [number, number][] => {
    const t = num(p?.[0], 1.5e12, 4e12);
    const v = num(p?.[1], 25, 250);
    return t !== null && v !== null ? [[t, Math.round(v)]] : [];
  });
  return { startedAt, endedAt, distanceM, movingS, targetPace: num(b.targetPace, 120, 1200), splits, track, hr };
}

export function saveRun(db: DB, r: RunInput): RunRow {
  // The phone sends a run again when it never heard the answer. Same start means same run.
  const seen = db.prepare('SELECT id FROM runs WHERE started_at = ?').get(r.startedAt) as { id: string } | undefined;
  if (seen) return getRun(db, seen.id)!;
  const id = randomUUID();
  const avgPace = r.distanceM > 50 ? r.movingS / (r.distanceM / 1000) : null;
  db.prepare(`INSERT INTO runs (id, started_at, ended_at, distance_m, moving_s, avg_pace, target_pace, splits, track, created_at, hr)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, r.startedAt, r.endedAt, r.distanceM, r.movingS, avgPace, r.targetPace ?? null, JSON.stringify(r.splits), JSON.stringify(r.track), Date.now(), JSON.stringify(r.hr ?? []));
  return { ...r, id, avgPace };
}

interface DbRun { id: string; started_at: number; ended_at: number; distance_m: number; moving_s: number; avg_pace: number | null; target_pace: number | null; splits: string; track: string; hr: string }

const toRow = (r: DbRun, withTrack: boolean): RunRow => ({
  id: r.id, startedAt: r.started_at, endedAt: r.ended_at, distanceM: r.distance_m, movingS: r.moving_s,
  avgPace: r.avg_pace, targetPace: r.target_pace, splits: JSON.parse(r.splits), track: withTrack ? JSON.parse(r.track) : [],
});

export function listRuns(db: DB, limit = 50): RunRow[] {
  return (db.prepare('SELECT * FROM runs ORDER BY started_at DESC LIMIT ?').all(limit) as unknown as DbRun[]).map((r) => toRow(r, false));
}

export function getRun(db: DB, id: string): (RunRow & { fitbit: Exercise | null; hr: [number, number][] }) | null {
  const r = db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as DbRun | undefined;
  if (!r) return null;
  const pad = 5 * 60_000;
  const ex = db.prepare('SELECT json FROM points WHERE type = ? AND start_ts <= ? AND end_ts >= ? ORDER BY ABS(start_ts - ?) LIMIT 1')
    .get('exercise', r.ended_at + pad, r.started_at - pad, r.started_at) as { json: string } | undefined;
  const live = JSON.parse(r.hr) as [number, number][];
  const hr = live.length > 5 ? live : syncedHr(db, r.started_at, r.ended_at);
  return { ...toRow(r, true), fitbit: ex ? normalizeExercise(JSON.parse(ex.json)) : null, hr };
}

export function deleteRun(db: DB, id: string): boolean {
  return Number(db.prepare('DELETE FROM runs WHERE id = ?').run(id).changes) > 0;
}

// ---- live state (memory only; a run in progress is never stored until it is finished) ----

let live: LiveState | null = null;

export function setLive(body: unknown): LiveState | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  live = {
    running: Boolean(b.running),
    paused: Boolean(b.paused),
    distanceM: num(b.distanceM, 0, 500_000) ?? 0,
    movingS: num(b.movingS, 0, 7 * 86400) ?? 0,
    paceSecPerKm: num(b.paceSecPerKm, 60, 3600),
    avgPaceSecPerKm: num(b.avgPaceSecPerKm, 60, 3600),
    targetPace: num(b.targetPace, 60, 3600),
    tolerance: num(b.tolerance, 0, 600),
    sport: typeof b.sport === 'string' ? b.sport.slice(0, 60) : 'run',
    name: typeof b.name === 'string' ? b.name.slice(0, 80) : null,
    bpm: num(b.bpm, 25, 250),
    steps: b.steps == null ? null : num(b.steps, 0, 200_000),
    updatedAt: Date.now(),
  };
  return live;
}

export function getLive(): LiveState | null {
  if (!live) return null;
  if (Date.now() - live.updatedAt > 3 * 60_000) return { ...live, running: false };
  return live;
}

/** "5 30" style pace for speech: 330 -> "5 30", 305 -> "5 oh 5", 360 -> "6 flat". */
export function spokenPace(secPerKm: number): string {
  const total = Math.round(secPerKm);
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (s === 0) return `${m} flat`;
  return s < 10 ? `${m} oh ${s}` : `${m} ${s}`;
}

export function spokenDuration(sec: number): string {
  const total = Math.round(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return `${h} hour${h > 1 ? 's' : ''} ${m} minute${m === 1 ? '' : 's'}`;
  if (m) return `${m} minute${m === 1 ? '' : 's'}${s ? ` ${s}` : ''}`;
  return `${s} seconds`;
}

/** The sentence a Siri Shortcut speaks for "what's my pace?". */
export function liveSentence(l: LiveState | null): string {
  if (!l || !l.running) return 'No run in progress.';
  if (l.sport !== 'run') return `${l.name ?? 'Training'}, ${spokenDuration(l.movingS)}.${l.bpm ? ` Heart rate ${l.bpm}.` : ''}`;
  const parts: string[] = [];
  if (l.paused) parts.push('Paused.');
  parts.push(l.paceSecPerKm ? `Pace ${spokenPace(l.paceSecPerKm)}.` : 'Pace not available yet.');
  parts.push(`${(l.distanceM / 1000).toFixed(2)} kilometers in ${spokenDuration(l.movingS)}.`);
  if (l.targetPace && l.paceSecPerKm) {
    const tol = l.tolerance ?? 10;
    if (l.paceSecPerKm > l.targetPace + tol) parts.push(`Speed up, target is ${spokenPace(l.targetPace)}.`);
    else if (l.paceSecPerKm < l.targetPace - tol) parts.push(`Slow down, target is ${spokenPace(l.targetPace)}.`);
    else parts.push('On target.');
  }
  return parts.join(' ');
}

export function _resetLiveForTests() { live = null; }
