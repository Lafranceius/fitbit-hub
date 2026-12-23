import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccessVerifier } from '../src/access.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { realSource } from '../src/data.js';
import { kvSet, openDb } from '../src/db.js';
import { makeClient } from '../src/google/client.js';
import { dateFilter, typeById } from '../src/google/catalog.js';
import { buildAuthUrl } from '../src/google/oauth.js';
import { normalizeExercise, normalizeSleep, pointTimes, readMetric } from '../src/normalize.js';
import { liveSentence, parseRunInput, setLive, _resetLiveForTests } from '../src/runs.js';
import { Syncer } from '../src/sync.js';
import { localMidnight, tzOffsetMs } from '../src/time.js';

const cfg = (extra: Record<string, string> = {}) =>
  loadConfig({ PUBLIC_URL: 'https://fit.example.test', TZ: 'Europe/Berlin', DB_PATH: ':memory:', GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'secret', ...extra });

// Shapes copied from the Google Health API docs (developers.google.com/health).
const STEPS_POINT = {
  name: 'users/me/dataTypes/steps/dataPoints/1',
  dataSource: { recordingMethod: 'PASSIVELY_MEASURED', device: { manufacturer: '', displayName: 'Charge 6' }, platform: 'FITBIT' },
  steps: {
    interval: {
      startTime: '2026-03-04T07:05:00Z', startUtcOffset: '0s', endTime: '2026-03-04T07:06:00Z', endUtcOffset: '0s',
      civilStartTime: { date: { year: 2026, month: 3, day: 4 }, time: { hours: 7, minutes: 5 } },
    },
    count: '40',
  },
};
const STEPS_DAILY = { civilStartTime: { date: { year: 2026, month: 2, day: 26 }, time: {} }, civilEndTime: { date: { year: 2026, month: 2, day: 27 } }, steps: { countSum: '3822' } };
const EXERCISE = {
  name: 'users/x/dataTypes/exercise/dataPoints/9',
  exercise: {
    interval: { startTime: '2026-03-04T17:00:00Z', endTime: '2026-03-04T17:31:00Z', civilStartTime: { date: { year: 2026, month: 3, day: 4 } } },
    exerciseType: 'RUNNING',
    activeDuration: '1800s',
    metricsSummary: { caloriesKcal: 412, distanceMillimeters: '5400000', steps: '5100', averageHeartRateBeatsPerMinute: 151, averagePaceSecondsPerMeter: 0.3333, activeZoneMinutes: 41, elevationGainMillimeters: 23000 },
    exerciseMetadata: { hasGps: true },
  },
};
const SLEEP = {
  name: 'users/x/dataTypes/sleep/dataPoints/3',
  sleep: {
    interval: { startTime: '2026-03-03T22:10:00Z', endTime: '2026-03-04T06:00:00Z' },
    type: 'STAGES',
    summary: { minutesAsleep: 430, minutesAwake: 40, stagesSummary: [{ type: 'DEEP', minutes: 70 }, { type: 'LIGHT', minutes: 250 }, { type: 'REM', minutes: 110 }, { type: 'AWAKE', minutes: 40 }] },
    stages: [{ type: 'LIGHT', interval: { startTime: '2026-03-03T22:10:00Z', endTime: '2026-03-03T22:40:00Z' } }],
  },
};

