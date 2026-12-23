import { columnChart, lineChart, segmentedBar } from './charts.js';
import { icon } from './icons.js';
import { isNative, native, onNative } from './native.js';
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

/** A coloured pill: icon, label, value, and a fill that shows progress when there is a goal. */
function pill({ ic, tone, label, value, unit = '', fill = null, to, id = '' }) {
  const none = value == null || value === '–';
  const inner = `<i class="fill" style="width:${none || fill == null ? 0 : Math.min(100, Math.max(0, fill * 100))}%"></i><span class="pic">${icon(ic)}</span><span class="ptx"><span class="plabel">${label}</span><b class="num" ${id ? `id="${id}"` : ''}>${none ? '<em>No data yet</em>' : `${value}${unit ? `<small>${unit}</small>` : ''}`}</b></span>`;
  return to.startsWith('#') ? `<button class="pill t-${tone} ${none ? 'none' : ''}" data-jump="${to}">${inner}</button>` : `<a class="pill t-${tone} ${none ? 'none' : ''}" href="${to}">${inner}</a>`;
}

/** Only shown when there is something to show: not every band measures everything. */
const known = (p) => (p.value == null || p.value === '–' ? '' : pill(p));

const tile = (label, value, unit = '') => value === '–' ? '' :
  `<div class="tile"><div class="label">${label}</div><div class="value num">${value}${unit ? `<small>${unit}</small>` : ''}</div></div>`;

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

  const [d, ins, tr, band, day] = await Promise.all([api(`/api/day?date=${date}`), api(`/api/insights?date=${date}`), isToday ? api('/api/train') : null, isToday ? api('/api/band') : null, api(`/api/day/parts?date=${date}`)]);
  shownDay = isToday ? JSON.stringify(d) : null;
  const tracker = st.devices.map((x) => Date.parse(x.lastSyncTime)).filter(Number.isFinite).sort((a, b) => b - a)[0];
  const battery = isToday ? st.devices.map((x) => x.batteryLevel).find(Number.isFinite) : null;
  const goal = 10000;
  const sleepMin = d.sleep?.minutesAsleep;
  const lastHr = d.hr.at(-1);
  const load = ins.load;
  const done = tr?.week.reduce((a, w) => a + Math.min(w.done, w.goal), 0);
  const want = tr?.week.reduce((a, w) => a + w.goal, 0);
  const odd = ins.vitals.filter((v) => v.state === 'above' || v.state === 'below').length;
  const learned = ins.vitals.some((v) => v.state !== 'learning');
  const trend = (m) => `/trends?days=30&m=${m}`;
  main.innerHTML = `
    ${banners(st)}
    ${isToday && (isNative || (st.connected && !st.demo)) ? `<div class="topline">${isNative ? `<a class="chip" id="wake" href="/alarms">${icon('alarm')}<span>Alarm</span></a>` : ''}${battery == null ? '' : `<span class="chip ${battery <= 20 ? 'low' : ''}" title="Band battery">${icon('battery')}${battery}%</span>`}<span class="muted small" id="fresh">${freshText(st, tracker)}</span></div>` : ''}
    ${ins.warning ? `<div class="banner critical"><span class="dot"></span><div>${esc(ins.warning)}</div></div>` : ''}
    <div class="pages" id="pages">
      <section class="page dash" aria-label="Today at a glance">
        ${ring(ins.readiness)}
        ${pill({ ic: 'steps', tone: 'move', label: 'Steps', value: fmt.int(d.steps), fill: (d.steps ?? 0) / goal, to: '#c-stepsday' })}
        ${pill({ ic: 'sleep', tone: 'rest', label: d.nightOf === date ? 'Sleep' : 'Last sleep', value: sleepMin == null ? null : fmt.hm(sleepMin), fill: (sleepMin ?? 0) / 60 / ins.sleep.needH, to: '/sleep' })}
        ${tr ? pill({ ic: 'dumbbell', tone: 'train', label: 'Training, 7 days', value: `${done} of ${want}`, fill: want ? done / want : 0, to: '/progress' })
    : pill({ ic: 'dumbbell', tone: 'train', label: 'Workouts', value: String(d.exercises.length), to: '/activity' })}
        ${pill({ ic: 'pin', tone: 'move', label: 'Distance', value: d.distanceKm == null ? null : fmt.km(d.distanceKm), to: trend('distanceKm') })}
        ${pill({ ic: 'heart', tone: 'body', label: lastHr ? `Heart rate, ${fmt.time(lastHr[0])}` : 'Heart rate', value: lastHr ? String(Math.round(lastHr[1])) : null, unit: 'bpm', to: '#c-hr' })}
        ${pill({ ic: 'flame', tone: 'move', label: 'Calories', value: fmt.int(d.calories), unit: 'kcal', to: trend('calories') })}
        ${pill({ ic: 'bolt', tone: 'move', label: 'Zone minutes', value: fmt.int(d.azm), fill: (d.azm ?? 0) / 22, to: trend('azm') })}
        ${pill({ ic: 'trend', tone: 'train', label: 'Weekly cardio', value: load.week == null ? null : String(load.week), fill: load.target ? load.week / load.target[1] : null, to: '#c-load' })}
        ${pill({ ic: 'pulse', tone: 'body', label: 'Vitals', value: !ins.vitals.length ? null : !learned ? `${ins.vitals.length} measured` : odd ? `${odd} unusual` : 'All usual', to: '#c-vitals' })}
      </section>
      <section class="page dash" aria-label="Body and recovery">
        ${known({ ic: 'spark', tone: 'rest', label: 'Sleep score', value: ins.sleep.score ? String(ins.sleep.score.score) : null, unit: 'of 100', fill: (ins.sleep.score?.score ?? 0) / 100, to: '/sleep' })}
        ${known({ ic: 'bed', tone: 'rest', label: 'Sleep debt', value: ins.sleep.debtH == null ? null : fmt.one(ins.sleep.debtH), unit: 'h', to: '/sleep' })}
        ${known({ ic: 'pulse', tone: 'body', label: 'HRV', value: fmt.one(d.hrv), unit: 'ms', to: trend('hrv') })}
        ${known({ ic: 'heart', tone: 'body', label: 'Resting heart rate', value: fmt.int(d.restingHr), unit: 'bpm', to: trend('restingHr') })}
        ${known({ ic: 'drop', tone: 'body', label: 'SpO2', value: fmt.one(d.spo2), unit: '%', to: trend('spo2') })}
        ${known({ ic: 'wind', tone: 'body', label: 'Breathing rate', value: fmt.one(d.breathingRate), unit: '/min', to: trend('breathingRate') })}
        ${known({ ic: 'temp', tone: 'body', label: d.skinTempDelta == null ? 'Skin temp, night' : 'Skin temp, change', value: d.skinTempDelta == null ? fmt.one(d.skinTempC) : `${d.skinTempDelta > 0 ? '+' : ''}${fmt.one(d.skinTempDelta)}`, unit: '°C', to: '#c-vitals' })}
        ${known({ ic: 'medal', tone: 'train', label: 'Cardio fitness', value: fmt.one(d.vo2max), unit: 'VO2 max', to: trend('vo2max') })}
        ${known({ ic: 'timer', tone: 'move', label: 'Active minutes', value: fmt.int(d.activeMinutes), to: '#c-stepsday' })}
        ${known({ ic: 'climb', tone: 'move', label: 'Floors', value: fmt.int(d.floors), to: '#c-stepsday' })}
        ${known({ ic: 'weight', tone: 'train', label: 'Weight', value: fmt.one(d.weightKg), unit: 'kg', to: trend('weightKg') })}
        ${known({ ic: 'drop', tone: 'move', label: 'Water', value: d.waterMl == null ? null : fmt.one(d.waterMl / 1000), unit: 'L', to: '/data' })}
      </section>
    </div>
    <div class="dots" id="dots"><button aria-label="Today at a glance" aria-current="true"></button><button aria-label="Body and recovery"></button></div>
    ${isToday ? `<div class="actions"><a class="btn act" href="/live?log=1">${icon('plus')}Log</a><a class="btn act" href="/live">${icon('play')}Start</a><a class="btn act" href="/progress">${icon('trend')}Progress</a></div>` : ''}
    <div id="noticed"></div>
    ${tr ? planCard(tr) : ''}
    ${partsCard(day, date, isToday)}
    ${whyCard(ins.readiness)}
    <div id="journal"></div>
    ${isToday && ins.sleep.tonight ? `<section class="card tone-rest"><div class="card-head"><h2>${icon('bed')}In bed by ${ins.sleep.tonight.bed}</h2></div><p class="small muted">${fmt.one(ins.sleep.tonight.hours)} h of sleep before your usual ${ins.sleep.tonight.wake}.</p></section>` : ''}
    <section class="card tone-body" id="c-hr"><div class="card-head"><h2>${icon('heart')}Heart rate</h2><span class="muted small num" id="hrsub"></span></div><div id="hr"></div><div id="zones"></div></section>
    <section class="card tone-move" id="c-stepsday"><div class="card-head"><h2>${icon('steps')}Steps by hour</h2><span class="muted small num">goal ${nf.format(goal)}</span></div><div id="steps"></div></section>
    <section class="card tone-rest"><div class="card-head"><h2>${icon('sleep')}Sleep${d.nightOf === date ? '' : `, ${fmt.date(d.nightOf)}`}</h2><a href="/sleep">All nights</a></div><div id="sleep"></div></section>
    ${loadCard(ins)}
    ${vitalsCard(ins, d)}
    ${raceCard(ins)}
    <section class="card tone-train"><div class="card-head"><h2>${icon('dumbbell')}Workouts</h2><a href="/activity">All</a></div><div id="ex"></div></section>
  `;
  main.querySelectorAll('[data-jump]').forEach((b) => (b.onclick = () => {
    const el = $(b.dataset.jump);
    // A card without data is not drawn. The tap must still lead somewhere.
    if (!el) return navigate({ '#c-hr': '/trends?days=30&m=restingHr', '#c-stepsday': '/trends?days=30&m=steps', '#c-load': '/progress', '#c-vitals': '/sleep' }[b.dataset.jump] ?? '/trends');
    if (el?.tagName === 'DETAILS') el.open = true;
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }));
  if (isNative) import('./alarms.js').then((m) => m.wakeChip($('#wake span')));
  const pages = $('#pages');
  const dots = [...$('#dots').children];
  dots.forEach((b, i) => (b.onclick = () => pages.scrollTo({ left: i * pages.clientWidth, behavior: 'smooth' })));
  pages.onscroll = () => { const at = Math.round(pages.scrollLeft / pages.clientWidth); dots.forEach((b, i) => b.setAttribute('aria-current', String(i === at))); };

  if (band) import('./band.js').then((m) => {
    if (!$('#journal')) return;
    m.drawJournal($('#journal'), band);
    m.drawNoticed($('#noticed'), band.noticed, () => route());
  });

  // heart rate, whole day on the x axis
  const dayStart = new Date(`${date}T00:00:00`).getTime();
  const dayEnd = dayStart + 86400_000;
  if (d.hr.length) {
    const vals = d.hr.map((p) => p[1]);
    $('#hrsub').textContent = `${Math.min(...vals)}–${Math.max(...vals)} bpm`;
  }
  // break the line where minutes are missing (band off the wrist)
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

  zoneRows($('#zones'), ins.zones);
  if (ins.load.days.some((x) => x.load)) {
    columnChart($('#load'), { name: 'Cardio load', height: 130, format: (v) => String(Math.round(v)), data: ins.load.days.slice(-14).map((x) => ({ label: fmt.date(x.date), short: fmt.dow(x.date), value: x.load })) });
  }

  // steps per hour from 15-minute windows
  const hours = Array.from({ length: 24 }, (_, h) => ({ label: `${String(h).padStart(2, '0')}:00`, short: String(h).padStart(2, '0'), value: null }));
  for (const [ts, v] of d.stepsIntraday) {
    const h = new Date(ts).getHours();
    hours[h].value = (hours[h].value ?? 0) + v;
  }
  columnChart($('#steps'), { data: hours, name: 'Steps per hour', format: (v) => `${fmt.int(v)} steps`, height: 150 });

  // An empty chart says nothing. The pill at the top already shows there is no data.
  if (!d.hr.length) $('#c-hr').remove();
  if (!d.stepsIntraday.length) $('#c-stepsday').remove();

  renderSleep($('#sleep'), d.sleep);
  $('#ex').innerHTML = d.exercises.length ? `<ul class="list">${d.exercises.map(exerciseRow).join('')}</ul>` : '<p class="muted small">No workouts this day.</p>';
}

