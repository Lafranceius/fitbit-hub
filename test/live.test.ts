import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import Anthropic from '@anthropic-ai/sdk';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { limitRoutine, exerciseHistory, dayPlan, DEFAULTS, listRoutines, parseRoutine, recentSessions, saveRoutine } from '../src/train.js';
import { getActivity, listActivities, parseActivity, saveActivity } from '../src/activities.js';
import { Coach, type Messages } from '../src/ai.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { loadSummary, racePredictions, readiness, sleepScore, trimp, vital } from '../src/insights.js';
import { bedtime, byMode, effortFromHr, findEfforts, progress, putJournal, sessions, warning } from '../src/progress.js';
import { readMetric } from '../src/normalize.js';
import { CATALOG, TEMPLATES, e1rm, modeOf, nextSet, platesPerSide, suggest } from '../public/js/strength.js';

const NOW = 1.8e12;
const DAY = 86_400_000;
const squat = CATALOG.find((c) => c.id === 'back-squat')!;
const session = (daysAgo: number, reps: number[], weight = 60, rir: number | null = 2) => ({ at: NOW - daysAgo * DAY, sets: reps.map((r) => ({ weight, reps: r, rir })) });
const next = (h: unknown[], ctx = {}, ex = squat) => suggest(ex, h as never, { now: NOW, ...ctx });

describe('next weight and jump', () => {
  it('adds a rep, then weight at the top of the range', () => {
    expect(next([session(3, [6, 6, 6])])).toMatchObject({ kind: 'up', weight: 60, reps: 7 });
    expect(next([session(3, [8, 8, 8])])).toMatchObject({ kind: 'up', weight: 62.5, reps: 5 });
    expect(next([session(3, [8, 8, 8], 60, 0)])).toMatchObject({ kind: 'hold', weight: 60 });
    expect(next([session(3, [8, 8, 8], 60, 4)])).toMatchObject({ weight: 65 });
  });
  it('repeats after one miss, drops after two, and restarts lighter after a break', () => {
    expect(next([session(3, [5, 4, 4])])).toMatchObject({ kind: 'hold', weight: 60 });
    expect(next([session(3, [5, 4, 4]), session(6, [5, 4, 3])])).toMatchObject({ kind: 'down', weight: 55 });
    expect(next([session(30, [8, 8, 8])])).toMatchObject({ kind: 'down', weight: 55 });
  });
  it('never goes heavier on low readiness and ignores warm-ups', () => {
    expect(next([session(3, [8, 8, 8])], { readiness: 30 })).toMatchObject({ kind: 'hold', weight: 60, sets: 2 });
    const h = session(3, [6, 6, 6]);
    h.sets.unshift({ weight: 20, reps: 3, rir: null });
    Object.assign(h.sets[0]!, { warmup: true });
    expect(next([h])).toMatchObject({ weight: 60, reps: 7 });
  });
  it('builds jumps slowly and notices tired legs', () => {
    const cmj = CATALOG.find((c) => c.id === 'countermovement-jump')!;
    const j = (d: number, reps: number, cm: number, n = 3) => ({ at: NOW - d * DAY, sets: Array.from({ length: n }, () => ({ reps, cm })) });
    expect(next([j(3, 3, 45)], {}, cmj)).toMatchObject({ reps: 4, cm: 45 });
    expect(next([j(3, 5, 45)], {}, cmj)).toMatchObject({ sets: 4, reps: 3 });
    expect(next([j(3, 5, 40), j(7, 5, 48)], {}, cmj)).toMatchObject({ kind: 'hold', cm: 48 });
  });
  it('adjusts the next set in the same session', () => {
    expect(nextSet(squat, { weight: 60, reps: 6, rir: 4 }, { reps: 6 })).toMatchObject({ weight: 60, reps: 6, tip: { weight: 62.5 } });
    expect(nextSet(squat, { weight: 60, reps: 3, rir: 0 }, { reps: 6 })).toMatchObject({ weight: 60, reps: 3, tip: { weight: 55 } });
    expect(nextSet(squat, { weight: 60, reps: 7, rir: 2 }, { reps: 6 })).toEqual({ weight: 60, reps: 7 });
  });
  it('plates, 1RM, and a catalogue that fits together', () => {
    expect(platesPerSide(62.5)).toEqual([20, 1.25]);
    expect(platesPerSide(61)).toBeNull();
    expect(e1rm(100, 5)).toBeCloseTo(116.7, 1);
    expect(new Set(CATALOG.map((c) => c.id)).size).toBe(CATALOG.length);
    for (const t of TEMPLATES) expect(parseRoutine(t.id, t)?.items.length).toBe(t.items.length);
    for (const c of CATALOG as { next?: string }[]) if (c.next) expect(CATALOG.some((x) => x.id === c.next)).toBe(true);
  });
});

