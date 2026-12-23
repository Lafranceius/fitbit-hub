import { afterEach, expect, it } from 'vitest';
import { saveActivity } from '../src/activities.js';
import { openDb } from '../src/db.js';
import { nowDoing, sessionLog } from '../src/log.js';
import { _resetLiveForTests, saveRun, setLive } from '../src/runs.js';
import { exerciseHistory, recentSessions } from '../src/train.js';

const H = 3600_000;
const base = { distanceM: null, routineId: null, sets: [], hr: [] };
afterEach(_resetLiveForTests);

it('tells the AI about finished runs and sessions, without positions', () => {
  const db = openDb(':memory:');
  const t = Date.now() - 5 * H;
  saveRun(db, { startedAt: t, endedAt: t + 1500_000, distanceM: 5000, movingS: 1500, targetPace: 300, splits: [{ km: 1, seconds: 299.6 }, { km: 2, seconds: 301 }], track: [[12.34567, 7.65432, t]], hr: Array.from({ length: 6 }, (_, i) => [t + i * 5000, 150] as [number, number]) });
  saveActivity(db, { ...base, id: 'abcdefgh', sport: 'beach-volleyball', name: 'Beach volleyball', startedAt: t + 2 * H, endedAt: t + 3 * H, updatedAt: t + 3 * H, activeS: 3600, rpe: 7, notes: 'serve practice' });
  const log = sessionLog(db, 5, 'UTC');
  expect(log[0]).toContain('Beach volleyball, 60 min | effort 7/10 | notes: serve practice');
  expect(log[1]).toContain('Run 5.00 km in 25:00 | average 5:00/km | target 5:00/km | km splits 5:00 5:01 | heart rate avg 150 max 150');
  expect(log.join()).not.toMatch(/12\.34|7\.65/);
});

it('knows what is going on right now', () => {
  const db = openDb(':memory:');
  expect(nowDoing(db)).toBeNull();
  saveActivity(db, { ...base, id: 'abcdefgh', sport: 'gym', name: 'Gym', startedAt: Date.now() - H, endedAt: null, updatedAt: Date.now(), activeS: 3600, rpe: null, notes: 'handstand walks' });
  expect(nowDoing(db)).toContain('Gym, 60 min so far | doing: handstand walks');
  setLive({ running: true, sport: 'run', name: 'Run', distanceM: 2500, movingS: 750, paceSecPerKm: 300, bpm: 155 });
  expect(nowDoing(db)).toContain('Run, 13 min so far | 2.50 km | pace 5:00/km | heart rate 155 now');
});

it('keeps quick morning sets apart from strength training', () => {
  const db = openDb(':memory:');
  const t = Date.now() - 20 * H;
  const set = (reps: number) => ({ ex: 'pull-up', at: t, weight: null, reps, secs: null, cm: null, rir: null, warmup: false });
  saveActivity(db, { ...base, id: 'morning-1', sport: 'morning', name: 'Morning quick set', startedAt: t, endedAt: t + H / 6, updatedAt: t, activeS: 700, rpe: 8, notes: '', sets: [set(6)] });
  expect(recentSessions(db, [], 0)).toEqual([]);
  expect(exerciseHistory(db)['pull-up']![0]).toMatchObject({ sport: 'morning' });
  expect(sessionLog(db, 1, 'UTC')[0]).toContain('Pull-up 6 reps');
});
