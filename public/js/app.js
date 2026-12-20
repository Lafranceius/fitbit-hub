import { columnChart, lineChart, segmentedBar } from './charts.js';
import { formatDuration, formatPace } from './tracker.js';

// ------------------------------------------------------------------ helpers

export const $ = (sel, root = document) => root.querySelector(sel);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export async function api(path, opts = {}) {
  const res = await fetch(path, { credentials: 'same-origin', headers: { Accept: 'application/json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) }, ...opts });
  if (res.status === 403 && !path.startsWith('/api/live')) {
    // Cloudflare Access session expired: reload to go through the login again.
    location.reload();
    throw new Error('forbidden');
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error || `HTTP ${res.status}`), { status: res.status });
  return json;
}

const nf = new Intl.NumberFormat('en');
const n1 = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
export const fmt = {
  int: (v) => (v == null ? '–' : nf.format(Math.round(v))),
  one: (v) => (v == null ? '–' : n1.format(v)),
  km: (v) => (v == null ? '–' : `${v < 10 ? v.toFixed(2) : v.toFixed(1)} km`),
  hm: (min) => (min == null ? '–' : `${Math.floor(min / 60)}h ${String(Math.round(min % 60)).padStart(2, '0')}m`),
  time: (ts) => new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }),
  date: (d) => new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }),
  dateShort: (d) => new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }),
  dow: (d) => new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'narrow' }),
  dayTime: (ts) => new Date(ts).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }),
  ago: (ts) => {
    if (!ts) return 'never';
    const s = Math.round((Date.now() - ts) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return `${Math.round(s / 86400)} d ago`;
  },
};

const addDays = (d, n) => {
  const [y, m, day] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day + n)).toISOString().slice(0, 10);
};

let status = null;
export async function getStatus(force = false) {
  if (!status || force) status = await api('/api/status');
  return status;
}

function setTitle(t, nav = '') {
  $('#title').textContent = t;
  $('#datenav').innerHTML = nav;
  document.title = `${t} · Fitbit Hub`;
}

function banners(st) {
  const out = [];
  if (st.authError) out.push(`<div class="banner critical"><span class="dot"></span><div>${esc(st.authError)} <a href="/data">Open Data</a></div></div>`);
  if (st.demo) out.push('<div class="banner info"><span class="dot"></span><div><b>Demo data.</b> Connect your Google account on the <a href="/data">Data</a> page to see your real Fitbit data.</div></div>');
  else if (st.connected && !st.lastSync) out.push('<div class="banner info"><span class="dot"></span><div>Connected. The first sync is running; numbers fill in over the next minute.</div></div>');
  return out.join('');
}

const tile = (label, value, unit = '') =>
  `<div class="tile ${value === '–' ? 'empty' : ''}"><div class="label">${label}</div><div class="value num">${value}${value !== '–' && unit ? `<small>${unit}</small>` : ''}</div></div>`;

const ICON_PREV = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M15 18l-6-6 6-6"/></svg>';
const ICON_NEXT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M9 18l6-6-6-6"/></svg>';

// ------------------------------------------------------------------ Today