describe('insights', () => {
  const flat = (v: number, n: number) => Array.from({ length: n }, (_, i) => v + (i % 2 ? 1 : -1));
  it('gives no readiness without a baseline', () => {
    const r = readiness({ hrv: [40, 41, 42], rhr: [50, 50, 51], sleepH: [7, 7, 8], needH: 8, loadRatio: null });
    expect(r.score).toBeNull();
    expect(r.missing).toContain('2 more nights');
  });
  it('good night scores above a bad one', () => {
    const f = (hrv: number, rhr: number, sleep: number) => readiness({ hrv: [...flat(50, 20), hrv], rhr: [...flat(52, 20), rhr], sleepH: [...flat(7.5, 20), sleep], needH: 8, loadRatio: 1 }).score!;
    expect(f(55, 50, 8.2)).toBeGreaterThan(75);
    expect(f(35, 60, 5)).toBeLessThan(30);
  });
  it('load, sleep, vitals and races', () => {
    const minutes = (bpm: number): [number, number][] => Array.from({ length: 30 }, (_, i) => [i, bpm]);
    expect(trimp(minutes(75), 55, 190)).toBe(0);
    expect(trimp(minutes(165), 55, 190)).toBeGreaterThan(trimp(minutes(130), 55, 190));
    expect(loadSummary([{ date: 'a', load: 50 }]).missing).toContain('13 more days');
    expect(loadSummary(Array.from({ length: 28 }, (_, i) => ({ date: String(i), load: i > 20 ? 60 : 30 }))).ratio).toBeCloseTo(1.6, 1);
    expect(sleepScore({ minutesAsleep: 480, stages: { deep: 90, rem: 115, light: 275, awake: 20 }, efficiency: 95 } as never, 8)!.score).toBeGreaterThan(95);
    expect(vital('x', '', [...flat(50, 20), 80], 3)!.state).toBe('above');
    const p = racePredictions([{ at: 1, km: 5, seconds: 1500 }])!;
    expect(p.races.map((r) => r.name)).toEqual(['5 km', '10 km']);
    expect(p.races[0]!.seconds).toBe(1500);
  });
  it('reads active minutes the way Google really sends them', () => {
    expect(readMetric('active-minutes', { activeMinutes: { activeMinutesRollupByActivityLevel: [{ activityLevel: 'LIGHT', activeMinutesSum: '4' }, { activityLevel: 'VIGOROUS', activeMinutesSum: '6' }] } })).toBe(6);
  });
});

const body = (over = {}) => ({ sport: 'gym', name: 'Test', startedAt: Date.now() - 3_600_000, endedAt: Date.now(), updatedAt: Date.now(), activeS: 3600, sets: [{ ex: 'back-squat', at: Date.now(), weight: 60, reps: 8, rir: 2 }], hr: [[Date.now(), 120], ['x', 1]], ...over });