describe('normalize', () => {
  it('reads steps points and daily rollups', () => {
    expect(pointTimes('steps', STEPS_POINT)).toEqual({ start: Date.parse('2026-03-04T07:05:00Z'), end: Date.parse('2026-03-04T07:06:00Z'), date: '2026-03-04' });
    expect(readMetric('steps', STEPS_POINT)).toBe(40);
    expect(readMetric('steps', STEPS_DAILY)).toBe(3822);
  });
  it('reads units from key names', () => {
    expect(readMetric('distance', { distance: { millimetersSum: '5400000' } })).toBeCloseTo(5.4);
    expect(readMetric('weight', { weight: { sampleTime: { physicalTime: '2026-03-04T07:00:00Z' }, weightGrams: 76400 } })).toBeCloseTo(76.4);
    expect(readMetric('heart-rate', { heartRate: { beatsPerMinuteMin: 50, beatsPerMinuteAvg: 61.2, beatsPerMinuteMax: 90 } })).toBe(61.2);
  });
  it('normalizes an exercise', () => {
    const e = normalizeExercise(EXERCISE);
    expect(e).toMatchObject({ type: 'RUNNING', name: 'Running', distanceKm: 5.4, calories: 412, avgHr: 151, azm: 41, activeSeconds: 1800, hasGps: true, elevationM: 23 });
    expect(e.paceSecPerKm).toBeCloseTo(333.3, 0);
  });
  it('normalizes sleep, preferring the stage summary', () => {
    const s = normalizeSleep(SLEEP, (ts) => new Date(ts).toISOString().slice(0, 10));
    expect(s).toMatchObject({ date: '2026-03-04', minutesAsleep: 430, minutesAwake: 40, stages: { deep: 70, light: 250, rem: 110, awake: 40 } });
  });
});

describe('catalog filters', () => {
  it('uses snake_case fields per record kind', () => {
    expect(dateFilter(typeById.get('steps')!, '2026-03-01', '2026-03-02')).toBe('steps.interval.civil_start_time >= "2026-03-01" AND steps.interval.civil_start_time < "2026-03-02"');
    expect(dateFilter(typeById.get('body-fat')!, 'a', 'b')).toBe('body_fat.sample_time.civil_time >= "a" AND body_fat.sample_time.civil_time < "b"');
    expect(dateFilter(typeById.get('daily-heart-rate-variability')!, 'a', 'b')).toContain('daily_heart_rate_variability.date >= "a"');
    expect(dateFilter(typeById.get('sleep')!, 'a', 'b')).toContain('sleep.interval.civil_end_time');
    expect(dateFilter(typeById.get('food')!, 'a', 'b')).toBeNull();
  });
});

describe('time', () => {
  it('finds local midnight across DST', () => {
    expect(new Date(localMidnight('2026-01-15', 'Europe/Berlin')).toISOString()).toBe('2026-01-14T23:00:00.000Z');
    expect(new Date(localMidnight('2026-07-15', 'Europe/Berlin')).toISOString()).toBe('2026-07-14T22:00:00.000Z');
    expect(tzOffsetMs(Date.parse('2026-07-15T12:00:00Z'), 'Europe/Berlin')).toBe(7_200_000);
  });
});

describe('oauth', () => {
  it('asks for offline access, all read scopes, PKCE and state', () => {
    const db = openDb(':memory:');
    const url = new URL(buildAuthUrl(cfg(), db));
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('redirect_uri')).toBe('https://fit.example.test/oauth/callback');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')).toBeTruthy();
    expect(url.searchParams.get('scope')).toContain('googlehealth.sleep.readonly');
    expect(url.searchParams.get('scope')).not.toContain('writeonly');
  });
});

// ---------------------------------------------------------------- Cloudflare Access

function makeJwt(privateKey: any, kid: string, claims: Record<string, unknown>) {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const s = sign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey).toString('base64url');
  return `${h}.${p}.${s}`;
}

