import { ROLE } from './role.js';
import { dayParts, partsText, syncedTo, totals } from './day.js';
import { Hono } from 'hono';
import { serveStatic } from '@hono/node-server/serve-static';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AccessVerifier, accessGuard } from './access.js';
import { deleteActivity, getActivity, listActivities, parseActivity, saveActivity } from './activities.js';
import { AiError, Coach } from './ai.js';
import { accessConfigured, googleConfigured, type Config } from './config.js';
import { kvGet, type DB } from './db.js';
import { nowDoing } from './log.js';
import { handleMcp } from './mcp.js';
import { pickSource, TREND_METRICS } from './data.js';
import { DATA_TYPES, READ_SCOPES } from './google/catalog.js';
import { authError, buildAuthUrl, disconnect, getTokens, grantedScopes, handleCallback, redirectUri } from './google/oauth.js';
import { deleteRun, getLive, getRun, listRuns, liveSentence, parseRunInput, saveRun, setLive } from './runs.js';
import { buildInsights, type Insights } from './insights.js';
import { dayPlan, exerciseHistory, getSettings, listRoutines, maxHeartRate, parseRoutine, putSettings, recentSessions, runEfforts, saveRoutine, trainingSummary } from './train.js';
import { dismiss, effects, getJournal, noticed, progress, putJournal, sessions, TAGS } from './progress.js';
import type { Syncer, SyncSummary } from './sync.js';
import { addDays, isDate, localDate, localMidnight } from './time.js';

export interface AppDeps {
  cfg: Config;
  db: DB;
  syncer: Syncer | null;
  publicDir: string;
  verifier?: AccessVerifier | null;
  coach?: Coach;
}

const SPA_ROUTES = ['/', '/trends', '/activity', '/sleep', '/run', '/data', '/live', '/coach', '/more', '/progress', '/setup'];

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'", // style attributes only; scripts stay strict
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self' https://accounts.google.com",
].join('; ');