async function viewToday(main, params) {
  const st = await getStatus();
  const date = params.get('date') || st.today;
  const isToday = date === st.today;
  setTitle(isToday ? 'Today' : fmt.date(date),
    `<button class="iconbtn" id="prev" aria-label="Previous day">${ICON_PREV}</button><button class="iconbtn" id="next" aria-label="Next day" ${isToday ? 'disabled' : ''}>${ICON_NEXT}</button>`);
  $('#prev').onclick = () => navigate(`/?date=${addDays(date, -1)}`);
  $('#next').onclick = () => navigate(addDays(date, 1) >= st.today ? '/' : `/?date=${addDays(date, 1)}`);

  const d = await api(`/api/day?date=${date}`);
  const goal = 10000;
  const pct = d.steps ? Math.min(100, (d.steps / goal) * 100) : 0;
  const sleepMin = d.sleep?.minutesAsleep;
  main.innerHTML = `
    ${banners(st)}
    <section class="card hero">
      <div class="label">Steps</div>
      <div class="value">${fmt.int(d.steps)}</div>
      <div class="sub">${fmt.km(d.distanceKm)} · ${fmt.int(d.floors)} floors · goal ${nf.format(goal)}</div>
      <div class="meter" role="meter" aria-valuenow="${Math.round(pct)}" aria-valuemin="0" aria-valuemax="100" aria-label="Step goal progress"><i style="width:${pct}%"></i></div>
    </section>
    <section class="tiles">
      ${tile('Resting heart rate', fmt.int(d.restingHr), 'bpm')}
      ${tile('Sleep', sleepMin == null ? '–' : fmt.hm(sleepMin))}
      ${tile('HRV', fmt.one(d.hrv), 'ms')}
      ${tile('Active Zone Minutes', fmt.int(d.azm))}
      ${tile('Calories burned', fmt.int(d.calories), 'kcal')}
      ${tile('Active minutes', fmt.int(d.activeMinutes))}
      ${tile('SpO2', fmt.one(d.spo2), '%')}
      ${tile('Breathing rate', fmt.one(d.breathingRate), '/min')}
      ${tile('Skin temp vs. usual', d.skinTempDelta == null ? '–' : `${d.skinTempDelta > 0 ? '+' : ''}${fmt.one(d.skinTempDelta)}`, '°C')}
      ${tile('Cardio fitness', fmt.one(d.vo2max), 'VO2 max')}
      ${tile('Weight', fmt.one(d.weightKg), 'kg')}
      ${tile('Water', d.waterMl == null ? '–' : fmt.one(d.waterMl / 1000), 'L')}
    </section>
    <section class="card"><div class="card-head"><h2>Heart rate</h2><span class="muted small" id="hrsub"></span></div><div id="hr"></div></section>
    <section class="card"><div class="card-head"><h2>Steps by hour</h2></div><div id="steps"></div></section>
    <section class="card"><div class="card-head"><h2>Sleep</h2><a href="/sleep">All nights</a></div><div id="sleep"></div></section>
    <section class="card"><div class="card-head"><h2>Workouts</h2><a href="/activity">All</a></div><div id="ex"></div></section>
  `;

  // heart rate, whole day on the x axis
  const dayStart = new Date(`${date}T00:00:00`).getTime();
  const dayEnd = dayStart + 86400_000;
  if (d.hr.length) {
    const vals = d.hr.map((p) => p[1]);
    $('#hrsub').textContent = `${Math.min(...vals)}–${Math.max(...vals)} bpm`;
  }
  // break the line where minutes are missing (watch off the wrist)
  const hrPts = [];
  for (let i = 0; i < d.hr.length; i++) {
    if (i && d.hr[i][0] - d.hr[i - 1][0] > 10 * 60_000) hrPts.push([d.hr[i - 1][0] + 60_000, null]);
    hrPts.push(d.hr[i]);
  }
  lineChart($('#hr'), {
    points: hrPts, name: 'Heart rate (bpm)', format: (v) => `${Math.round(v)} bpm`, xFormat: fmt.time,
    xDomain: [dayStart, dayEnd], xTicks: [0, 6, 12, 18, 24].map((h) => dayStart + h * 3600_000),
    xTickFormat: (x) => String(new Date(x).getHours() || (x >= dayEnd ? 24 : 0)).padStart(2, '0'),
  });

  // steps per hour from 15-minute windows
  const hours = Array.from({ length: 24 }, (_, h) => ({ label: `${String(h).padStart(2, '0')}:00`, short: String(h).padStart(2, '0'), value: null }));
  for (const [ts, v] of d.stepsIntraday) {
    const h = new Date(ts).getHours();
    hours[h].value = (hours[h].value ?? 0) + v;
  }
  columnChart($('#steps'), { data: hours, name: 'Steps per hour', format: (v) => `${fmt.int(v)} steps`, height: 150 });

  renderSleep($('#sleep'), d.sleep);
  $('#ex').innerHTML = d.exercises.length ? `<ul class="list">${d.exercises.map(exerciseRow).join('')}</ul>` : '<p class="muted small">No workouts this day.</p>';
}