describe('Cloudflare Access', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1' };
  const team = 'team.cloudflareaccess.com';
  const now = Date.parse('2026-12-21T12:00:00Z');
  const verifier = new AccessVerifier(team, 'aud123', async () => [jwk as any], () => now);
  const good = { aud: ['aud123'], iss: `https://${team}`, exp: now / 1000 + 600, iat: now / 1000, email: 'me@example.test' };

  it('accepts a valid token and rejects tampering, wrong audience, wrong issuer and expiry', async () => {
    expect((await verifier.verify(makeJwt(privateKey, 'k1', good)))?.email).toBe('me@example.test');
    expect(await verifier.verify(makeJwt(privateKey, 'k1', { ...good, aud: ['other'] }))).toBeNull();
    expect(await verifier.verify(makeJwt(privateKey, 'k1', { ...good, iss: 'https://evil.cloudflareaccess.com' }))).toBeNull();
    expect(await verifier.verify(makeJwt(privateKey, 'k1', { ...good, exp: now / 1000 - 3600 }))).toBeNull();
    const t = makeJwt(privateKey, 'k1', good).split('.');
    t[1] = Buffer.from(JSON.stringify({ ...good, email: 'attacker@x' })).toString('base64url');
    expect(await verifier.verify(t.join('.'))).toBeNull();
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    expect(await verifier.verify(makeJwt(other, 'k1', good))).toBeNull();
    expect(await verifier.verify(undefined)).toBeNull();
    expect(await verifier.verify('a.b.c')).toBeNull();
  });

  it('app: locked via tunnel without Access, open locally, token required with Access', async () => {
    const db = openDb(':memory:');
    const open = createApp({ cfg: cfg(), db, syncer: null, publicDir: 'public' });
    expect((await open.request('/api/status', { headers: { 'cf-ray': 'abc' } })).status).toBe(503);
    expect((await open.request('/api/status')).status).toBe(200);
    expect((await open.request('/healthz', { headers: { 'cf-ray': 'abc' } })).status).toBe(200);

    const locked = createApp({ cfg: cfg({ CF_ACCESS_TEAM_DOMAIN: team, CF_ACCESS_AUD: 'aud123' }), db, syncer: null, publicDir: 'public', verifier });
    expect((await locked.request('/api/status')).status).toBe(403);
    expect((await locked.request('/')).status).toBe(403);
    const ok = await locked.request('/api/status', { headers: { 'cf-access-jwt-assertion': makeJwt(privateKey, 'k1', good) } });
    expect(ok.status).toBe(200);
    expect((await ok.json()).identity).toBe('me@example.test');
  });

  it('app: a service token can read the widget and nothing else', async () => {
    const app = createApp({ cfg: cfg({ CF_ACCESS_TEAM_DOMAIN: team, CF_ACCESS_AUD: 'aud123' }), db: openDb(':memory:'), syncer: null, publicDir: 'public', verifier });
    const { email: _, ...rest } = good;
    const headers = { 'cf-access-jwt-assertion': makeJwt(privateKey, 'k1', { ...rest, common_name: 'widget.access' }) };
    const w = await app.request('/api/widget', { headers });
    expect(w.status).toBe(200);
    expect(await w.json()).toMatchObject({ readiness: null, steps: null, heart: null, plan: expect.any(String) });
    for (const p of ['/api/live', '/api/say']) expect((await app.request(p, { headers })).status).toBe(200);
    for (const p of ['/', '/api/day', '/api/activities', '/mcp', '/api/ai']) expect((await app.request(p, { headers })).status).toBe(403);
    expect((await app.request('/api/live', { method: 'POST', headers, body: '{}' })).status).toBe(403);
  });

  it('app: refuses cross-site POSTs', async () => {
    const app = createApp({ cfg: cfg(), db: openDb(':memory:'), syncer: null, publicDir: 'public' });
    const run = { startedAt: 1.8e12, endedAt: 1.8e12 + 600_000, distanceM: 2000, movingS: 600, splits: [], track: [] };
    expect((await app.request('/api/runs', { method: 'POST', body: JSON.stringify(run), headers: { origin: 'https://evil.test' } })).status).toBe(403);
    const res = await app.request('/api/runs', { method: 'POST', body: JSON.stringify(run), headers: { origin: 'https://fit.example.test', 'content-type': 'application/json' } });
    expect(res.status).toBe(201);
    expect((await res.json()).avgPace).toBe(300);
  });
});