export function createApp({ cfg, db, syncer, publicDir, verifier, coach = new Coach(cfg, db) }: AppDeps) {
  const app = new Hono();
  const v = verifier !== undefined ? verifier : accessConfigured(cfg) ? new AccessVerifier(cfg.accessTeamDomain, cfg.accessAud) : null;
  const publicOrigin = new URL(cfg.publicUrl).origin;
  let indexHtml: string | null = null;
  const index = () => (indexHtml ??= readFileSync(join(publicDir, 'index.html'), 'utf8'));

  app.get('/healthz', (c) => c.text('ok'));

  app.use('*', async (c, next) => {
    await next();
    c.header('Content-Security-Policy', CSP);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'same-origin');
    c.header('Permissions-Policy', 'geolocation=(self), microphone=(self), bluetooth=(self), screen-wake-lock=(self), camera=()');
    if (c.req.path.startsWith('/api/') || c.req.path.startsWith('/oauth/')) c.header('Cache-Control', 'no-store');
  });

  app.use('*', accessGuard(cfg, v));

  // CSRF: state-changing requests must come from our own pages.
  app.use('*', async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      const origin = c.req.header('origin');
      const site = c.req.header('sec-fetch-site');
      if (c.req.path === '/mcp' && origin === 'https://claude.ai') return next(); // the connector; Access has checked who it is
      if ((origin && origin !== publicOrigin) || (site && site !== 'same-origin' && site !== 'none')) {
        return c.json({ error: 'cross-site request refused' }, 403);
      }
    }
    return next();
  });

  // ---------------------------------------------------------------- pages
  for (const route of SPA_ROUTES) app.get(route, (c) => c.html(index(), 200, { 'Cache-Control': 'no-cache' }));
  app.get('/activities/:id', (c) => c.html(index(), 200, { 'Cache-Control': 'no-cache' }));
  app.get('/runs/:id', (c) => c.html(index(), 200, { 'Cache-Control': 'no-cache' }));
  app.get('/sw.js', serveStatic({ root: publicDir, path: 'sw.js', onFound: (_p, c) => { c.header('Cache-Control', 'no-cache'); c.header('Service-Worker-Allowed', '/'); } }));
  app.use('/*', serveStatic({ root: publicDir, onFound: (_p, c) => { c.header('Cache-Control', 'no-cache'); } }));

  // ---------------------------------------------------------------- dashboard data
  const today = () => localDate(Date.now(), cfg.timeZone);
  const source = (demo: string | undefined) => pickSource(cfg, db, demo === '1');

  app.get('/api/status', (c) => {
    const tokens = getTokens(db);
    const state = db.prepare('SELECT COUNT(*) AS n, SUM(last_error IS NOT NULL) AS errors FROM sync_state').get() as { n: number; errors: number | null };
    const devices = kvGet<{ pairedDevices?: unknown[] }>(db, 'meta:devices')?.pairedDevices ?? [];
    return c.json({
      today: today(),
      timeZone: cfg.timeZone,
      googleConfigured: googleConfigured(cfg),
      accessConfigured: accessConfigured(cfg),
      identity: c.get('identity' as never) ?? null,
      connected: Boolean(tokens),
      connectedAt: tokens?.connected_at ?? null,
      authError: authError(db) ?? null,
      demo: source(c.req.query('demo')).demo,
      redirectUri: redirectUri(cfg),
      lastSync: kvGet<SyncSummary>(db, 'last_sync') ?? null,
      syncing: syncer?.busy ?? false,
      progress: syncer?.progress ?? null,
      syncIntervalMin: cfg.syncIntervalMin,
      typesTracked: state.n,
      typesWithErrors: state.errors ?? 0,
      devices,
      profile: kvGet(db, 'meta:profile') ?? null,
    });
  });

  app.get('/api/day', (c) => {
    const date = c.req.query('date');
    return c.json(source(c.req.query('demo')).day(isDate(date) ? date : today()));
  });

  app.get('/api/day/parts', (c) => {
    const date = c.req.query('date');
    return c.json({ parts: dayParts(db, source(c.req.query('demo')), isDate(date) ? date : today(), cfg.timeZone), syncedTo: syncedTo(db) });
  });
  // During a session: what the band has counted since it started, as far as it has synced.
  app.get('/api/band/since', async (c) => {
    const from = Number(c.req.query('from'));
    if (!Number.isFinite(from) || from < Date.now() - 86_400_000 || from > Date.now()) return c.json({ error: 'invalid from' }, 400);
    if (syncer && getTokens(db)) await syncer.syncMovement().catch(() => {});
    return c.json({ ...totals(db, from, Date.now()), syncedTo: syncedTo(db) });
  });

  app.get('/api/trends', (c) => {
    const days = Math.min(365, Math.max(7, Number(c.req.query('days')) || 30));
    return c.json({ ...source(c.req.query('demo')).trends(days, today()), metrics: TREND_METRICS });
  });

  app.get('/api/exercises', (c) => {
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit')) || 30));
    return c.json({ exercises: source(c.req.query('demo')).exercises(limit) });
  });

  app.get('/api/sleeps', (c) => {
    const days = Math.min(90, Math.max(1, Number(c.req.query('days')) || 14));
    return c.json({ sleeps: source(c.req.query('demo')).sleeps(days, today()) });
  });

  app.get('/api/types', (c) => {
    const states = db.prepare('SELECT * FROM sync_state').all() as Record<string, unknown>[];
    const counts = new Map<string, number>();
    for (const r of db.prepare('SELECT type, COUNT(*) AS n FROM points GROUP BY type').all() as { type: string; n: number }[]) counts.set(`${r.type}:list`, r.n);
    for (const r of db.prepare('SELECT type, COUNT(*) AS n FROM daily GROUP BY type').all() as { type: string; n: number }[]) counts.set(`${r.type}:daily`, r.n);
    for (const r of db.prepare('SELECT type, COUNT(*) AS n FROM intraday GROUP BY type').all() as { type: string; n: number }[]) counts.set(`${r.type}:intraday`, r.n);
    const granted = grantedScopes(db);
    const types = DATA_TYPES.map((t) => {
      const modes = (['list', 'daily', 'intraday'] as const).filter((m) => (m === 'list' ? t.list : m === 'daily' ? t.daily : t.intradayWindowS));
      return {
        id: t.id, label: t.label, group: t.group, kind: t.kind, beta: Boolean(t.beta), note: t.note ?? null,
        scope: t.scope, granted: granted.size === 0 ? null : granted.has(READ_SCOPES[t.scope]),
        modes: modes.map((m) => ({ mode: m, rows: counts.get(`${t.id}:${m}`) ?? 0, state: states.find((s) => s.type === t.id && s.mode === m) ?? null })),
      };
    });
    const meta = states.find((s) => s.type === 'profile') ?? null;
    return c.json({ types, meta });
  });

  app.get('/api/raw/:type', (c) => {
    const type = c.req.param('type');
    const mode = c.req.query('mode') ?? 'list';
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit')) || 20));
    if (type === 'profile') {
      return c.json({ items: ['identity', 'profile', 'settings', 'devices'].map((k) => ({ key: k, value: kvGet(db, `meta:${k}`) ?? null })) });
    }
    const sql = mode === 'daily' ? 'SELECT date AS k, json FROM daily WHERE type = ? ORDER BY date DESC LIMIT ?'
      : mode === 'intraday' ? 'SELECT ts AS k, json FROM intraday WHERE type = ? ORDER BY ts DESC LIMIT ?'
        : 'SELECT id AS k, json FROM points WHERE type = ? ORDER BY COALESCE(start_ts, 0) DESC, civil_date DESC LIMIT ?';
    const rows = db.prepare(sql).all(type, limit) as { k: string; json: string }[];
    return c.json({ items: rows.map((r) => ({ key: r.k, value: JSON.parse(r.json) })) });
  });

  app.post('/api/sync', async (c) => {
    if (!syncer || !getTokens(db)) return c.json({ error: 'not connected' }, 409);
    if (c.req.query('quick') === '1') {
      await syncer.quickSync();
      return c.json({ done: true });
    }
    void syncer.sync('manual').catch((e: Error) => console.error('manual sync failed:', e.message));
    return c.json({ started: true });
  });

  // ---------------------------------------------------------------- insights and training
  let memo: { key: string; value: Insights } | null = null;
  const insights = (date: string, demo?: string) => {
    const src = source(demo);
    const since = localMidnight(addDays(date, -60), cfg.timeZone);
    const maxHr = maxHeartRate(db);
    const { sleepNeedH } = getSettings(db);
    const runs = db.prepare('SELECT COUNT(*) AS n FROM runs').get() as { n: number };
    // Reading 28 days of minutes takes a moment on a Pi, so keep the answer until something changes.
    const key = [date, src.demo, maxHr, sleepNeedH, runs.n, kvGet<SyncSummary>(db, 'last_sync')?.at, src.demo ? Math.floor(Date.now() / 60_000) : 0].join();
    if (memo?.key !== key) memo = { key, value: buildInsights(src, date, { maxHr, sleepNeedH }, runEfforts(db, src.demo ? [] : src.exercises(200), since)) };
    return memo.value;
  };
  const training = () => {
    const date = today();
    const ins = insights(date);
    const src = source(undefined);
    const done = recentSessions(db, src.demo ? [] : src.exercises(60), Date.now() - 14 * 86_400_000);
    // Demo numbers must never steer real training.
    const safe = ins.demo ? { ...ins, readiness: { score: null, level: null, parts: [], missing: 'No band data yet.', nights: 0 }, load: { ...ins.load, ratio: null, target: null } } : ins;
    const list = sessions(db, src.demo ? [] : src.exercises(120), Date.now() - 57 * 86_400_000, safe.restHr, safe.maxHr);
    const journal = getJournal(db, date);
    return { date, ins: safe, done, list, journal, ...dayPlan(done, getSettings(db), safe, Date.now(), journal) };
  };

  app.get('/api/insights', (c) => {
    const date = c.req.query('date');
    return c.json(insights(isDate(date) ? date : today(), c.req.query('demo')));
  });
  app.get('/api/train', (c) => {
    const t = training();
    return c.json({ settings: getSettings(db), plan: t.plan, week: t.week, readiness: t.ins.readiness.score, restHr: t.ins.restHr, maxHr: t.ins.maxHr, zones: t.ins.zones.map(({ name, min, max }) => ({ name, min, max })), routines: listRoutines(db), history: exerciseHistory(db) });
  });
  app.put('/api/train/settings', async (c) => c.json(putSettings(db, await c.req.json().catch(() => null))));
  app.put('/api/routines/:id', async (c) => {
    const r = parseRoutine(c.req.param('id'), await c.req.json().catch(() => null));
    if (!r) return c.json({ error: 'invalid routine' }, 400);
    saveRoutine(db, r);
    return c.json(r);
  });
  app.delete('/api/routines/:id', (c) => { db.prepare('DELETE FROM routines WHERE id = ?').run(c.req.param('id')); return c.json({ deleted: true }); });

  app.get('/api/activities', (c) => c.json({ activities: listActivities(db, Math.min(200, Math.max(1, Number(c.req.query('limit')) || 50))) }));
  app.get('/api/activities/:id', (c) => {
    const a = getActivity(db, c.req.param('id'));
    return a ? c.json({ ...a, band: totals(db, a.startedAt, a.endedAt ?? a.updatedAt), zones: insights(today()).zones.map(({ name, min, max }) => ({ name, min, max })) }) : c.json({ error: 'not found' }, 404);
  });
  app.put('/api/activities/:id', async (c) => {
    const a = parseActivity(c.req.param('id'), await c.req.json().catch(() => null));
    if (!a) return c.json({ error: 'invalid activity' }, 400);
    return c.json({ saved: saveActivity(db, a) });
  });
  app.delete('/api/activities/:id', (c) => (deleteActivity(db, c.req.param('id')) ? c.json({ deleted: true }) : c.json({ error: 'not found' }, 404)));
  app.get('/api/widget', async (c) => {
    const t = training();
    const day = source(undefined).demo ? null : source(undefined).day(t.date);
    const heart = syncer && getTokens(db) ? await syncer.latestHeartRate().catch(() => null) : null;
    return c.json({ readiness: t.ins.readiness.score, plan: t.plan.title, detail: t.plan.detail, steps: day?.steps ?? null, heart, bed: day ? t.ins.sleep.tonight?.bed ?? null : null });
  });
  app.get('/api/progress', (c) => { const t = training(); return c.json({ ...progress(db, t.list, Date.now()), effects: effects(db, source(undefined), t.date) }); });
  app.get('/api/band', (c) => { const i = insights(today()); return c.json({ noticed: noticed(db, source(undefined), today(), i.restHr, i.maxHr), journal: getJournal(db, today()), tags: TAGS }); });
  app.post('/api/band/dismiss', async (c) => {
    const b = (await c.req.json().catch(() => null)) as { start?: unknown } | null;
    if (typeof b?.start !== 'number' || !Number.isFinite(b.start)) return c.json({ error: 'start missing' }, 400);
    dismiss(db, b.start);
    return c.json({ ok: true });
  });
  app.put('/api/journal', async (c) => c.json(putJournal(db, today(), await c.req.json().catch(() => null))));
  app.get('/api/heart/latest', async (c) => {
    if (!syncer || !getTokens(db)) return c.json({ heart: null });
    return c.json({ heart: await syncer.latestHeartRate().catch(() => null) });
  });

  // ---------------------------------------------------------------- AI coach
  const summary = () => { const t = training(); return trainingSummary(db, t.ins, t.done, t.plan, t.date, t.list, t.journal, cfg.timeZone, partsText(dayParts(db, source(undefined), t.date, cfg.timeZone), cfg.timeZone)); };
  const aiId = () => getSettings(db).aiApp;
  const ai = async <T>(fn: () => Promise<T>): Promise<Response> => {
    try { return Response.json({ ...(await fn()), status: coach.status(aiId()) }); } catch (e) {
      if (e instanceof AiError) return Response.json({ error: e.message }, { status: e.status });
      throw e;
    }
  };
  const words = async (c: { req: { json(): Promise<unknown> } }) => { const b = (await c.req.json().catch(() => null)) as { text?: unknown } | null; return typeof b?.text === 'string' ? b.text.trim().slice(0, 1500) : ''; };
  app.get('/api/ai', (c) => c.json({ status: coach.status(aiId()), messages: coach.messages(), summary: summary(), role: ROLE, connectorUrl: `${publicOrigin}/mcp` }));
  app.all('/mcp', (c) => handleMcp(c.req.raw, { db, summary, today, tz: cfg.timeZone, source: () => source(undefined) }));
  app.post('/api/ai/ask', async (c) => {
    const q = await words(c);
    return q ? ai(() => coach.ask(q, summary(), aiId())) : c.json({ error: 'empty question' }, 400);
  });
  app.post('/api/ai/routine', async (c) => { const q = await words(c); return ai(async () => ({ routine: await coach.routine(q, summary(), aiId()) })); });
  app.delete('/api/ai/messages', (c) => { coach.clear(); return c.json({ cleared: true }); });

  // ---------------------------------------------------------------- runs
  app.get('/api/runs', (c) => c.json({ runs: listRuns(db, 100) }));
  app.get('/api/runs/:id', (c) => {
    const r = getRun(db, c.req.param('id'));
    return r ? c.json({ ...r, band: totals(db, r.startedAt, r.endedAt) }) : c.json({ error: 'not found' }, 404);
  });
  app.post('/api/runs', async (c) => {
    const input = parseRunInput(await c.req.json().catch(() => null));
    if (!input) return c.json({ error: 'invalid run' }, 400);
    return c.json(saveRun(db, input), 201);
  });
  app.delete('/api/runs/:id', (c) => (deleteRun(db, c.req.param('id')) ? c.json({ deleted: true }) : c.json({ error: 'not found' }, 404)));

  app.post('/api/live', async (c) => {
    const l = setLive(await c.req.json().catch(() => null));
    return l ? c.json({ ok: true }) : c.json({ error: 'invalid' }, 400);
  });
  app.get('/api/live', (c) => c.json({ live: getLive(), doing: nowDoing(db), sentence: liveSentence(getLive()) }));
  // Plain text for a Siri Shortcut: "Get contents of URL" → "Speak text".
  app.get('/api/say', (c) => c.text(liveSentence(getLive())));

  // ---------------------------------------------------------------- Google OAuth
  app.get('/oauth/start', (c) => {
    if (!googleConfigured(cfg)) return c.text('Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in the server .env first.', 503);
    return c.redirect(buildAuthUrl(cfg, db), 302);
  });

  app.get('/oauth/callback', async (c) => {
    const err = c.req.query('error');
    if (err) return c.redirect(`/data?oauth=${encodeURIComponent(err)}`, 302);
    const code = c.req.query('code');
    const state = c.req.query('state');
    if (!code || !state) return c.redirect('/data?oauth=missing_code', 302);
    try {
      await handleCallback(cfg, db, code, state);
    } catch (e) {
      console.error('oauth callback:', (e as Error).message);
      return c.redirect(`/data?oauth=${encodeURIComponent('exchange_failed')}`, 302);
    }
    void syncer?.sync('connect').catch((e: Error) => console.error('first sync failed:', e.message));
    return c.redirect('/data?oauth=connected', 302);
  });

  app.post('/oauth/disconnect', async (c) => {
    await disconnect(db);
    return c.json({ disconnected: true });
  });

  app.notFound((c) => (c.req.path.startsWith('/api/') ? c.json({ error: 'not found' }, 404) : c.html(index(), 404)));
  app.onError((e, c) => {
    console.error(e);
    return c.json({ error: 'server error' }, 500);
  });
  return app;
}