function renderSleep(box, s) {
  if (!s) { box.innerHTML = '<p class="muted small">No sleep recorded for this night.</p>'; return; }
  box.innerHTML = `<div class="muted small">${s.start ? fmt.time(s.start) : '?'} – ${s.end ? fmt.time(s.end) : '?'} · ${fmt.hm(s.minutesAsleep)} asleep${s.efficiency ? ` · ${s.efficiency}% efficiency` : ''}</div><div class="sb"></div>`;
  if (s.stages) {
    segmentedBar(box.querySelector('.sb'), [
      { name: 'Deep', value: s.stages.deep, color: 'var(--stage-deep)' },
      { name: 'Light', value: s.stages.light, color: 'var(--stage-light)' },
      { name: 'REM', value: s.stages.rem, color: 'var(--stage-rem)' },
      { name: 'Awake', value: s.stages.awake, color: 'var(--stage-awake)' },
    ], fmt.hm);
  }
}

function exerciseRow(e) {
  const bits = [
    e.activeSeconds ? formatDuration(e.activeSeconds) : null,
    e.distanceKm ? fmt.km(e.distanceKm) : null,
    e.paceSecPerKm && e.distanceKm ? `${formatPace(e.paceSecPerKm)} /km` : null,
    e.avgHr ? `${Math.round(e.avgHr)} bpm` : null,
    e.calories ? `${fmt.int(e.calories)} kcal` : null,
  ].filter(Boolean);
  return `<li><div class="grow"><div class="title">${esc(e.name)}</div><div class="meta num">${e.start ? fmt.dayTime(e.start) : ''}${bits.length ? ' · ' + bits.join(' · ') : ''}</div></div>${e.azm ? `<span class="badge">${fmt.int(e.azm)} AZM</span>` : ''}</li>`;
}

// ------------------------------------------------------------------ Trends

