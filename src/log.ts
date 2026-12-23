// What the person did and is doing, as short text for the AI: runs, tracked sessions with their
// notes and sets, and the session in progress. Never GPS positions.
import { totals } from './day.js';
import { CATALOG, setText } from '../public/js/strength.js';
import { getActivity, listActivities, syncedHr } from './activities.js';
import type { DB } from './db.js';
import { getLive } from './runs.js';

const mmss = (x: number) => { const s = Math.round(x); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const pace = (s: number) => `${mmss(s)}/km`;
const beats = (v: number[]) => (v.length ? `heart rate avg ${Math.round(v.reduce((a, b) => a + b, 0) / v.length)} max ${v.reduce((a, b) => Math.max(a, b))}` : '');
const line = (parts: (string | number | null | undefined | false)[]) => parts.filter(Boolean).join(' | ');
const at = (t: number, tz: string) => new Date(t).toLocaleString('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Newest first, one line each. */
export function sessionLog(db: DB, limit: number, tz: string, since = 0): string[] {
  const acts = listActivities(db, limit, since).filter((a) => a.endedAt).map((a) => {
    // Grouped by exercise: "Back squat 60 kg × 8, 60 kg × 8". Naming it on every set costs three times the tokens.
    const by = new Map<string, string[]>();
    for (const x of a.sets) {
      const ex = CATALOG.find((c) => c.id === x.ex);
      if (!ex || x.warmup) continue;
      by.set(ex.name, [...(by.get(ex.name) ?? []), `${setText(ex, x)}${x.rir != null ? ` (${x.rir} left)` : ''}`]);
    }
    const sets = [...by].map(([name, list]) => `${name} ${[...new Set(list)].length === 1 && list.length > 1 ? `${list.length} sets of ${list[0]}` : list.join(', ')}`);
    return { t: a.startedAt, text: line([`${at(a.startedAt, tz)} ${a.name}, ${Math.round(a.activeS / 60)} min`, a.rpe && `effort ${a.rpe}/10`, a.avgHr && `heart rate avg ${a.avgHr} max ${a.maxHr}`, totals(db, a.startedAt, a.endedAt!).steps && `${totals(db, a.startedAt, a.endedAt!).steps} steps`, a.distanceM && `${(a.distanceM / 1000).toFixed(1)} km`, sets.join('; '), a.notes && `notes: ${a.notes.slice(0, 200)}`]) };
  });
  const runs = (db.prepare('SELECT started_at AS a, ended_at AS b, distance_m AS m, moving_s AS s, avg_pace AS p, target_pace AS t, splits, hr FROM runs WHERE started_at >= ? ORDER BY started_at DESC LIMIT ?').all(since, limit) as { a: number; b: number; m: number; s: number; p: number | null; t: number | null; splits: string; hr: string }[]).map((r) => {
    const own = JSON.parse(r.hr) as [number, number][];
    const hr = (own.length > 5 ? own : syncedHr(db, r.a, r.b)).map((x) => x[1]);
    const splits = (JSON.parse(r.splits) as { seconds: number }[]).slice(0, 15).map((x) => mmss(x.seconds));
    return { t: r.a, text: line([`${at(r.a, tz)} Run ${(r.m / 1000).toFixed(2)} km in ${mmss(r.s)}`, r.p && `average ${pace(r.p)}`, r.t && `target ${pace(r.t)}`, splits.length > 1 && `km splits ${splits.join(' ')}`, beats(hr)]) };
  });
  return [...acts, ...runs].sort((x, y) => y.t - x.t).slice(0, limit).map((x) => x.text);
}

/** The session in progress, or null. The iPhone app reports it every 20 seconds, also when locked. */
export function nowDoing(db: DB): string | null {
  const l = getLive();
  // A website session reaches the server as an activity without an end.
  const last = listActivities(db, 1, Date.now() - 6 * 3600_000).find((a) => !a.endedAt && Date.now() - a.updatedAt < 5 * 60_000);
  const fresh = l?.running && Date.now() - l.updatedAt < 3 * 60_000 ? l : null;
  const open = last && (!fresh || fresh.sport === last.sport) ? last : undefined;
  if (!fresh && !open) return null;
  const hr = open ? (getActivity(db, open.id)?.hr ?? []).at(-1)?.[1] : null;
  const bpm = fresh?.bpm ?? hr;
  const run = fresh && fresh.sport === 'run';
  return line([
    `${fresh?.name ?? open?.name ?? 'Training'}, ${Math.round((fresh?.movingS ?? open!.activeS) / 60)} min so far${fresh?.paused ? ', paused' : ''}`,
    fresh && (run || fresh.distanceM > 50) && `${(fresh.distanceM / 1000).toFixed(2)} km`, run && fresh.paceSecPerKm && `pace ${pace(fresh.paceSecPerKm)}`, run && fresh.targetPace && `target ${pace(fresh.targetPace)}`,
    fresh?.steps && `${fresh.steps} steps on the phone`, bpm && `heart rate ${bpm} now`, open?.sets.length ? `${open.sets.length} sets logged` : '', open?.notes && `doing: ${open.notes.slice(0, 200)}`,
  ]);
}