describe('activities', () => {
  it('a resend is harmless and an old copy does not win', () => {
    const db = openDb(':memory:');
    const a = parseActivity('abcdefgh', body())!;
    expect(a.hr.length).toBe(1);
    expect(saveActivity(db, a)).toBe(true);
    expect(saveActivity(db, a)).toBe(true);
    expect(saveActivity(db, { ...a, name: 'old', updatedAt: a.updatedAt - 1 })).toBe(false);
    expect(listActivities(db, 10)).toHaveLength(1);
    expect(getActivity(db, 'abcdefgh')!.name).toBe('Test');
    expect(exerciseHistory(db)['back-squat']).toHaveLength(1);
    expect(parseActivity('abcdefgh', body({ sport: '<b>' }))).toBeNull();
  });
  it('counts a session recorded by phone and watch once', () => {
    const db = openDb(':memory:');
    const a = parseActivity('abcdefgh', body())!;
    saveActivity(db, a);
    const watch = [{ type: 'WEIGHTLIFTING', start: a.startedAt + 60_000, end: a.endedAt! - 60_000, azm: 5 }];
    expect(recentSessions(db, watch as never, 0)).toHaveLength(1);
  });
  it('plans rest on low readiness and keeps jumps away from volleyball', () => {
    const ins = (score: number | null) => ({ readiness: { score, level: null, parts: [], missing: null, nights: 5 }, load: { ratio: null } as never, running: null });
    expect(dayPlan([], DEFAULTS, ins(25), NOW).plan.kind).toBe('rest');
    const s = { ...DEFAULTS, runs: 0, gym: 0, sport: 1, plyo: 1 };
    expect(dayPlan([{ at: NOW - 24 * 3600_000, kind: 'sport', hard: false }], s, ins(80), NOW).plan.kind).toBe('easy');
    expect(dayPlan([{ at: NOW - 60 * 3600_000, kind: 'sport', hard: false }], s, ins(80), NOW).plan.kind).toBe('plyo');
  });
});

describe('band without a screen', () => {
  const T = Date.UTC(2026, 11, 20, 10);
  const minutes = (n: number, bpm: (i: number) => number, from = T): [number, number][] => Array.from({ length: n }, (_, i) => [from + i * 60_000, bpm(i)]);
  it('notices a lifting session with rests, but not a quiet hour or a short climb', () => {
    const lift = findEfforts([...minutes(30, () => 70), ...minutes(45, (i) => (i % 6 < 4 ? 135 : 100), T + 30 * 60_000), ...minutes(30, () => 70, T + 75 * 60_000)], 60, 190);
    expect(lift).toHaveLength(1);
    expect((lift[0]!.end - lift[0]!.start) / 60_000).toBeGreaterThan(38);
    expect(findEfforts(minutes(60, () => 85), 60, 190)).toHaveLength(0);
    expect(findEfforts(minutes(60, (i) => (i < 8 ? 150 : 70)), 60, 190)).toHaveLength(0);
  });
  it('compares modes by effort × minutes and counts phone and band once', () => {
    const db = openDb(':memory:');
    const start = Date.now() - 3 * 3600_000;
    saveActivity(db, parseActivity('volley-1', { sport: 'beach-volleyball', name: 'V', startedAt: start, endedAt: start + 5_400_000, updatedAt: start, activeS: 5400, rpe: 7 })!);
    const list = sessions(db, [{ type: 'VOLLEYBALL', start: start + 60_000, end: start + 5e6, activeSeconds: 5000, avgHr: 140 }] as never, 0, 60, 190);
    expect(byMode(list, 0)).toEqual([{ mode: 'beach-volleyball', sessions: 1, minutes: 90, load: 630, effort: 7 }]);
    expect(effortFromHr(130, 60, 190)).toBeLessThan(effortFromHr(165, 60, 190)!);
  });
  it('shows jump height going up as a record', () => {
    const db = openDb(':memory:');
    for (const [d, cm] of [[10, 48], [5, 47], [1, 51]] as const) { const at = Date.now() - d * DAY; saveActivity(db, parseActivity(`jump-day-${d}`, { sport: 'plyometrics', name: 'J', startedAt: at, endedAt: at + 1.2e6, updatedAt: at, activeS: 1200, sets: [{ ex: 'approach-jump', at, reps: 3, cm }] })!); }
    expect(progress(db, [], Date.now()).exercises[0]).toMatchObject({ id: 'approach-jump', jump: true, best: 51, change: 3, record: true });
  });
  it('journal: unknown tags dropped, sick means rest, very sore means no strength or jumps', () => {
    const db = openDb(':memory:');
    expect(putJournal(db, '2026-12-22', { tags: ['alcohol', 'x', 'toString'], sore: 9 })).toEqual({ date: '2026-12-22', tags: ['alcohol'], sore: null });
    const ins = { readiness: { score: 80, level: null, parts: [], missing: null, nights: 5 }, load: { ratio: null } as never, running: null };
    const s = { ...DEFAULTS, runs: 0, sport: 0 };
    expect(dayPlan([], s, ins, NOW, { date: '', tags: ['sick'], sore: null }).plan.kind).toBe('rest');
    expect(dayPlan([], s, ins, NOW, { date: '', tags: [], sore: 3 }).plan.kind).toBe('easy');
    expect(dayPlan([], s, ins, NOW).plan.kind).toBe('gym');
  });
  it('bedtime and warnings', () => {
    const night = (d: number) => ({ end: new Date(2026, 11, d, 7, 0).getTime(), minutesAsleep: 420, isMainSleep: true });
    expect(bedtime([night(1), night(2)] as never, 8, 0)).toBeNull();
    expect(bedtime([night(1), night(2), night(3)] as never, 8, 5)).toEqual({ bed: '21:45', wake: '07:00', hours: 9 });
    const v = (label: string, state: string) => ({ label, state }) as never;
    expect(warning([v('HRV', 'below'), v('Resting heart rate', 'usual')])).toBeNull();
    expect(warning([v('HRV', 'below'), v('Resting heart rate', 'above')])).toContain('Go easy');
  });
  it('knows the mode of a routine and the next step of a skill', () => {
    for (const t of TEMPLATES as { mode?: string; items: { id: string }[] }[]) if (t.mode) expect(modeOf(t.items)).toBe(t.mode);
    const tuck = CATALOG.find((c) => c.id === 'tuck-front-lever')!;
    expect(next([{ at: NOW - 3 * DAY, sets: [{ secs: 20 }, { secs: 20 }] }], {}, tuck).why).toContain('advanced tuck front lever');
  });
});