async function viewTrends(main, params) {
  const st = await getStatus();
  setTitle('Trends');
  const days = Number(params.get('days')) || 30;
  main.innerHTML = `
    ${banners(st)}
    <div class="filters"><div class="seg" role="group" aria-label="Range">
      ${[7, 30, 90, 365].map((n) => `<button data-days="${n}" aria-pressed="${n === days}">${n === 365 ? '1y' : `${n}d`}</button>`).join('')}
    </div></div>
    <div id="charts"><p class="skeleton">Loading…</p></div>`;
  main.querySelectorAll('[data-days]').forEach((b) => (b.onclick = () => navigate(`/trends?days=${b.dataset.days}`, true)));

  const t = await api(`/api/trends?days=${days}`);
  const avg = (arr) => {
    const v = arr.filter((x) => x != null);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };
  const charts = [
    { key: 'steps', title: 'Steps', kind: 'col', f: (v) => `${fmt.int(v)} steps`, avgF: fmt.int, ref: { value: 10000, label: 'Goal' } },
    { key: 'azm', title: 'Active Zone Minutes', kind: 'col', f: (v) => `${fmt.int(v)} min`, avgF: fmt.int, ref: { value: 22, label: 'Daily share of 150/wk' } },
    { key: 'sleepHours', title: 'Sleep', kind: 'col', f: (v) => fmt.hm(v * 60), avgF: (v) => fmt.hm(v * 60) },
    { key: 'restingHr', title: 'Resting heart rate', kind: 'line', f: (v) => `${Math.round(v)} bpm`, avgF: (v) => `${Math.round(v)} bpm` },
    { key: 'hrv', title: 'Heart rate variability', kind: 'line', f: (v) => `${fmt.one(v)} ms`, avgF: (v) => `${fmt.one(v)} ms` },
    { key: 'distanceKm', title: 'Distance', kind: 'col', f: fmt.km, avgF: fmt.km },
    { key: 'calories', title: 'Calories burned', kind: 'col', f: (v) => `${fmt.int(v)} kcal`, avgF: (v) => `${fmt.int(v)} kcal` },
    { key: 'deepMin', title: 'Deep sleep', kind: 'col', f: fmt.hm, avgF: fmt.hm },
    { key: 'remMin', title: 'REM sleep', kind: 'col', f: fmt.hm, avgF: fmt.hm },
    { key: 'spo2', title: 'SpO2', kind: 'line', f: (v) => `${fmt.one(v)} %`, avgF: (v) => `${fmt.one(v)} %` },
    { key: 'breathingRate', title: 'Breathing rate', kind: 'line', f: (v) => `${fmt.one(v)} /min`, avgF: (v) => `${fmt.one(v)} /min` },
    { key: 'weightKg', title: 'Weight', kind: 'line', f: (v) => `${fmt.one(v)} kg`, avgF: (v) => `${fmt.one(v)} kg` },
    { key: 'vo2max', title: 'Cardio fitness (VO2 max)', kind: 'line', f: (v) => fmt.one(v), avgF: fmt.one },
  ];
  const box = $('#charts');
  box.innerHTML = charts.map((c) => `<section class="card"><div class="card-head"><h2>${c.title}</h2><span class="muted small num" id="avg-${c.key}"></span></div><div id="c-${c.key}"></div></section>`).join('');
  for (const c of charts) {
    const series = t.series[c.key];
    const a = avg(series);
    $(`#avg-${c.key}`).textContent = a == null ? 'no data' : `avg ${c.avgF(a)}`;
    const target = $(`#c-${c.key}`);
    if (c.kind === 'col') {
      columnChart(target, {
        name: c.title, format: c.f, ref: a == null ? undefined : c.ref,
        data: t.dates.map((d, i) => ({ label: fmt.date(d), short: days <= 7 ? fmt.dow(d) : fmt.dateShort(d), value: series[i] })),
      });
    } else {
      const xs = t.dates.map((d) => new Date(`${d}T12:00:00`).getTime());
      lineChart(target, {
        name: c.title, format: c.f, xFormat: (x) => fmt.date(new Date(x).toISOString().slice(0, 10)),
        xTickFormat: (x) => fmt.dateShort(new Date(x).toISOString().slice(0, 10)),
        points: xs.map((x, i) => [x, series[i]]), xDomain: [xs[0], xs[xs.length - 1]],
      });
    }
  }
}

// ------------------------------------------------------------------ Activity

async function viewActivity(main) {
  const st = await getStatus();
  setTitle('Activity');
  const [runs, ex] = await Promise.all([api('/api/runs'), api('/api/exercises?limit=40')]);
  main.innerHTML = `
    ${banners(st)}
    <section class="card"><div class="card-head"><h2>Runs with the coach</h2><a href="/run">New run</a></div>
      ${runs.runs.length ? `<ul class="list">${runs.runs.map((r) => `<li><a class="row" href="/runs/${esc(r.id)}" data-link><div class="grow"><div class="title">${fmt.km(r.distanceM / 1000)} run</div><div class="meta num">${fmt.dayTime(r.startedAt)} · ${formatDuration(r.movingS)} · ${formatPace(r.avgPace)} /km</div></div>${r.targetPace ? `<span class="badge">target ${formatPace(r.targetPace)}</span>` : ''}</a></li>`).join('')}</ul>` : '<p class="muted small">No runs yet. Start one from the Run tab.</p>'}
    </section>
    <section class="card"><div class="card-head"><h2>Fitbit workouts</h2></div>
      ${ex.exercises.length ? `<ul class="list">${ex.exercises.map(exerciseRow).join('')}</ul>` : '<p class="muted small">No workouts synced yet.</p>'}
    </section>`;
}

