import { afterEach, expect, it, vi } from 'vitest';
import { saveActivity } from '../src/activities.js';
import { loadConfig } from '../src/config.js';
import { realSource } from '../src/data.js';
import { dayParts, partsText, syncedTo, totals } from '../src/day.js';
import { kvSet, openDb, type DB } from '../src/db.js';
import type { Client } from '../src/google/client.js';
import { Syncer } from '../src/sync.js';

const cfg = loadConfig({ TZ: 'UTC', DB_PATH: ':memory:' });
const D = Date.parse('2026-03-10T00:00:00Z');
const H = 3600_000;
const put = (db: DB, type: string, ts: number, w: number, v: object) => db.prepare('INSERT INTO intraday (type, ts, window_s, json) VALUES (?, ?, ?, ?)').run(type, ts, w, JSON.stringify(v));
const night = (db: DB, date: string, end: number) => db.prepare('INSERT INTO points VALUES (?, ?, ?, ?, ?, ?)').run('sleep', `s${end}`, end - 8 * H, end, date, JSON.stringify({ name: `s${end}`, sleep: { interval: { startTime: new Date(end - 8 * H).toISOString(), endTime: new Date(end).toISOString() }, summary: { minutesAsleep: '440' } } }));
afterEach(() => vi.useRealTimers());

it('splits the day into sleep, sessions and ordinary hours, and counts every step once', () => {
  vi.useFakeTimers({ now: D + 22 * H });
  const db = openDb(':memory:');
  night(db, '2026-03-10', D + 7 * H);
  for (let t = D + 7 * H; t < D + 20 * H; t += 60_000) put(db, 'steps', t, 60, { steps: { countSum: '10' } });
  for (let t = D; t < D + 22 * H; t += 60_000) put(db, 'total-calories', t, 60, { totalCalories: { kcalSum: 2 } });
  saveActivity(db, { id: 'abcdefgh', sport: 'beach-volleyball', name: 'Beach volleyball', startedAt: D + 15 * H + 30_000, endedAt: D + 17 * H, updatedAt: D + 17 * H, activeS: 5400, distanceM: null, rpe: 7, notes: '', routineId: null, sets: [], hr: [] });
  const parts = dayParts(db, realSource(cfg, db), '2026-03-10', 'UTC');
  expect(parts.map((p) => p.name)).toEqual(['Sleep', 'Morning', 'Afternoon', 'Beach volleyball', 'Afternoon', 'Evening']);
  expect(parts[3]).toMatchObject({ steps: 1195, kcal: 239, href: '/activities/abcdefgh' });
  expect(parts.reduce((a, p) => a + (p.steps ?? 0), 0)).toBe(13 * 60 * 10);
  // Calories for time the band has not synced are only a guess, so they stop where the steps stop.
  expect(syncedTo(db)).toBe(D + 20 * H);
  expect(totals(db, D + 19 * H, D + 22 * H).kcal).toBe(120);
  expect(totals(db, D + 20 * H, D + 22 * H).steps).toBeNull();
  expect(partsText(parts, 'UTC')[3]).toContain('Beach volleyball, 1195 steps, 239 kcal');
});

it('keeps last night after midnight, until there is a new one', () => {
  vi.useFakeTimers({ now: D + H / 2 });
  const db = openDb(':memory:');
  night(db, '2026-03-09', D - 16 * H);
  const src = realSource(cfg, db);
  expect(src.day('2026-03-10')).toMatchObject({ nightOf: '2026-03-09', sleep: { minutesAsleep: 440 } });
  vi.setSystemTime(D + 9 * H);
  night(db, '2026-03-10', D + 8 * H);
  expect(src.nightOf('2026-03-10')).toBe('2026-03-10');
});

it('replaces old quarter hours by minutes and never wipes a day on an empty answer', async () => {
  vi.useFakeTimers({ now: D + 12 * H, toFake: ['Date'] });
  const db = openDb(':memory:');
  kvSet(db, 'google_tokens', { access_token: 'a', refresh_token: 'r', expires_at: D * 2, scope: '' });
  put(db, 'steps', D + 9 * H, 900, { steps: { countSum: '100' } });
  let answer: object = {};
  const s = new Syncer(cfg, db, { get: async () => ({}), post: async (p: string) => (p.includes('/steps/') ? answer : {}) } as unknown as Client);
  await s.syncMovement();
  expect(totals(db, D, D + 12 * H).steps).toBe(100);
  answer = { rollupDataPoints: [0, 60, 30, 0, 0].map((n, i) => ({ startTime: new Date(D + 9 * H + i * 60_000).toISOString(), steps: { countSum: String(n) } })) };
  vi.setSystemTime(D + 12 * H + 61_000);
  await s.syncMovement();
  expect(totals(db, D, D + 12 * H).steps).toBe(90);
  expect(syncedTo(db)).toBe(D + 9 * H + 5 * 60_000);
});