describe('AI coach', () => {
  const reply = (text: string, stop = 'end_turn') => ({ content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }], stop_reason: stop, usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }) as unknown as Anthropic.Message;
  const make = (res: Anthropic.Message, env = {}) => { const create = vi.fn(async (_: unknown) => res); const db = openDb(':memory:'); return { create, db, coach: new Coach(loadConfig({ DB_PATH: ':memory:', ...env }), db, { create } as unknown as Messages) }; };
  it('logs the cost, and an identical question is free', async () => {
    const { coach, create } = make(reply('Rest.'));
    expect((await coach.ask('Train today?', 'data')).cached).toBe(false);
    expect(coach.status().usd).toBeCloseTo(0.0002, 6);
    coach.clear();
    expect((await coach.ask('Train today?', 'data')).cached).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]![0]).toMatchObject({ model: 'claude-haiku-5-5', output_config: { effort: 'low' } });
  });
  it('stops at the monthly budget', async () => {
    const { coach, create } = make(reply('x'), { AI_MONTHLY_BUDGET_USD: '0.0001' });
    await coach.ask('one', 'd');
    await expect(coach.ask('two', 'd')).rejects.toMatchObject({ status: 402 });
    expect(create).toHaveBeenCalledTimes(1);
  });
  it('switches to a local AI: free, no key sent, and past the budget', async () => {
    const seen: { auth?: string; body: any }[] = [];
    let answer: object = { choices: [{ finish_reason: 'stop', message: { content: '<think>hm</think>Rest.' } }], usage: { prompt_tokens: 900, completion_tokens: 20 } };
    const srv = createServer((q, r) => { let b = ''; q.on('data', (x) => (b += x)); q.on('end', () => { seen.push({ auth: q.headers.authorization, body: JSON.parse(b) }); r.setHeader('content-type', 'application/json').end(JSON.stringify(answer)); }); });
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
    try {
      const { coach, create } = make(reply('Claude.'), { LOCAL_AI_URL: `http://127.0.0.1:${(srv.address() as AddressInfo).port}/v1/`, LOCAL_AI_MODEL: 'm', AI_MONTHLY_BUDGET_USD: '0' });
      expect(coach.status().providers.map((p) => p.id)).toEqual(['builtin', 'local']);
      expect(coach.status('local')).toMatchObject({ provider: 'local', free: true });
      expect((await coach.ask('Train?', 'd', 'local')).text).toBe('Rest.');
      await expect(coach.ask('Train?', 'd', 'builtin')).rejects.toMatchObject({ status: 402 });
      expect(create).not.toHaveBeenCalled();
      expect(coach.status().usd).toBe(0);
      expect(seen[0]).toMatchObject({ body: { model: 'm', max_tokens: 3000 } });
      expect(seen[0]!.auth).toBeUndefined();
      answer = { choices: [{ finish_reason: 'length', message: { content: 'half' } }] };
      await expect(coach.ask('More?', 'd', 'local')).rejects.toMatchObject({ status: 502 });
    } finally { srv.close(); }
    await expect(make(reply('x'), { LOCAL_AI_URL: 'http://127.0.0.1:1/v1', LOCAL_AI_MODEL: 'm' }).coach.ask('q', 'd', 'local')).rejects.toMatchObject({ status: 502 });
  });
  it('drops unknown exercises and refuses cut-off answers', async () => {
    const r = await make(reply(JSON.stringify({ name: 'A', note: '', items: [{ id: 'back-squat', sets: 3, lo: 5, hi: 8 }, { id: 'nope', sets: 1, lo: 1, hi: 1 }] }))).coach.routine('', 'd');
    expect(r.items).toHaveLength(1);
    await expect(make(reply('half', 'max_tokens')).coach.ask('q', 'd')).rejects.toMatchObject({ status: 502 });
  });
});

