// Live activities. Gym, calisthenics, gymnastics and plyometrics log sets with a rest timer. Beach
// volleyball and the rest track length and intensity. Everything is saved on the phone at once and sent when possible.
import { $, api, esc, navigate, onLeave } from './app.js';
import { autoConnect, bluetoothSupported, connectHeart, disconnectHeart, heart, liveBpm, movement, onBeat, watchSynced } from './heart.js';
import { icon } from './icons.js';
import { isNative, native, onNative } from './native.js';
import { pocket } from './pocket.js';
import { CATALOG, MORNING, MORNING_ITEMS, SET_MODES, fits, loaded, modeOf, nextSet, platesPerSide, roundTo, setText, suggest, targetText } from './strength.js';
import { formatDuration, haversine } from './tracker.js';
import { keepAwake } from './voice.js';

const ACTIVE = 'live:active';
const PENDING = 'live:pending';
const BOOT = 'live:boot';
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const write = (k, v) => localStorage.setItem(k, JSON.stringify(v));

export const MODES = [
  { id: 'gym', name: 'Gym', icon: icon('dumbbell') }, { id: 'calisthenics', name: 'Calisthenics', icon: icon('flex') }, { id: 'gymnastics', name: 'Gymnastics', icon: icon('handstand') },
  { id: 'beach-volleyball', name: 'Beach volleyball', icon: icon('ball') }, { id: 'run', name: 'Running', icon: icon('run') }, { id: 'plyometrics', name: 'Plyometrics', icon: icon('jump') },
  { id: 'morning', name: 'Morning quick set', icon: icon('sun') }, { id: 'jump-rope', name: 'Skipping rope', icon: icon('rope') },
];
export const SPORTS = [...MODES,
  { id: 'cycling', name: 'Cycling', icon: icon('bike'), gps: true }, { id: 'walk', name: 'Walk or hike', icon: icon('hike'), gps: true }, { id: 'swimming', name: 'Swimming', icon: icon('swim') },
  { id: 'climbing', name: 'Climbing', icon: icon('climb') }, { id: 'yoga', name: 'Yoga & mobility', icon: icon('yoga') }, { id: 'other', name: 'Something else', icon: icon('timer') },
];
const HINTS = { morning: 'Before breakfast', 'jump-rope': '10 rounds of one minute', gym: 'Heavy squats, then upper body', calisthenics: 'Working on front lever', gymnastics: 'Handstands and rings', 'beach-volleyball': 'Serve practice, then games to 21', plyometrics: 'Approach jumps', climbing: 'Bouldering' };
const logs = (a) => SET_MODES.includes(a.sport);
export const sportOf = (id) => SPORTS.find((s) => s.id === id) ?? { id, name: id, icon: icon('timer') };
const exOf = (id) => CATALOG.find((c) => c.id === id);
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `a-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);

let act = null; // the open activity
let phoneSteps = null; // counted by the iPhone, if it is carried
let boot = null; // routines, history, zones
let timers = [];
let geo = null;
let offBeat = null;
let audio = null;
let dark = null; // the black pocket screen
let offState = null;

// ------------------------------------------------------------------ saving

let sentAt = 0;
let sendTimer = null;
let sending = false;
const payload = (a) => ({ id: a.id, sport: a.sport, name: a.name, startedAt: a.startedAt, endedAt: a.endedAt, updatedAt: a.updatedAt, activeS: Math.round(activeS(a)), distanceM: a.distanceM, rpe: a.rpe, notes: a.notes, routineId: a.routineId, sets: a.sets, hr: a.hr });
const send = (a) => api(`/api/activities/${a.id}`, { method: 'PUT', body: JSON.stringify(payload(a)) });

function save() {
  if (!act) return;
  act.updatedAt = Date.now();
  write(ACTIVE, act);
  if (sendTimer) return;
  sendTimer = setTimeout(async () => {
    sendTimer = null;
    if (!act || sending) return;
    sending = true;
    sentAt = Date.now();
    try { await send(act); } catch { /* still on the phone, goes with the next save */ } finally { sending = false; }
  }, Math.max(1500, 20_000 - (Date.now() - sentAt)));
}

let flushing = null;
/** Sends finished activities that could not be sent before. */
export function flushActivities() { return (flushing ??= flush().finally(() => { flushing = null; })); }
async function flush() {
  for (const a of read(PENDING, [])) {
    try { await send(a); } catch (e) { if (e.status !== 400) continue; }
    write(PENDING, read(PENDING, []).filter((x) => x.id !== a.id));
  }
}
window.addEventListener('online', flushActivities);

const activeS = (a) => Math.max(0, ((a.endedAt ?? a.pausedAt ?? Date.now()) - a.startedAt - a.pausedMs) / 1000);

async function loadBoot() {
  try { boot = await api('/api/train'); write(BOOT, boot); } catch { boot = read(BOOT, null); }
  boot ??= { settings: { barKg: 20 }, plan: null, week: [], readiness: null, restHr: 60, maxHr: 190, zones: [], routines: [], history: {} };
  // The server may already have part of the open workout. That is not "last time".
  if (act) for (const [k, h] of Object.entries(boot.history)) boot.history[k] = h.filter((x) => x.at !== act.startedAt);
}

// ------------------------------------------------------------------ start screen

export async function viewLive(main, params) {
  $('#title').textContent = 'Live';
  $('#datenav').innerHTML = '';
  document.title = 'Live · Fitbit Hub';
  act ??= read(ACTIVE, null);
  if (act) { if (!boot) await loadBoot(); return open(main); }
  flushActivities();
  await loadBoot();
  const want = params.get('sport');
  if (params.get('start') === '1' && SPORTS.some((s) => s.id === want)) {
    history.replaceState(null, '', '/live');
    return start(main, { sport: want, name: sportOf(want).name, ...(SET_MODES.includes(want) ? { items: want === MORNING ? morningItems() : [] } : {}) });
  }
  if (SET_MODES.includes(want) && want !== MORNING) return pickRoutine(main, want);
  const tileOf = (s) => `<button class="sport ${s.id === want ? 'want' : ''}" data-sport="${s.id}"><span aria-hidden="true">${s.icon}</span>${s.name}</button>`;
  main.innerHTML = `
    <div class="sports">${MODES.map(tileOf).join('')}</div>
    <details class="card more" ${SPORTS.some((s) => s.id === want && !MODES.includes(s)) ? 'open' : ''}><summary>Other activities</summary><div class="sports">${SPORTS.filter((s) => !MODES.includes(s)).map(tileOf).join('')}</div></details>
    <div id="past"></div>
    ${heartCard()}`;
  wireHeart(main);
  import('./band.js').then((m) => {
    if (!$('#past')) return;
    m.drawPastForm($('#past'));
    if (params.get('log')) { $('#past details').open = true; $('#past').scrollIntoView({ block: 'center' }); }
  });
  main.querySelectorAll('[data-sport]').forEach((b) => (b.onclick = () => {
    const id = b.dataset.sport;
    if (id === 'run') return navigate('/run');
    if (id === MORNING) return start(main, { sport: id, name: sportOf(id).name, items: morningItems() });
    if (SET_MODES.includes(id)) return navigate(`/live?sport=${id}`);
    start(main, { sport: id, name: sportOf(id).name });
  }));
}

export function heartCard() {
  const how = isNative ? 'Turn on Share heart rate once in the Google Health app: Connections → Fitbit Air. After that it connects by itself when you start, and lets go when you finish.' : bluetoothSupported()
    ? 'In the Google Health app: Connections → Fitbit Air → Share heart rate. Then connect here.'
    : 'This browser cannot use Bluetooth. On iPhone, open this site in Bluefy, or add the WebBLE extension to Safari. On Android, use Chrome. Without it you see the last heart rate the band sent to Google.';
  return `<section class="card" id="hrcard"><div class="card-head"><h2>Live heart rate</h2><span class="badge off" id="hrstate">not connected</span></div><p class="small muted" id="hrhelp">${how}</p>${bluetoothSupported() ? '<div id="hrfound"></div><button class="btn block" id="hrconnect">Connect band</button>' : ''}</section>`;
}
export function wireHeart(root) {
  const paint = () => {
    const s = $('#hrstate', root);
    if (!s) return;
    const on = heart.state === 'live';
    s.className = `badge ${on ? 'ok' : heart.state === 'lost' ? 'err' : 'off'}`;
    s.textContent = on ? `${heart.bpm} bpm` : { off: 'not connected', connecting: 'connecting…', lost: 'reconnecting…', searching: 'searching…' }[heart.state];
    if (heart.state === 'searching') s.textContent = 'searching…';
    const f = $('#hrfound', root);
    if (f) {
      f.innerHTML = heart.state === 'searching' && heart.found.length ? `<p class="small">Which one is yours?</p>${heart.found.map((x) => `<button class="btn block" data-band="${esc(x.id)}" style="margin-bottom:.4rem">${esc(x.name)}</button>`).join('')}` : '';
      f.querySelectorAll('[data-band]').forEach((b) => (b.onclick = () => connectHeart(b.dataset.band)));
    }
    if (heart.error) $('#hrhelp', root).textContent = heart.error;
    if ($('#hrconnect', root)) $('#hrconnect', root).textContent = on ? 'Disconnect' : 'Connect band';
  };
  const off = onBeat(paint);
  onLeave(off);
  $('#hrconnect', root)?.addEventListener('click', () => (heart.state === 'live' ? disconnectHeart() : connectHeart()));
  paint();
}

/** The newest workout of this mode, as a plan for today. */
function lastWorkout(mode) {
  const byTime = new Map();
  for (const [id, list] of Object.entries(boot.history)) for (const h of list) if (exOf(id)) byTime.set(h.at, [...(byTime.get(h.at) ?? []), { id, sport: h.sport ?? 'gym', first: h.sets[0]?.at ?? 0, n: h.sets.filter((s) => !s.warmup).length }]);
  for (const at of [...byTime.keys()].sort((a, b) => b - a)) {
    const items = byTime.get(at).sort((a, b) => a.first - b.first).map(({ id, n }) => { const c = exOf(id); return { id, sets: Math.max(1, n || c.sets), lo: c.lo, hi: c.hi }; });
    if (byTime.get(at)[0].sport === mode) return { items, when: new Date(at).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' }) };
  }
  return null;
}

/** No questions in the morning: the same as last time, or pull-ups and push-ups the first time. */
const morningItems = () => lastWorkout(MORNING)?.items ?? MORNING_ITEMS.map((i) => ({ ...i }));

/** Moments worth marking in modes without sets. One tap writes the time and the word in the note. */
const MARKS = { 'jump-rope': ['Round done', 'Basic', 'Double unders', 'Boxer step', 'Break'], 'beach-volleyball': ['Warm-up', 'Serving', 'Passing', 'Attack', 'Block', 'Games', 'Break'], climbing: ['Warm-up', 'Boulder', 'Rope', 'Sent it', 'Break'], swimming: ['Warm-up', 'Technique', 'Intervals', 'Cool-down'], yoga: ['Hips', 'Hamstrings', 'Shoulders', 'Back'] };
const marksOf = (sport) => MARKS[sport] ?? ['Warm-up', 'Main part', 'Break', 'Cool-down'];

function pickRoutine(main, mode) {
  const { name: modeName } = sportOf(mode);
  $('#title').textContent = modeName;
  const mine = boot.routines.filter((r) => (r.mode ?? modeOf(r.items)) === mode);
  const count = (r) => r.items.map((i) => exOf(i.id)?.name).filter(Boolean).join(', ');
  const again = lastWorkout(mode);
  main.innerHTML = `
    ${again ? `<button class="btn primary block again" id="again"><b>Same as ${esc(again.when)}</b><span>${esc(count(again))}</span></button>` : ''}
    <button class="btn ${again ? '' : 'primary'} block big" id="empty">Start and pick as I go</button>
    <section class="card" style="margin-top:.9rem"><div class="card-head"><h2>Routines</h2><a href="/coach?make=1">Ask AI for one</a></div>
      <ul class="list">${mine.map((r) => `<li><button class="rowbtn" data-r="${esc(r.id)}"><span class="title">${esc(r.name)}</span><span class="meta">${esc(count(r))}</span></button>${r.own ? `<button class="btn" data-del="${esc(r.id)}" aria-label="Delete ${esc(r.name)}">✕</button>` : ''}</li>`).join('') || '<li class="muted small">Open this once with signal to load your routines.</li>'}</ul></section>`;
  $('#empty').onclick = () => start(main, { sport: mode, name: modeName, items: [] });
  if (again) $('#again').onclick = () => start(main, { sport: mode, name: modeName, items: again.items });
  main.querySelectorAll('[data-r]').forEach((b) => (b.onclick = () => {
    const r = boot.routines.find((x) => x.id === b.dataset.r);
    start(main, { sport: mode, name: r.name, routineId: r.id, items: r.items });
  }));
  main.querySelectorAll('[data-del]').forEach((b) => (b.onclick = async () => {
    if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Delete?'; return; }
    await api(`/api/routines/${b.dataset.del}`, { method: 'DELETE' });
    await loadBoot();
    pickRoutine(main, mode);
  }));
}

// ------------------------------------------------------------------ running activity

function start(main, { sport, name, routineId = null, items = null }) {
  const now = Date.now();
  act = { id: uid(), sport, name, routineId, startedAt: now, endedAt: null, updatedAt: now, pausedAt: null, pausedMs: 0, distanceM: sportOf(sport).gps ? 0 : null, rpe: null, notes: '', sets: [], hr: [], items, cur: 0, restUntil: 0 };
  unlockSound();
  picking = Boolean(items && !items.length); // nothing planned: go straight to the list
  autoConnect();
  if (isNative) native('start', { kind: 'activity', now, meta: { id: act.id, name, sport }, settings: { gps: Boolean(sportOf(sport).gps) } });
  save();
  open(main);
}

/** A session that is already over. With sets, it opens in the logger; otherwise it is saved at once. */
export async function logPast(a, withSets) {
  const full = { id: `past-${a.startedAt}-${Math.random().toString(36).slice(2, 6)}`, routineId: null, updatedAt: Date.now(), pausedAt: null, pausedMs: 0, distanceM: null, notes: '', sets: [], hr: [], items: [], cur: 0, restUntil: 0, past: true, ...a };
  if (withSets) {
    if (read(ACTIVE, null)) return navigate('/live'); // finish the open one first
    act = full;
    save();
    return navigate('/live');
  }
  write(PENDING, [...read(PENDING, []), full]);
  await flushActivities();
  if (read(PENDING, []).some((x) => x.id === full.id)) await flushActivities();
  return !read(PENDING, []).some((x) => x.id === full.id);
}

function open(main) {
  stopTimers();
  document.body.classList.add('running');
  keepAwake(true);
  phoneSteps = null;
  watchSynced(true, act.past ? null : act.startedAt);
  offBeat = onBeat(onHeart);
  timers.push(setInterval(tick, 500));
  document.addEventListener('visibilitychange', onVisible);
  if (!isNative && !act.past && sportOf(act.sport).gps && navigator.geolocation) geo = navigator.geolocation.watchPosition(onFix, () => {}, { enableHighAccuracy: true, maximumAge: 0 });
  // Set logging needs the screen; everything else goes black by itself.
  if (isNative) offState = onNative('state', (st) => { if (act && !act.past && st.kind === 'activity') phoneSteps = st.steps ?? null; if (act && !act.past && st.kind === 'activity' && act.distanceM != null) act.distanceM = st.distanceM; });
  else if (!logs(act)) dark = pocket(() => [formatDuration(activeS(act)), liveBpm() ? `${liveBpm()} bpm` : act.name]);
  onLeave(() => { stopTimers(); document.body.classList.remove('running'); keepAwake(false); });
  draw(main);
}

function stopTimers() {
  timers.forEach(clearInterval);
  timers = [];
  dark?.stop();
  dark = null;
  offState?.();
  offState = null;
  offBeat?.();
  offBeat = null;
  if (geo != null) navigator.geolocation.clearWatch(geo);
  geo = null;
  watchSynced(false);
  document.removeEventListener('visibilitychange', onVisible);
}
const onVisible = () => { if (document.visibilityState === 'visible' && act) keepAwake(true); };

function onHeart() {
  const bpm = liveBpm();
  if (!act || act.past || act.pausedAt || !bpm) return;
  const last = act.hr.at(-1);
  if (last && Date.now() - last[0] < 5000) return;
  act.hr.push([Date.now(), bpm]);
  if (act.hr.length % 4 === 0) save();
}

let lastFix = null;
function onFix({ coords, timestamp }) {
  if (!act || act.pausedAt) { lastFix = null; return; }
  if (coords.accuracy > 25) return;
  const p = { lat: coords.latitude, lon: coords.longitude, t: timestamp };
  if (lastFix) {
    const d = haversine(lastFix.lat, lastFix.lon, p.lat, p.lon);
    const v = d / Math.max(0.5, (p.t - lastFix.t) / 1000);
    if (d < Math.max(5, coords.accuracy / 2)) return; // standing still: GPS noise
    if (v < 25) { act.distanceM += d; save(); }
  }
  lastFix = p;
}

const zoneOf = (bpm) => boot.zones.findIndex((z) => bpm >= z.min && bpm <= z.max);

const syncPause = () => { if (isNative && act && !act.past) native('command', { cmd: act.pausedAt ? 'pause' : 'resume', now: Date.now(), silent: true }); };
/** The rest alarm also rings with the phone locked. */
const syncRest = () => { if (isNative && act && !act.past) native('rest', { at: act.restUntil }); };

function draw(main) {
  const s = sportOf(act.sport);
  const body = logs(act) ? '<div id="gym"></div>' : `<div class="bignum num" id="big">0:00</div><div class="run-stats"><div><b class="num" id="havg">–</b><span>average bpm</span></div><div><b class="num" id="hmax">–</b><span>highest bpm</span></div><div><b class="num" id="hhard">–</b><span>hard minutes</span></div></div>${s.gps ? '<div class="run-stats two"><div><b class="num" id="dist">0.00</b><span>km</span></div><div><b class="num" id="speed">–</b><span>avg km/h</span></div></div>' : ''}`;
  main.innerHTML = `
    <div class="live ${logs(act) ? 'lift' : ''}">
      <div class="livebar"><div><b>${esc(act.name)}</b><span class="num" id="clock">0:00</span></div><button class="hr" id="hr" aria-label="Heart rate"></button></div>
      <div class="zonebar" id="zonebar" aria-hidden="true">${boot.zones.map(() => '<i></i>').join('')}</div>
      <div id="bandmsg"></div>
      ${act.past || logs(act) ? '' : '<div class="moves num"><div><b id="msteps">–</b><span id="mnote">steps</span></div><div><b id="mkcal">–</b><span id="mkn">kcal</span></div></div>'}
      <div class="livebody">${body}</div>
      ${logs(act) ? '<details class="extra"><summary class="small muted">Note and options</summary>' : `<div class="chips marks" aria-label="Mark what you do now">${marksOf(act.sport).map((m) => `<button data-mark="${esc(m)}">${esc(m)}</button>`).join('')}</div>`}
      <label class="field doing"><span>${logs(act) ? 'Note, the coach reads this' : 'Tap what you do now, or write it. The coach reads this'}</span><input type="text" id="doing" maxlength="1000" placeholder="${esc(HINTS[act.sport] ?? 'Anything worth remembering')}" value="${esc(act.notes)}"></label>
      ${logs(act) ? '<button class="btn" id="rmex">Remove this exercise</button></details>' : ''}
      <div class="run-controls two"><button class="btn" id="pause"></button><button class="btn danger" id="finish">Finish</button></div>
    </div>`;
  $('#hr').onclick = () => { if (heart.state === 'off' && bluetoothSupported()) connectHeart(); };
  $('#pause').onclick = () => {
    if (act.pausedAt) { act.pausedMs += Date.now() - act.pausedAt; act.pausedAt = null; } else act.pausedAt = Date.now();
    syncPause();
    save();
    tick();
  };
  main.querySelectorAll('[data-mark]').forEach((b) => (b.onclick = () => {
    const at = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    act.notes = `${act.notes ? `${act.notes}, ` : ''}${at} ${b.dataset.mark}`.slice(0, 1000);
    $('#doing').value = act.notes;
    vibrate();
    main.querySelectorAll('[data-mark]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    save();
  }));
  $('#rmex')?.addEventListener('click', (e) => { if (!removeExercise()) e.target.textContent = 'It has sets. Delete those first.'; });
  $('#doing').oninput = (e) => { act.notes = e.target.value; save(); };
  $('#finish').onclick = () => finishScreen(main);
  if (logs(act)) drawGym();
  $('#pause').hidden = Boolean(act.past);
  tick();
}

/** Only when the band needs something: a choice between several, or a hint why it is not found. */
let bandShown = '';
function drawBand() {
  const el = $('#bandmsg');
  if (!el) return;
  const many = isNative && heart.state === 'searching' && heart.found.length > 1;
  const html = many ? `<p class="small">Which one is yours?</p>${heart.found.map((x) => `<button class="btn block" data-band="${esc(x.id)}">${esc(x.name)}</button>`).join('')}`
    : heart.error && heart.state !== 'live' ? `<p class="small muted">${esc(heart.error)}</p>` : '';
  if (html === bandShown && (el.innerHTML || !html)) return;
  bandShown = html;
  el.innerHTML = html;
  el.querySelectorAll('[data-band]').forEach((b) => (b.onclick = () => connectHeart(b.dataset.band)));
}

/** Steps and calories in one line, so the set buttons get the room. */
function gymLine() {
  const m = movement(phoneSteps);
  return `${m.steps ? ` · ${m.steps.toLocaleString('en-GB')} steps` : ''}${m.kcal ? ` · ${m.kcal} kcal` : ''}`;
}

function tick() {
  if (!act || !$('#clock')) return;
  const t = activeS(act);
  $('#clock').textContent = act.past ? `${Math.round(t / 60)} min, already done` : `${formatDuration(t)}${act.pausedAt ? ' · paused' : ''}${logs(act) ? gymLine() : ''}`;
  if ($('#havg') && act.hr.length) {
    const v = act.hr.map((p) => p[1]);
    const hard = boot.zones[2]?.min ?? 135;
    $('#havg').textContent = Math.round(v.reduce((x, y) => x + y, 0) / v.length);
    $('#hmax').textContent = v.reduce((x, y) => Math.max(x, y));
    $('#hhard').textContent = Math.round((v.filter((b) => b >= hard).length * 5) / 60);
  }
  $('#pause').textContent = act.pausedAt ? 'Resume' : 'Pause';
  if ($('#msteps')) {
    const m = movement(phoneSteps);
    $('#msteps').textContent = m.steps ? m.steps.toLocaleString('en-GB') : '–';
    $('#mnote').textContent = m.note;
    $('#mkcal').textContent = m.kcal || '–';
    $('#mkn').textContent = m.kcal ? `kcal at ${m.at}` : 'kcal, after sync';
  }
  if ($('#big')) $('#big').textContent = formatDuration(t);
  if ($('#dist')) { $('#dist').textContent = (act.distanceM / 1000).toFixed(2); $('#speed').textContent = t > 30 ? ((act.distanceM / t) * 3.6).toFixed(1) : '–'; }
  const bpm = liveBpm();
  const z = bpm ? zoneOf(bpm) : -1;
  const old = heart.synced;
  const age = old ? Math.max(0, Math.round((Date.now() - old.at) / 60_000)) : 0;
  $('#hr').innerHTML = bpm ? `<b class="num">${bpm}</b><span>${esc(boot.zones[z]?.name ?? 'bpm')}</span>`
    : heart.state === 'searching' ? '<b>–</b><span>looking for band</span>'
    : heart.state === 'connecting' || heart.state === 'lost' ? `<b>–</b><span>${heart.state === 'lost' ? 'reconnecting' : 'connecting'}</span>`
      : old && age < 60 ? `<b class="num old">${old.bpm}</b><span>${age} min ago</span>` : `<b>–</b><span>${bluetoothSupported() ? 'tap to connect' : 'no Bluetooth'}</span>`;
  drawBand();
  [...$('#zonebar').children].forEach((i, n) => i.classList.toggle('on', n === z));
  tickRest();
  tickHold();
}

// ------------------------------------------------------------------ gym

let draft = null;
let tip = null; // another weight for the next set, only offered
let editing = -1; // index in act.sets while an old set is being corrected
let picking = false;

const exFor = (item) => ({ ...exOf(item.id), sets: item.sets, lo: item.lo, hi: item.hi });
const setsOf = (id) => act.sets.filter((s) => s.ex === id);
// Morning sets and workouts are compared with their own kind only.
const histOf = (id) => (boot.history[id] ?? []).filter((h) => (h.sport === MORNING) === (act.sport === MORNING));
const target = (ex) => suggest(ex, histOf(ex.id), { readiness: boot.readiness });
const vibrate = () => { try { navigator.vibrate?.(15); } catch { /* not supported */ } };

function newDraft(ex) {
  const t = target(ex);
  const done = setsOf(ex.id).at(-1);
  if (done) { const n = nextSet(ex, done, t); tip = n.tip ?? null; return { weight: n.weight ?? 0, reps: n.reps ?? done.reps ?? 0, secs: n.secs ?? 0, cm: ex.measure ? done.cm ?? 0 : null, warmup: false }; }
  tip = null;
  return { weight: t.weight ?? 0, reps: t.reps ?? 0, secs: t.secs ?? 0, cm: ex.measure ? t.cm ?? 0 : null, warmup: false };
}
const hasWeight = (ex) => act.sport !== MORNING && (loaded(ex) || (ex.kind === 'bw' && ex.inc > 0));

/** The last set can be rated while resting. It decides the next weight. */
function toRate() {
  const s = act.sets.at(-1);
  const ex = s && exOf(s.ex);
  return ex && act.sport !== MORNING && !s.warmup && editing < 0 && ex.kind !== 'jump' && ex.kind !== 'time' && (act.past || Date.now() - s.at < 6 * 60_000) ? { s, ex } : null;
}

function drawGym() {
  const box = $('#gym');
  const item = act.items[act.cur];
  const tabs = `<div class="extabs" role="tablist">${act.items.map((it, i) => {
    const e = exFor(it);
    const n = setsOf(it.id).filter((s) => !s.warmup).length;
    const all = target(e).sets;
    return `<button role="tab" data-tab="${i}" aria-selected="${i === act.cur}" class="${n >= all ? 'full' : ''}"><b>${esc(e.name)}</b><span class="num">${n >= all ? '✓ ' : ''}${n}/${all}</span></button>`;
  }).join('')}<button class="plus" id="addex" aria-label="Add exercise">+<span>Exercise</span></button></div>`;
  if (!item) {
    box.innerHTML = `${tabs}<div class="firstex"><p class="muted">What are you starting with?</p><button class="btn primary block big" id="first">Choose exercise</button></div>`;
    $('#addex').onclick = $('#first').onclick = openPicker;
    if (picking) openPicker();
    return;
  }
  const ex = exFor(item);
  const t = target(ex);
  const done = setsOf(ex.id);
  draft ??= newDraft(ex);
  const last = histOf(ex.id)[0];
  const time = ex.kind === 'time';
  const big = (key, label, step) => `<div class="bigstep"><span>${label}</span><input class="num" inputmode="decimal" data-key="${key}" value="${draft[key]}" aria-label="${label}"><div><button data-step="${-step}" data-key="${key}" aria-label="Less ${label}">−</button><button data-step="${step}" data-key="${key}" aria-label="More ${label}">+</button></div></div>`;
  const steps = time ? big('secs', 'Seconds', 5)
    : (hasWeight(ex) ? big('weight', ex.kind === 'db' ? 'Kg per hand' : ex.kind === 'bw' ? 'Added kg' : 'Kg', ex.inc) : '') + big('reps', ex.kind === 'jump' ? 'Jumps' : 'Reps', 1) + (ex.measure ? big('cm', `Best ${ex.measure}, cm`, 1) : '');
  const plates = ex.bar && draft.weight ? platesPerSide(draft.weight, boot.settings.barKg) : null;
  const now = setText(ex, { ...draft, weight: hasWeight(ex) ? draft.weight : null });
  const rate = toRate();
  const chips = done.map((s) => { const i = act.sets.indexOf(s); return `<button class="num ${s.warmup ? 'warm' : ''}" data-edit="${i}" aria-pressed="${i === editing}" aria-label="Change ${esc(setText(ex, s))}">${s.warmup ? 'Warm-up ' : ''}${esc(setText(ex, s))}</button>`; }).join('');
  box.innerHTML = `${tabs}
    <div class="exhead"><h2>${esc(ex.name)}</h2><p class="small">${tip ? `${esc(tip.why)}. <button class="linkbtn tip" id="tip">Use ${esc(setText(ex, tip))}</button>` : `Aim for ${esc(targetText(ex, t))}`}</p><p class="small muted">${last ? `Last time: ${esc(last.sets.filter((s) => !s.warmup).map((s) => setText(ex, s)).join(' · '))}` : esc(t.why)}</p></div>
    <div class="donesets">${chips || '<span class="muted small">Your sets show up here. Tap one to change it.</span>'}</div>
    <div class="bigsteps">${steps}</div>
    <p class="small muted center num plates">${plates ? `Each side: ${plates.length ? plates.join(' + ') : 'empty bar'}` : ''}</p>
    <button class="btn primary block logbtn" id="log">${editing >= 0 ? 'Save change' : act.hold ? 'Stop' : `<b>${done.some((s) => !s.warmup) ? 'Same again' : 'Done'}: ${esc(now)}</b><span>${draft.warmup ? 'warm-up' : `set ${done.filter((s) => !s.warmup).length + 1} of ${Math.max(t.sets, done.filter((s) => !s.warmup).length + 1)}`}</span>`}</button>
    <div class="after">
      ${editing >= 0 ? '<div class="row-btns center"><button class="btn danger" id="delset">Delete set</button><button class="btn" id="noedit">Cancel</button></div>' : `
      <div class="rest hidden" id="rest"><b class="num" id="restt"></b><button class="btn" id="rest30">+30 s</button><button class="btn" id="restx">Skip</button></div>
      ${rate ? `<div class="rir"><span class="small">${rate.ex.id === ex.id ? '' : `${esc(rate.ex.name)}: `}How many more could you do?</span><div>${[0, 1, 2, 3, 4].map((n) => `<button data-rir="${n}" aria-pressed="${rate.s.rir === n}">${n === 4 ? '4+' : n}</button>`).join('')}</div></div>` : ''}
      ${time && !act.past ? `<button class="btn block" id="hold">${act.hold ? 'Cancel timer' : 'Time it for me'}</button>` : ''}
      ${!done.length && !time && ex.kind !== 'jump' && act.sport !== MORNING ? `<button class="btn" id="warm" aria-pressed="${draft.warmup}">${draft.warmup ? '✓ Warm-up set' : 'This is a warm-up'}</button>` : ''}`}
    </div>`;
  const tab = $('[aria-selected="true"]', box);
  if (tab) tab.parentElement.scrollLeft = tab.offsetLeft - 60;

  const clear = () => { draft = null; editing = -1; act.hold = 0; };
  $('#addex').onclick = openPicker;
  box.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => { act.cur = Number(b.dataset.tab); clear(); save(); drawGym(); }));
  box.querySelectorAll('[data-step]').forEach((b) => (b.onclick = () => { const k = b.dataset.key; draft[k] = Math.max(0, roundTo(Number(draft[k]) + Number(b.dataset.step), 0.25)); drawGym(); }));
  box.querySelectorAll('input[data-key]').forEach((i) => {
    i.onfocus = () => i.select();
    // `input`, not `change`: a tap straight from the keyboard to the button must log what was typed.
    i.oninput = () => { const v = Number(i.value.replace(',', '.')); if (Number.isFinite(v) && v >= 0) draft[i.dataset.key] = i.dataset.key === 'weight' || i.dataset.key === 'cm' ? v : Math.round(v); const b = $('#log b'); if (b) b.textContent = `Done: ${setText(ex, { ...draft, weight: hasWeight(ex) ? draft.weight : null })}`; };
  });
  box.querySelectorAll('[data-edit]').forEach((b) => (b.onclick = () => {
    const i = Number(b.dataset.edit);
    if (editing === i) clear();
    else { editing = i; act.hold = 0; const s = act.sets[i]; draft = { weight: s.weight ?? 0, reps: s.reps ?? 0, secs: s.secs ?? 0, cm: ex.measure ? s.cm ?? 0 : null, warmup: s.warmup }; }
    drawGym();
  }));
  box.querySelectorAll('[data-rir]').forEach((b) => (b.onclick = () => {
    const n = Number(b.dataset.rir);
    rate.s.rir = rate.s.rir === n ? null : n;
    if (rate.s.ex === ex.id) draft = null; // the answer can change the next weight
    save();
    drawGym();
  }));
  $('#tip')?.addEventListener('click', () => { draft.weight = tip.weight; draft.reps = tip.reps; tip = null; drawGym(); });
  $('#warm')?.addEventListener('click', () => { draft.warmup = !draft.warmup; drawGym(); });
  $('#noedit')?.addEventListener('click', () => { clear(); drawGym(); });
  $('#delset')?.addEventListener('click', () => { if (editing === act.sets.length - 1) { act.restUntil = 0; syncRest(); } act.sets.splice(editing, 1); clear(); save(); drawGym(); });
  $('#hold')?.addEventListener('click', () => { act.hold = act.hold ? 0 : Date.now() + 3000; unlockSound(); drawGym(); tickHold(); });
  $('#log').onclick = () => {
    if (act.hold) {
      const held = Math.round((Date.now() - act.hold) / 1000);
      act.hold = 0;
      if (held < 1) return drawGym();
      draft.secs = held;
    }
    if (time ? !(draft.secs > 0) : !(draft.reps > 0)) return;
    const values = { weight: hasWeight(ex) || ex.kind === 'bw' ? draft.weight : null, reps: time ? null : draft.reps, secs: time ? draft.secs : null, cm: draft.cm || null };
    vibrate();
    if (editing >= 0) { Object.assign(act.sets[editing], values); clear(); save(); return drawGym(); }
    unlockSound();
    act.sets.push({ ex: ex.id, at: Date.now(), ...values, rir: null, warmup: draft.warmup });
    act.restUntil = act.past ? 0 : Date.now() + (draft.warmup ? 45 : ex.rest) * 1000;
    act.beeped = false;
    draft = null;
    syncRest();
    // On to the next exercise that still has sets left.
    if (setsOf(ex.id).filter((s) => !s.warmup).length === t.sets) {
      const open = act.items.findIndex((it, i) => i > act.cur && setsOf(it.id).filter((s) => !s.warmup).length < it.sets);
      if (open > 0) act.cur = open;
    }
    save();
    drawGym();
  };
  $('#rest30')?.addEventListener('click', () => { act.restUntil += 30_000; syncRest(); tickRest(); });
  $('#restx')?.addEventListener('click', () => { act.restUntil = 0; syncRest(); tickRest(); });
  tickRest();
  tickHold();
}
/** iOS only plays sound that was unlocked by a tap. */
function unlockSound() { try { audio ??= new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch { /* no sound */ } }

function tickHold() {
  const b = $('#log');
  if (!b || !act?.hold) return;
  const s = (Date.now() - act.hold) / 1000;
  b.innerHTML = s < 0 ? `<b>Get ready: ${Math.ceil(-s)}</b>` : `<b>Stop: ${Math.floor(s)} s</b><span>tap when you let go</span>`;
}

function removeExercise() {
  const it = act.items[act.cur];
  if (!it || setsOf(it.id).length) return false;
  act.items.splice(act.cur, 1);
  act.cur = Math.max(0, Math.min(act.cur, act.items.length - 1));
  draft = null;
  save();
  drawGym();
  return true;
}

/** All exercises: the ones you have done before first, then the ones that fit this mode. */
function openPicker() {
  picking = false;
  document.querySelector('.sheet')?.remove();
  const el = document.createElement('div');
  el.className = 'sheet';
  let group = 'All';
  const at = (id) => boot.history[id]?.[0]?.at ?? 0;
  const mine = CATALOG.filter((c) => fits(c, act.sport) || at(c.id));
  const groups = ['All', ...new Set(mine.map((c) => c.group))];
  el.innerHTML = `<div class="sheethead"><input type="search" placeholder="Search exercise" aria-label="Search exercise" autocomplete="off"><button class="btn" id="closepick">Close</button></div><div class="chips"></div><div class="picklist"></div>`;
  $('#gym').append(el);
  const row = (c) => { const h = boot.history[c.id]?.[0]; const s = h?.sets.filter((x) => !x.warmup).at(-1); return `<button data-add="${c.id}"><span><b>${esc(c.name)}</b><span class="muted small">${s ? `Last: ${esc(setText(c, s))}` : esc(c.group)}</span></span><i aria-hidden="true">+</i></button>`; };
  const list = () => {
    const q = $('input', el).value.trim().toLowerCase();
    $('.chips', el).innerHTML = groups.map((g) => `<button data-g="${esc(g)}" aria-pressed="${g === group}">${esc(g)}</button>`).join('');
    el.querySelectorAll('[data-g]').forEach((b) => (b.onclick = () => { group = b.dataset.g; list(); }));
    const pool = q ? CATALOG.filter((c) => q.split(/\s+/).every((w) => `${c.name} ${c.group}`.toLowerCase().includes(w))) : mine.filter((c) => group === 'All' || c.group === group);
    const used = pool.filter((c) => at(c.id)).sort((a, b) => at(b.id) - at(a.id));
    const rest = pool.filter((c) => !at(c.id)).sort((a, b) => fits(b, act.sport) - fits(a, act.sport));
    $('.picklist', el).innerHTML = `${used.length ? `<h3>Done before</h3>${used.map(row).join('')}` : ''}${rest.length ? `${used.length ? '<h3>Others</h3>' : ''}${rest.map(row).join('')}` : ''}` || '<p class="muted">No match. Pick the closest one, or write it in the note.</p>';
    el.querySelectorAll('[data-add]').forEach((b) => (b.onclick = () => {
      const c = exOf(b.dataset.add);
      const there = act.items.findIndex((i) => i.id === c.id);
      if (there >= 0) act.cur = there;
      else { act.items.push({ id: c.id, sets: c.sets, lo: c.lo, hi: c.hi }); act.cur = act.items.length - 1; }
      draft = null;
      editing = -1;
      act.hold = 0;
      save();
      drawGym();
    }));
  };
  $('input', el).oninput = list;
  $('#closepick', el).onclick = () => el.remove();
  list();
}

function tickRest() {
  const r = $('#rest');
  if (!r) return;
  const left = Math.ceil((act.restUntil - Date.now()) / 1000);
  r.classList.toggle('hidden', left <= 0);
  if (left > 0) { $('#restt').textContent = `Rest ${formatDuration(left)}`; return; }
  if (act.restUntil && !act.beeped) { act.beeped = true; if (left > -5) beep(); }
}

function beep() {
  navigator.vibrate?.([200, 100, 200]);
  if (!audio) return;
  for (const [i, f] of [660, 880].entries()) {
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.frequency.value = f;
    g.gain.setValueAtTime(0.25, audio.currentTime + i * 0.2);
    g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + i * 0.2 + 0.18);
    o.connect(g).connect(audio.destination);
    o.start(audio.currentTime + i * 0.2);
    o.stop(audio.currentTime + i * 0.2 + 0.2);
  }
}

// ------------------------------------------------------------------ finish

function finishScreen(main) {
  dark?.stop();
  dark = null;
  const pausedHere = !act.past && !act.pausedAt;
  if (pausedHere) { act.pausedAt = Date.now(); syncPause(); }
  save();
  main.innerHTML = `
    <div class="live"><div class="livebody">
      ${act.sport === MORNING ? '<h2 class="center">Nice start</h2>' : `<h2 class="center">How hard was it?</h2>
      <div class="rpe">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `<button data-rpe="${n}" aria-pressed="${act.rpe === n}">${n}</button>`).join('')}</div>
      <p class="small muted center">1 is a stroll, 10 is everything you had</p>`}
      <label class="field"><span>Notes</span><input type="text" id="notes" maxlength="1000" value="${esc(act.notes)}"></label>
      <button class="btn primary block big" id="done">Save</button>
      <div class="row-btns center"><button class="btn" id="back">Keep going</button><button class="btn danger" id="drop">Throw away</button></div>
    </div></div>`;
  main.querySelectorAll('[data-rpe]').forEach((b) => (b.onclick = () => { act.rpe = Number(b.dataset.rpe); main.querySelectorAll('[data-rpe]').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); }));
  $('#back').onclick = () => { if (pausedHere) { act.pausedMs += Date.now() - act.pausedAt; act.pausedAt = null; syncPause(); } act.notes = $('#notes').value; save(); open(main); };
  $('#drop').onclick = async (e) => {
    if (e.target.dataset.armed !== '1') { e.target.dataset.armed = '1'; e.target.textContent = 'Tap again to delete'; return; }
    const { id, past } = act;
    if (isNative && !past) native('discard');
    close();
    await api(`/api/activities/${id}`, { method: 'DELETE' }).catch(() => {});
    navigate('/live');
  };
  $('#done').onclick = async () => {
    act.notes = $('#notes').value;
    if (!act.past) act.endedAt = act.pausedAt;
    act.updatedAt = Date.now();
    const a = act;
    if (isNative && !a.past) {
      // The app kept counting while this page slept, so its numbers are the complete ones.
      const r = await native('finish').catch(() => null);
      if (r?.meta?.id === a.id) {
        if (r.hr.length > a.hr.length) a.hr = r.hr;
        if (a.distanceM != null) a.distanceM = r.distanceM;
        native('ack', { startedAt: r.startedAt });
      }
    }
    write(PENDING, [...read(PENDING, []), a]);
    close();
    await flushActivities();
    if (read(PENDING, []).length) await flushActivities();
    if (read(PENDING, []).some((x) => x.id === a.id)) {
      document.body.classList.remove('running');
      main.innerHTML = '<div class="banner"><span class="dot"></span><div>Saved on this phone. It is sent the next time you open the app with signal.</div></div>';
    } else navigate(`/activities/${a.id}`);
  };
}

function close() {
  disconnectHeart(); // stop using the band's battery
  clearTimeout(sendTimer);
  sendTimer = null;
  stopTimers();
  act = null;
  draft = null;
  editing = -1;
  picking = false;
  lastFix = null;
  localStorage.removeItem(ACTIVE);
}
export const hasActive = () => Boolean(localStorage.getItem(ACTIVE));