const LEVEL = { ready: ['good', 'Ready for a hard session'], steady: ['warning', 'Normal training is fine'], recover: ['critical', 'Go easy today'] };
const NIGHTS = 5; // same as BASELINE_NIGHTS on the server
/** The big ring: readiness, or how far the app is in learning what is normal. */
function ring(r) {
  const R = 66;
  const C = 2 * Math.PI * R;
  const arc = (from, len, cls) => `<circle class="${cls}" cx="80" cy="80" r="${R}" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-from}" transform="rotate(-90 80 80)"/>`;
  const gap = 20;
  const seg = C / NIGHTS;
  const nights = Math.min(NIGHTS, r.nights);
  const body = r.score == null
    ? Array.from({ length: NIGHTS }, (_, i) => arc(i * seg + gap / 2, seg - gap, i < nights ? 'on learn' : 'off')).join('')
    : `<circle class="off" cx="80" cy="80" r="${R}"/>${arc(0, Math.max(1, (C * r.score) / 100), `on ${r.level}`)}`;
  const text = r.score == null
    ? nights < NIGHTS ? `<span>Readiness</span><b class="num">${nights}/${NIGHTS}</b><span>nights learned</span>` : '<span>Readiness</span><b>–</b><span>no sleep yet</span>'
    : `<span>Readiness</span><b class="num">${r.score}</b><span>${{ ready: 'Go hard', steady: 'Normal day', recover: 'Go easy' }[r.level]}</span>`;
  return `<button class="ring" data-jump="#why"><svg viewBox="0 0 160 160" aria-hidden="true">${body}</svg><span class="rtx">${text}</span></button>`;
}
function whyCard(r) {
  const parts = r.parts.map((p) => `<div class="part"><span>${esc(p.label)}</span><span class="muted small num">${esc(p.text)}</span><div class="meter"><i style="width:${p.score}%"></i></div></div>`).join('');
  return `<details class="card fold" id="why"><summary><span class="grow"><b>Readiness</b><span class="meta">${r.score == null ? esc(r.missing) : `<i class="lv" style="background:var(--${LEVEL[r.level][0]})"></i>${LEVEL[r.level][1]}`}</span></span></summary>${parts}<p class="small muted">Built from HRV, resting heart rate, sleep and recent load, compared with your last 30 days. This app's own formula, not a Google score.</p></details>`;
}
const KIND = { run: 'Runs', gym: 'Strength', plyo: 'Jumps', sport: 'Sport' };
function planCard(t) {
  return `<section class="card plancard"><div class="label muted small">Today's session</div><h2 class="plan">${esc(t.plan.title)}</h2><p>${esc(t.plan.detail)}</p><p class="small muted">${t.plan.why.map(esc).join(' · ')}</p>
    <a class="btn primary block" href="${esc(t.plan.link)}">${t.plan.kind === 'rest' || t.plan.kind === 'easy' ? 'Track a walk' : 'Start'}</a>
    <div class="week">${t.week.map((w) => `<div><b class="num">${w.done}/${w.goal}</b><span>${KIND[w.kind]}</span></div>`).join('')}</div><p class="small muted">Last 7 days. <a href="/progress">Progress</a> · <a href="/more">Change goals</a></p></section>`;
}
function loadCard(ins) {
  const l = ins.load;
  if (l.week == null) return '';
  const text = l.ratio == null ? esc(l.missing) : l.week < l.target[0] ? `Below your range of ${l.target[0]}–${l.target[1]}. Room for more.` : l.week > l.target[1] ? `Above your range of ${l.target[0]}–${l.target[1]}. Take an easier day.` : `Inside your range of ${l.target[0]}–${l.target[1]}.`;
  return `<section class="card tone-train" id="c-load"><div class="card-head"><h2>${icon('trend')}Cardio load, 7 days</h2><b class="num">${l.week}</b></div><p class="small muted">${text}</p><div id="load"></div></section>`;
}
const TONE = { run: 'train', cycling: 'train', walk: 'move', 'beach-volleyball': 'sun', plyometrics: 'sun', 'jump-rope': 'sun', morning: 'move' };
/** What each part of the day added. The bar is its share of the day's steps. */
function partsCard(day, date, isToday) {
  if (!day.parts.length) return '';
  const total = day.parts.reduce((a, p) => a + (p.steps ?? 0), 0);
  const row = (p) => {
    const s = p.kind === 'session';
    const ic = p.kind === 'sleep' ? 'sleep' : s ? MODE_ICON[p.mode] ?? 'timer' : { Night: 'sleep', Morning: 'sun', Afternoon: 'steps', Evening: 'bed' }[p.name];
    const facts = [p.kind !== 'sleep' && p.steps != null && `<b>${fmt.int(p.steps)}</b> steps`, p.kind !== 'sleep' && p.km ? `<b>${fmt.km(p.km)}</b>` : '', p.kcal != null && `<b>${fmt.int(p.kcal)}</b> kcal`, p.avgHr && `<b>${p.avgHr}</b> bpm${s && p.maxHr ? `, max ${p.maxHr}` : ''}`].filter(Boolean);
    const inner = `<span class="pic">${icon(ic)}</span><span class="grow"><span class="ptop"><b>${esc(p.name)}</b><span class="muted small num">${fmt.time(p.start)}–${p.open ? 'now' : fmt.time(p.end)}</span></span><span class="facts num">${facts.map((f) => `<span>${f}</span>`).join('') || '<span>Waiting for the band to sync</span>'}</span>${p.kind !== 'sleep' && total ? `<i class="share"><i style="width:${Math.round(((p.steps ?? 0) / total) * 100)}%"></i></i>` : ''}</span>`;
    const cls = `dpart k-${p.kind} t-${p.kind === 'sleep' ? 'rest' : s ? TONE[p.mode] ?? 'body' : 'day'}`;
    return `<li>${p.href ? `<a class="${cls}" href="${esc(p.href)}">${inner}</a>` : `<div class="${cls}">${inner}</div>`}</li>`;
  };
  return `<section class="card" id="c-parts"><div class="card-head"><h2>Your day, part by part</h2><a href="/?date=${addDays(date, -1)}">Day before</a></div><ul class="dparts">${day.parts.map(row).join('')}</ul>${day.syncedTo && isToday ? `<p class="small muted">Steps from the band up to ${fmt.time(day.syncedTo)}.</p>` : ''}</section>`;
}
const MODE_ICON = { 'jump-rope': 'rope', morning: 'sun', gym: 'dumbbell', calisthenics: 'flex', gymnastics: 'handstand', 'beach-volleyball': 'ball', run: 'run', plyometrics: 'jump', cycling: 'bike', walk: 'hike', swimming: 'swim', climbing: 'climb', yoga: 'yoga' };
/** The band's numbers for one session. */
const bandTiles = (b) => b.steps == null && b.kcal == null ? '<p class="muted small">Steps and calories show up here after the band has synced.</p>' : `<div class="tiles">${tile('Steps', fmt.int(b.steps))}${tile('Distance', b.km ? fmt.km(b.km) : '–')}${tile('Calories', fmt.int(b.kcal), 'kcal')}${tile('Avg heart rate', fmt.int(b.avgHr), 'bpm')}</div>`;