describe('over HTTP', () => {
  let app: ReturnType<typeof createApp>;
  beforeAll(() => { app = createApp({ cfg: loadConfig({ PUBLIC_URL: 'http://localhost:1', TZ: 'UTC', DB_PATH: ':memory:' }), db: openDb(':memory:'), syncer: null, publicDir: 'public' }); });
  const call = (path: string, method = 'GET', b?: unknown) => app.request(`http://localhost:1${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: b === undefined ? undefined : JSON.stringify(b) });
  it('stores an activity and turns it into the next target; demo data stays out of the plan', async () => {
    expect((await call('/api/activities/abcdefgh', 'PUT', body())).status).toBe(200);
    expect((await call('/api/activities/abcdefgh', 'PUT', {})).status).toBe(400);
    const t = await (await call('/api/train')).json();
    expect(t.history['back-squat'][0].sets[0].weight).toBe(60);
    expect(t.readiness).toBeNull();
    const a = await (await call('/api/ai')).json();
    expect(a.summary).toContain('No band data yet');
    expect(a.summary).toContain('Back squat');
    expect((await call('/api/ai/ask', 'POST', { text: 'hi' })).status).toBe(503);
    expect((await (await call('/api/insights?demo=1')).json()).readiness.score).toBeGreaterThan(0);
  });
  it('switches AI app, and only accepts known apps and https links', async () => {
    const put = async (b: unknown) => (await call('/api/train/settings', 'PUT', b)).json();
    expect(await put({ aiApp: 'chatgpt' })).toMatchObject({ aiApp: 'chatgpt', runs: 2 });
    expect(await put({ aiApp: 'nope', runs: 3 })).toMatchObject({ aiApp: 'chatgpt', runs: 3 });
    expect((await put({ aiUrl: 'javascript:alert(1)' })).aiUrl).toBe('');
    expect((await put({ aiUrl: 'https://chat.example.test/x' })).aiUrl).toBe('https://chat.example.test/x');
  });
  it('an AI cannot prescribe 360 jumps', () => {
    const r = limitRoutine(parseRoutine('x', { name: 'x', items: [{ id: 'pogo-jump', sets: 9, lo: 180, hi: 360 }, { id: 'back-squat', sets: 3, lo: 5, hi: 8 }] })!);
    const pogo = CATALOG.find((c) => c.id === 'pogo-jump')!;
    expect(r.items[0]!.sets).toBe(6);
    expect(r.items[0]!.hi).toBeLessThanOrEqual(Math.ceil(pogo.hi * 1.5));
    expect(r.items[1]).toMatchObject({ sets: 3, lo: 5, hi: 8 });
  });
  it('keeps own routines', () => {
    const db = openDb(':memory:');
    saveRoutine(db, parseRoutine('mine', { name: 'Mine', items: [{ id: 'plank', sets: 2, lo: 20, hi: 40 }] })!);
    expect(listRoutines(db)[0]).toMatchObject({ id: 'mine', own: true });
  });
});