async function viewRunDetail(main, id) {
  setTitle('Run');
  const r = await api(`/api/runs/${encodeURIComponent(id)}`);
  main.innerHTML = `
    <section class="card hero">
      <div class="label">${fmt.dayTime(r.startedAt)}</div>
      <div class="value">${fmt.km(r.distanceM / 1000)}</div>
      <div class="sub num">${formatDuration(r.movingS)} · ${formatPace(r.avgPace)} /km average${r.targetPace ? ` · target ${formatPace(r.targetPace)}` : ''}</div>
    </section>
    ${r.track.length > 1 ? '<section class="card route"><div class="card-head"><h2>Route</h2></div><div id="route"></div></section>' : ''}
    <section class="card"><div class="card-head"><h2>Splits</h2><span class="muted small">pace per km</span></div><div id="splits"></div></section>
    <section class="card"><div class="card-head"><h2>From your Fitbit</h2></div><div id="fitbit"></div><div id="runhr"></div></section>
    <button class="btn danger block" id="del">Delete this run</button>`;

  if (r.track.length > 1) drawRoute($('#route'), r.track);
  if (r.splits.length) {
    columnChart($('#splits'), {
      name: 'Split pace', format: (v) => `${formatPace(v)} /km`, height: 150,
      ref: r.targetPace ? { value: r.targetPace, label: 'Target' } : undefined,
      data: r.splits.map((s) => ({ label: `Km ${s.km}`, short: String(s.km), value: s.seconds })),
    });
  } else $('#splits').innerHTML = '<p class="muted small">Shorter than 1 km.</p>';

  const f = r.fitbit;
  $('#fitbit').innerHTML = f
    ? `<div class="tiles">${tile('Avg heart rate', fmt.int(f.avgHr), 'bpm')}${tile('Calories', fmt.int(f.calories), 'kcal')}${tile('Active Zone Minutes', fmt.int(f.azm))}${tile('Steps', fmt.int(f.steps))}</div>`
    : '<p class="muted small">No matching Fitbit workout yet. Heart rate and calories show up here after your tracker syncs.</p>';
  if (r.hr.length) {
    lineChart($('#runhr'), { name: 'Heart rate during the run', points: r.hr, format: (v) => `${Math.round(v)} bpm`, xFormat: fmt.time });
  }
  $('#del').onclick = async () => {
    const b = $('#del');
    if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Tap again to delete'; return; }
    await api(`/api/runs/${encodeURIComponent(id)}`, { method: 'DELETE' });
    navigate('/activity');
  };
}