function vitalsCard(ins, d) {
  if (!ins.vitals.length) return '';
  const word = { usual: ['ok', 'usual'], above: ['err', 'above usual'], below: ['err', 'below usual'], learning: ['off', 'learning'] };
  return `<section class="card tone-body" id="c-vitals"><div class="card-head"><h2>${icon('pulse')}Vitals${d.nightOf === d.date ? '' : `, ${fmt.date(d.nightOf)}`}</h2></div><ul class="list">${d.skinTempC == null ? '' : `<li><div class="grow"><div class="title">Skin temperature</div><div class="meta num">${fmt.one(d.skinTempC)} °C${d.skinTempDelta == null ? '' : ` · ${d.skinTempDelta > 0 ? '+' : ''}${fmt.one(d.skinTempDelta)} from usual`}</div></div></li>`}${ins.vitals.map((v) => `<li><div class="grow"><div class="title">${esc(v.label)}</div><div class="meta num">${fmt.one(v.value)} ${esc(v.unit)}${v.low != null ? ` · usual ${fmt.one(v.low)}–${fmt.one(v.high)}` : ''}</div></div><span class="badge ${word[v.state][0]}">${word[v.state][1]}</span></li>`).join('')}</ul></section>`;
}
function raceCard(ins) {
  const r = ins.running;
  if (!r) return '';
  const p = ([a, b]) => `${formatPace(a)}–${formatPace(b)} /km`;
  return `<section class="card tone-train"><div class="card-head"><h2>${icon('run')}What you could run now</h2></div><ul class="list">${r.races.map((x) => `<li><div class="grow title">${esc(x.name)}</div><b class="num">${formatDuration(x.seconds)}</b></li>`).join('')}</ul><p class="small muted">Easy ${p(r.paces.easy)} · tempo ${p(r.paces.tempo)} · intervals ${p(r.paces.intervals)}. Estimated from ${fmt.km(r.from.km)} on ${fmt.dayTime(r.from.at)}.</p></section>`;
}
export function zoneRows(box, zones) {
  const total = zones.reduce((a, z) => a + z.minutes, 0);
  if (!box || !total) return;
  box.innerHTML = `<div class="zones">${zones.map((z) => `<div><span>${esc(z.name)} <span class="muted small num">${z.min}–${z.max >= 220 ? '' : z.max}</span></span><div class="meter"><i style="width:${(z.minutes / total) * 100}%"></i></div><b class="num small">${Math.round(z.minutes)} min</b></div>`).join('')}</div>`;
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
  const tone = (k) => (/sleep|deep|rem/.test(k) ? 'rest' : /Hr|hrv|spo2|breath/.test(k) ? 'body' : /weight|vo2/.test(k) ? 'train' : 'move');
  box.innerHTML = charts.map((c) => `<section class="card tone-${tone(c.key)}"><div class="card-head"><h2>${c.title}</h2><span class="muted small num" id="avg-${c.key}"></span></div><div id="c-${c.key}"></div></section>`).join('');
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
  if (charts.some((c) => c.key === params.get('m'))) $(`#c-${params.get('m')}`).closest('.card').scrollIntoView({ block: 'center' });
}