// ---------------------------------------------------------------- runs

describe('runs', () => {
  afterEach(() => _resetLiveForTests());
  it('rejects implausible runs', () => {
    expect(parseRunInput({ startedAt: 5, endedAt: 6, distanceM: 1, movingS: 1 })).toBeNull();
    expect(parseRunInput(null)).toBeNull();
  });
  it('speaks the live state for Siri', () => {
    expect(liveSentence(null)).toBe('No run in progress.');
    setLive({ running: true, distanceM: 3210, movingS: 1100, paceSecPerKm: 352, targetPace: 330, tolerance: 10 });
    expect(liveSentence((setLive({ running: true, distanceM: 3210, movingS: 1100, paceSecPerKm: 352, targetPace: 330, tolerance: 10 })))).toBe('Pace 5 52. 3.21 kilometers in 18 minutes 20. Speed up, target is 5 30.');
  });
});

// ---------------------------------------------------------------- sync against a fake API

describe('sync', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('pulls lists, daily rollups and intraday windows into the database', async () => {
    const db = openDb(':memory:');
    const c = cfg({ BACKFILL_DAYS: '3' });
    kvSet(db, 'google_tokens', { access_token: 'tok', refresh_token: 'r', expires_at: Date.now() + 3600_000, scope: '', connected_at: Date.now() });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());
    const [y, m, d] = today.split('-').map(Number);
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: URL, init: RequestInit) => {
      const u = new URL(String(url));
      calls.push(`${init.method} ${u.pathname}`);
      expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (u.pathname.endsWith('/exercise/dataPoints')) return json({ dataPoints: [EXERCISE] });
      if (u.pathname.endsWith('/sleep/dataPoints')) return json({ dataPoints: [SLEEP] });
      if (u.pathname.endsWith('/body-fat/dataPoints') && u.searchParams.has('filter')) return new Response(JSON.stringify({ error: { code: 400, status: 'INVALID_ARGUMENT', message: 'bad filter' } }), { status: 400 });
      if (u.pathname.endsWith('steps/dataPoints:dailyRollUp')) return json({ rollupDataPoints: [{ civilStartTime: { date: { year: y, month: m, day: d } }, steps: { countSum: '8123' } }] });
      if (u.pathname.endsWith('heart-rate/dataPoints:rollUp')) return json({ rollupDataPoints: [{ startTime: new Date(localMidnight(today, 'Europe/Berlin') + 3600_000).toISOString(), heartRate: { beatsPerMinuteAvg: 64 } }] });
      if (u.pathname.endsWith('/pairedDevices')) return json({ pairedDevices: [{ deviceVersion: 'Charge 6', batteryLevel: 80 }] });
      return json({});
    }));
    const syncer = new Syncer(c, db, makeClient(c, db));
    const summary = await syncer.sync('test');
    expect(summary.failed).toBe(0);
    expect(calls.some((x) => x.startsWith('POST /v4/users/me/dataTypes/steps/dataPoints:dailyRollUp'))).toBe(true);
    expect(calls.some((x) => x.startsWith('GET /v4beta/users/me/dataTypes/speed/dataPoints'))).toBe(true);
    // body-fat: filter rejected once, then retried without a filter
    expect(calls.filter((x) => x.includes('/body-fat/')).length).toBe(2);

    const src = realSource(c, db);
    const day = src.day(today);
    expect(day.steps).toBe(8123);
    expect(day.hr).toEqual([[localMidnight(today, 'Europe/Berlin') + 3600_000, 64]]);
    expect(src.exercises(5)[0].distanceKm).toBe(5.4);
    const errs = db.prepare('SELECT type, mode, last_error FROM sync_state WHERE last_error IS NOT NULL').all();
    expect(errs).toEqual([{ type: 'body-fat', mode: 'list', last_error: expect.stringContaining('Date filter rejected') }]);
  }, 60_000);
});