export function drawRoute(box, track) {
  const lat0 = track[0][0] * (Math.PI / 180);
  const pts = track.map(([la, lo]) => [lo * Math.cos(lat0), -la]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const W = 600;
  const span = Math.max(maxX - minX, maxY - minY) || 1e-5;
  const H = Math.max(200, Math.min(600, ((maxY - minY) / span) * W + 40));
  const pad = 20;
  const s = (W - 2 * pad) / span;
  const X = (x) => pad + (x - minX) * s + ((W - 2 * pad) - (maxX - minX) * s) / 2;
  const Y = (y) => pad + (y - minY) * s + ((H - 2 * pad) - (maxY - minY) * s) / 2;
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join('');
  const a = pts[0];
  const b = pts[pts.length - 1];
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Route"><path class="path" d="${d}"/><circle class="start" cx="${X(a[0])}" cy="${Y(a[1])}" r="6"/><circle class="finish" cx="${X(b[0])}" cy="${Y(b[1])}" r="6"/></svg><div class="legend" style="margin-top:.4rem"><span><i style="background:var(--good);border-radius:50%"></i>Start</span><span><i style="background:var(--critical);border-radius:50%"></i>Finish</span></div>`;
}

// ------------------------------------------------------------------ Sleep

async function viewSleep(main) {
  const st = await getStatus();
  setTitle('Sleep');
  const { sleeps } = await api('/api/sleeps?days=14');
  main.innerHTML = `${banners(st)}<section class="card"><div class="card-head"><h2>Last 14 nights</h2></div><div id="nights"></div></section>`;
  const box = $('#nights');
  if (!sleeps.length) { box.innerHTML = '<p class="muted small">No sleep synced yet.</p>'; return; }
  for (const s of sleeps) {
    const item = document.createElement('div');
    item.style.marginBottom = '1rem';
    item.innerHTML = `<h3>${s.date ? fmt.date(s.date) : 'Night'}</h3><div></div>`;
    box.appendChild(item);
    renderSleep(item.lastElementChild, s);
  }
}

// ------------------------------------------------------------------ Data / setup

async function viewData(main, params) {
  const st = await getStatus(true);
  setTitle('Data');
  const oauth = params.get('oauth');
  const types = await api('/api/types');
  const groups = [...new Set(types.types.map((t) => t.group))];
  const badge = (m) => {
    if (!m.state) return `<span class="badge off">${m.mode}: not synced</span>`;
    if (m.state.last_error && !m.state.last_ok) return `<span class="badge err" title="${esc(m.state.last_error)}">${m.mode}: error</span>`;
    return `<span class="badge ok" title="${esc(m.state.last_error ?? '')}">${fmt.int(m.rows)} ${m.mode}</span>`;
  };
  main.innerHTML = `
    ${oauth === 'connected' ? '<div class="banner info"><span class="dot"></span><div>Connected to Google. The first sync is running.</div></div>' : ''}
    ${oauth && oauth !== 'connected' ? `<div class="banner critical"><span class="dot"></span><div>Google sign-in did not complete (${esc(oauth)}).</div></div>` : ''}
    ${banners({ ...st, demo: false })}
    <section class="card">
      <div class="card-head"><h2>Google Health connection</h2><span class="badge ${st.connected ? 'ok' : 'off'}">${st.connected ? 'connected' : 'not connected'}</span></div>
      ${!st.googleConfigured ? '<p class="small">The server has no Google OAuth client yet. Add <code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code> to its <code>.env</code> (see the README), then reload.</p>' : ''}
      <p class="small muted">Redirect URI to register in Google Cloud: <code>${esc(st.redirectUri)}</code></p>
      <p class="small muted num">Last sync: ${st.lastSync ? `${fmt.ago(st.lastSync.at)} · ${st.lastSync.ok} ok, ${st.lastSync.failed} failed, ${st.lastSync.skipped} skipped · ${fmt.int(st.lastSync.rows)} rows` : 'never'}${st.syncing && st.progress ? ` · syncing ${esc(st.progress.type)} (${st.progress.done}/${st.progress.total})` : ''}. Syncs every ${st.syncIntervalMin} min.</p>
      <div class="row-btns">
        ${st.googleConfigured ? `<a class="btn primary" href="/oauth/start">${st.connected ? 'Reconnect' : 'Connect Google account'}</a>` : ''}
        ${st.connected ? '<button class="btn" id="sync">Sync now</button><button class="btn danger" id="disc">Disconnect</button>' : ''}
      </div>
    </section>
    ${st.devices.length ? `<section class="card"><div class="card-head"><h2>Devices</h2></div><ul class="list">${st.devices.map((dv) => `<li><div class="grow"><div class="title">${esc(dv.deviceVersion ?? dv.deviceType ?? 'Device')}</div><div class="meta">Last sync ${dv.lastSyncTime ? fmt.ago(Date.parse(dv.lastSyncTime)) : 'unknown'}</div></div>${dv.batteryLevel != null ? `<span class="badge">${esc(dv.batteryLevel)}% battery</span>` : ''}</li>`).join('')}</ul></section>` : ''}
    <section class="card">
      <div class="card-head"><h2>Everything the API offers</h2><span class="muted small">${types.types.length} data types</span></div>
      ${groups.map((g) => `<h3 style="margin-top:.8rem">${g}</h3><ul class="list">${types.types.filter((t) => t.group === g).map((t) => `
        <li><div class="grow"><div class="title">${esc(t.label)}</div><div class="meta"><code>${esc(t.id)}</code>${t.beta ? ' · beta' : ''}${t.note ? ` · ${esc(t.note)}` : ''}${t.granted === false ? ' · permission not granted' : ''}</div></div>
        <div class="row-btns" style="justify-content:flex-end">${t.modes.map(badge).join('')}</div></li>`).join('')}</ul>`).join('')}
    </section>
    <section class="card">
      <div class="card-head"><h2>Raw data explorer</h2></div>
      <div class="row-btns" style="flex-wrap:nowrap">
        <select id="rawtype" aria-label="Data type"><option value="profile">Profile, settings, devices</option>${types.types.flatMap((t) => t.modes.map((m) => `<option value="${esc(t.id)}|${m.mode}">${esc(t.label)} · ${m.mode}</option>`)).join('')}</select>
        <button class="btn" id="rawgo">Show</button>
      </div>
      <pre class="json hidden" id="raw"></pre>
    </section>
    <section class="card help">
      <div class="card-head"><h2>Siri and AirPods</h2></div>
      <p class="small">Make these in the Shortcuts app:</p>
      <ul class="small">
        <li><b>"I will run"</b>: <i>Open URLs</i> → <code>${esc(location.origin)}/run?start=1</code></li>
        <li><b>"What's my pace"</b>: <i>Get contents of</i> <code>${esc(location.origin)}/api/say</code> (with your Access service-token headers) → <i>Speak text</i></li>
      </ul>
      <p class="small muted">Signed in as ${esc(st.identity ?? 'unknown')} · times in ${esc(st.timeZone)}</p>
    </section>`;

  $('#sync')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    e.target.textContent = 'Syncing…';
    await api('/api/sync', { method: 'POST' }).catch(() => {});
    setTimeout(() => route(), 4000);
  });
  $('#disc')?.addEventListener('click', async (e) => {
    if (e.target.dataset.armed !== '1') { e.target.dataset.armed = '1'; e.target.textContent = 'Tap again to disconnect'; return; }
    await api('/oauth/disconnect', { method: 'POST' });
    route();
  });
  $('#rawgo').onclick = async () => {
    const [type, mode] = $('#rawtype').value.split('|');
    const res = await api(`/api/raw/${encodeURIComponent(type)}?mode=${mode ?? 'list'}&limit=20`);
    const pre = $('#raw');
    pre.textContent = res.items.length ? JSON.stringify(res.items, null, 2) : 'Nothing stored for this yet.';
    pre.classList.remove('hidden');
  };
  if (st.syncing) setTimeout(() => location.pathname === '/data' && route(), 5000);
}