// ------------------------------------------------------------------ Activity

async function viewActivity(main) {
  const st = await getStatus();
  setTitle('Activity');
  const { sportOf, flushActivities } = await import('./live.js');
  await flushActivities();
  const [runs, ex, live] = await Promise.all([api('/api/runs'), api('/api/exercises?limit=40'), api('/api/activities')]);
  main.innerHTML = `
    ${banners(st)}
    <section class="card"><div class="card-head"><h2>Tracked live</h2><a href="/live">Start one</a></div>
      ${live.activities.length ? `<ul class="list">${live.activities.map((a) => `<li><a class="row" href="/activities/${esc(a.id)}"><div class="grow"><div class="title">${sportOf(a.sport).icon} ${esc(a.name)}</div><div class="meta num">${fmt.dayTime(a.startedAt)} · ${formatDuration(a.activeS)}${a.sets.length ? ` · ${a.sets.length} sets` : ''}${a.avgHr ? ` · ${a.avgHr} bpm` : ''}</div></div>${a.endedAt ? '' : '<span class="badge off">not finished</span>'}</a></li>`).join('')}</ul>` : '<p class="muted small">Nothing yet.</p>'}
    </section>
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
    : bandTiles(r.band);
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

async function viewActivityDetail(main, id) {
  const [a, { sportOf }, S] = await Promise.all([api(`/api/activities/${encodeURIComponent(id)}`), import('./live.js'), import('./strength.js')]);
  setTitle(sportOf(a.sport).name);
  const v = a.hr.map((p) => p[1]);
  const step = a.hrSource === 'live' ? 5 : 60;
  const zones = a.zones.map((z) => ({ ...z, minutes: (v.filter((b) => b >= z.min && b <= z.max).length * step) / 60 }));
  const ids = [...new Set(a.sets.map((s) => s.ex))];
  main.innerHTML = `
    <section class="card hero"><div class="label">${fmt.dayTime(a.startedAt)}</div><div class="value num">${formatDuration(a.activeS)}</div>
      <div class="sub">${esc(a.name)}${a.distanceM ? ` · ${fmt.km(a.distanceM / 1000)}` : ''}${a.rpe ? ` · effort ${a.rpe}/10` : ''}</div>${a.notes ? `<p>${esc(a.notes)}</p>` : ''}</section>
    ${ids.map((ex) => { const c = S.CATALOG.find((k) => k.id === ex); if (!c) return ''; const sets = a.sets.filter((s) => s.ex === ex); const best = S.bestE1rm(sets); return `<section class="card"><div class="card-head"><h2>${esc(c.name)}</h2>${best && S.loaded(c) ? `<span class="muted small num">est. 1RM ${fmt.one(best)} kg</span>` : ''}</div><ol class="done">${sets.map((s) => `<li class="num">${esc(S.setText(c, s))}${s.warmup ? ' <span class="muted">warm-up</span>' : s.rir != null ? ` <span class="muted">${s.rir >= 4 ? '4+' : s.rir} left</span>` : ''}</li>`).join('')}</ol></section>`; }).join('')}
    <section class="card"><div class="card-head"><h2>From your band</h2></div>${bandTiles(a.band)}</section>
    <section class="card"><div class="card-head"><h2>Heart rate</h2><span class="muted small num">${v.length ? `avg ${Math.round(v.reduce((x, y) => x + y, 0) / v.length)} · max ${v.reduce((x, y) => Math.max(x, y))}` : ''}</span></div>
      ${v.length ? '<div id="ahr"></div><div id="azones"></div>' : '<p class="muted small">None yet. It appears here when your band has synced.</p>'}</section>
    <button class="btn danger block" id="del">Delete</button>`;
  if (v.length) { lineChart($('#ahr'), { name: 'Heart rate (bpm)', points: a.hr, format: (x) => `${Math.round(x)} bpm`, xFormat: fmt.time }); zoneRows($('#azones'), zones); }
  $('#del').onclick = async (e) => {
    if (e.target.dataset.armed !== '1') { e.target.dataset.armed = '1'; e.target.textContent = 'Tap again to delete'; return; }
    await api(`/api/activities/${encodeURIComponent(id)}`, { method: 'DELETE' });
    navigate('/activity');
  };
}

async function viewMore(main) {
  setTitle('More');
  const { settings: s, maxHr } = await api('/api/train');
  const num = (k, label, lo, hi, step = 1) => `<label class="field"><span>${label}</span><input type="number" name="${k}" min="${lo}" max="${hi}" step="${step}" value="${s[k] ?? ''}"></label>`;
  main.innerHTML = `
    <section class="card"><ul class="list links">${isNative ? '<li><a class="row" href="/alarms"><span class="grow title">Alarms</span>›</a></li>' : ''}<li><a class="row" href="/setup"><span class="grow title">Set up this phone and widget</span>›</a></li><li><a class="row" href="/progress"><span class="grow title">Progress</span>›</a></li><li><a class="row" href="/activity"><span class="grow title">Activities</span>›</a></li><li><a class="row" href="/sleep"><span class="grow title">Sleep</span>›</a></li><li><a class="row" href="/data"><span class="grow title">Google connection and all data</span>›</a></li></ul></section>
    <form class="card" id="set"><div class="card-head"><h2>Your training</h2></div>
      <div class="grid2">${num('runs', 'Runs a week', 0, 7)}${num('gym', 'Strength a week', 0, 7)}${num('plyo', 'Jump sessions a week', 0, 4)}${num('sport', 'Other sport a week', 0, 7)}${num('sleepNeedH', 'Sleep you need, hours', 5, 11, 0.25)}${num('barKg', 'Barbell weight, kg', 0, 30, 0.5)}</div>
      <label class="field"><span>Max heart rate (empty: ${maxHr} from your age)</span><input type="number" name="maxHr" min="120" max="230" value="${s.maxHr ?? ''}"></label>
      <label class="field"><span>Goal, for the coach</span><input type="text" name="goal" maxlength="300" value="${esc(s.goal)}" placeholder="e.g. jump higher, 10 km under 50 min"></label>
      <label class="field"><span>Injuries or limits, for the coach</span><input type="text" name="limits" maxlength="300" value="${esc(s.limits)}"></label>
      <button class="btn primary block">Save</button></form>`;
  $('#set').onsubmit = async (e) => {
    e.preventDefault();
    await api('/api/train/settings', { method: 'PUT', body: JSON.stringify(Object.fromEntries(new FormData(e.target))) });
    $('button', e.target).textContent = 'Saved';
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

// ------------------------------------------------------------------ fetch new data while the app is open

let shownDay = null; // what Today currently shows, so it is only redrawn when something changed
let refreshing = false;

const freshText = (st, tracker) => `${refreshing ? 'Checking Google for new data…' : `Checked ${st.lastSync ? fmt.ago(st.lastSync.at) : 'never'}`}${tracker ? ` · tracker last reached Google at ${fmt.time(tracker)}` : ''}`;

async function refresh() {
  if (refreshing || document.visibilityState !== 'visible' || document.body.classList.contains('running')) return;
  refreshing = true;
  try {
    const st = await getStatus();
    if (!st.connected) return;
    await api('/api/sync?quick=1', { method: 'POST' });
    const now = await getStatus(true);
    refreshing = false;
    if (location.pathname !== '/' || new URLSearchParams(location.search).get('date')) return;
    const d = await api(`/api/day?date=${now.today}`);
    if (JSON.stringify(d) !== shownDay) return void route();
    const tracker = now.devices.map((x) => Date.parse(x.lastSyncTime)).filter(Number.isFinite).sort((a, b) => b - a)[0];
    if ($('#fresh')) $('#fresh').textContent = freshText(now, tracker);
  } catch { /* offline: the next try is a minute away */ } finally { refreshing = false; }
}
document.addEventListener('visibilitychange', refresh);
setInterval(refresh, 60_000);

// ------------------------------------------------------------------ router

const routes = [
  [/^\/$/, viewToday, 'Today'],
  [/^\/trends$/, viewTrends],
  [/^\/activity$/, viewActivity],
  [/^\/sleep$/, viewSleep],
  [/^\/data$/, viewData],
  [/^\/more$/, viewMore],
  [/^\/setup$/, async (main) => (await import('./setup.js')).viewSetup(main)],
  [/^\/alarms$/, async (main) => (await import('./alarms.js')).viewAlarms(main)],
  [/^\/progress$/, async (main) => (await import('./progress.js')).viewProgress(main)],
  [/^\/coach$/, async (main, params) => (await import('./coach.js')).viewCoach(main, params)],
  [/^\/live$/, async (main, params) => (await import('./live.js')).viewLive(main, params)],
  [/^\/activities\/([\w-]+)$/, (main, _p, m) => viewActivityDetail(main, m[1])],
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
    a.removeAttribute('aria-current');
    if (href === path || (href === '/live' && path === '/run') || (href === '/more' && /^\/(activity|activities|runs|sleep|data|progress|setup|alarms)/.test(path))) a.setAttribute('aria-current', 'page');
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

if (localStorage.getItem('live:pending')) import('./live.js').then((m) => m.flushActivities());
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
route();
refresh();

if (isNative) {
  document.documentElement.classList.add('native');
  // Siri and the widget can ask for a page. The app keeps it until it is fetched here.
  const wanted = () => native('ready').then((path) => { if (path) navigate(path); });
  onNative('open', wanted);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wanted(); });
  import('./run.js').then((m) => m.flushNative()).catch(() => {});
  wanted();
}