// ------------------------------------------------------------------ router

const routes = [
  [/^\/$/, viewToday, 'Today'],
  [/^\/trends$/, viewTrends],
  [/^\/activity$/, viewActivity],
  [/^\/sleep$/, viewSleep],
  [/^\/data$/, viewData],
  [/^\/run$/, async (main, params) => (await import('./run.js')).viewRun(main, params)],
  [/^\/runs\/([\w-]+)$/, (main, _p, m) => viewRunDetail(main, m[1])],
];

let leaving = null;
export function onLeave(fn) { leaving = fn; }

export async function route() {
  const main = $('#main');
  if (leaving) { const fn = leaving; leaving = null; fn(); }
  document.body.classList.remove('running');
  const path = location.pathname;
  const params = new URLSearchParams(location.search);
  for (const a of document.querySelectorAll('[data-nav]')) {
    const href = a.getAttribute('href');
    a.toggleAttribute('aria-current', false);
    if (href === path || (href === '/activity' && path.startsWith('/runs/')) || (href === '/' && path === '/sleep')) a.setAttribute('aria-current', 'page');
  }
  for (const [re, fn] of routes) {
    const m = re.exec(path);
    if (!m) continue;
    try {
      await fn(main, params, m);
    } catch (e) {
      if (e.message !== 'forbidden') main.innerHTML = `<div class="banner critical"><span class="dot"></span><div>Could not load this page: ${esc(e.message)}</div></div>`;
    }
    return;
  }
  setTitle('Not found');
  main.innerHTML = '<p class="muted">Nothing here. <a href="/">Go to Today</a></p>';
}

export function navigate(url, replace = false) {
  history[replace ? 'replaceState' : 'pushState'](null, '', url);
  window.scrollTo(0, 0);
  route();
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('a');
  if (!a || a.target || e.metaKey || e.ctrlKey || e.shiftKey) return;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin || url.pathname.startsWith('/oauth/') || url.pathname.startsWith('/api/')) return;
  e.preventDefault();
  navigate(url.pathname + url.search);
});
window.addEventListener('popstate', route);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
route();
