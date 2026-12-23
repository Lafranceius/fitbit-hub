// The run screen: GPS pace, spoken coaching through AirPods, voice commands, AirPods buttons.
import { $, api, esc, navigate, onLeave } from './app.js';
import { Engine } from './engine.js';
import { NativeEngine, isNative, native, onNative } from './native.js';
import { formatDuration, formatPace, parseCommand, parsePace } from './tracker.js';
import { autoConnect, disconnectHeart, heart, liveBpm, movement, onBeat, watchSynced } from './heart.js';
import { heartCard, wireHeart } from './live.js';
import { pocket } from './pocket.js';
import { AirPodsRemote, Listener, isAwake, keepAwake, recognitionSupported, speak, unlockSpeech } from './voice.js';

const SETTINGS_KEY = 'run:settings';
const ACTIVE_KEY = 'run:active';
const PENDING_KEY = 'run:pending';

const defaults = { targetPace: null, tolerance: 10, coach: true, voice: true, airpods: true, announceKm: true, announceMin: 0 };
const loadSettings = () => ({ ...defaults, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') });
const saveSettings = (s) => localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));

let session = null; // the run in progress (survives tab switches inside the app)

export async function viewRun(main, params) {
  $('#title').textContent = 'Run';
  $('#datenav').innerHTML = '';
  if (session) { renderLive(main); return; }
  if (isNative) {
    const st = await native('state');
    if (st.active && st.kind === 'run') {
      const engine = new NativeEngine();
      engine.last = st;
      session = { engine, settings: loadSettings(), timers: [], heard: '' };
      return attach(main);
    }
  }
  await flushPending();
  renderSetup(main, params.get('start') === '1');
}

// ------------------------------------------------------------------ setup

const BROWSER_HELP = `
          <li>Say <b>"pace"</b>, <b>"how am I doing"</b>, <b>"distance"</b>, <b>"time"</b>, <b>"average"</b>.</li>
          <li>Say <b>"target five thirty"</b> to change the target, <b>"no target"</b> to clear it.</li>
          <li>Say <b>"pause"</b>, <b>"resume"</b>, <b>"be quiet"</b>, <b>"coach on"</b>, <b>"finish run"</b> (then <b>"yes"</b>).</li>
          <li>AirPods: press once for full status, twice for pace, three times to pause or resume.</li>
          <li>Put the phone in your pocket. The screen turns black after 20 seconds and ignores touches, but keeps tracking. Hold a finger on it to come back.</li>
          <li>Do not press the side button. It locks the phone, and that pauses tracking.</li>
          <li>Live pace comes from the phone's GPS. Heart rate is live when the band is connected over Bluetooth. Otherwise it is added after the band syncs.</li>
`;
const APP_HELP = `
          <li>Lock the phone and put it away. Pace, distance, heart rate and the voice in your ears go on.</li>
          <li>Just say <b>"pace"</b>, <b>"status"</b>, <b>"distance"</b>, <b>"heart rate"</b>, <b>"pause"</b>, <b>"resume"</b>, <b>"target five thirty"</b>, <b>"be quiet"</b> or <b>"finish run"</b> (then <b>"yes"</b>).</li>
          <li>With music on, the iPhone's own microphone listens, so the music keeps its sound. If it does not hear you in your pocket, say <b>"Hey Siri, pace in Fitbit Hub"</b>.</li>
          <li>The lock screen shows pace, distance and heart rate, with a pause button.</li>
          <li>Your music keeps playing. It gets quieter while the coach talks.</li>
`;

function renderSetup(main, autostart) {
  const s = loadSettings();
  const interrupted = JSON.parse(localStorage.getItem(ACTIVE_KEY) || 'null');
  main.innerHTML = `
    <div class="run-wrap">
      ${interrupted ? `<div class="banner"><span class="dot"></span><div>A run from ${new Date(interrupted.startedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} was interrupted (${(interrupted.distanceM / 1000).toFixed(2)} km).
        <div class="row-btns" style="margin-top:.5rem"><button class="btn" id="recover">Save it</button><button class="btn" id="discard">Discard</button></div></div></div>` : ''}
      <section class="card">
        <label class="field"><span>Target pace (min:sec per km), empty for none</span>
          <input type="text" id="target" inputmode="numeric" placeholder="e.g. 5:30" value="${s.targetPace ? formatPace(s.targetPace) : ''}" autocomplete="off"></label>
        <label class="field"><span>Allowed drift before the coach speaks up</span>
          <select id="tol">${[5, 10, 15, 20, 30].map((t) => `<option value="${t}" ${t === s.tolerance ? 'selected' : ''}>± ${t} s/km</option>`).join('')}</select></label>
        <div class="switch"><span>Coach me (speed up / slow down)</span><input type="checkbox" id="coach" ${s.coach ? 'checked' : ''}></div>
        <div class="switch"><span>Announce every kilometre</span><input type="checkbox" id="annkm" ${s.announceKm ? 'checked' : ''}></div>
        <label class="field" style="margin-top:.4rem"><span>Also announce every</span>
          <select id="annmin">${[0, 5, 10, 15].map((m) => `<option value="${m}" ${m === s.announceMin ? 'selected' : ''}>${m ? `${m} minutes` : 'never'}</option>`).join('')}</select></label>
        ${isNative ? `<div class="switch"><span>Listen for voice commands</span><input type="checkbox" id="voice" ${s.voice ? 'checked' : ''}></div>` : `<div class="switch"><span>Voice commands${recognitionSupported() ? '' : ' <span class="muted small">(not supported in this browser)</span>'}</span><input type="checkbox" id="voice" ${s.voice && recognitionSupported() ? 'checked' : ''} ${recognitionSupported() ? '' : 'disabled'}></div>
        <div class="switch"><span>AirPods presses tell me my pace</span><input type="checkbox" id="airpods" ${s.airpods ? 'checked' : ''}></div>`}
      </section>
      ${heartCard()}
      <button class="btn primary block" id="go" style="min-height:64px;font-size:1.15rem">Start run</button>
      <section class="card help" style="margin-top:.9rem">
        <h2 style="margin-bottom:.4rem">While running</h2>
        <ul class="small">
          ${isNative ? APP_HELP : BROWSER_HELP}
        </ul>
      </section>
    </div>`;

  wireHeart(main);
  const collect = () => {
    const tp = parsePace($('#target').value);
    const next = {
      targetPace: tp, tolerance: Number($('#tol').value), coach: $('#coach').checked, voice: $('#voice')?.checked ?? s.voice,
      airpods: $('#airpods')?.checked ?? s.airpods, announceKm: $('#annkm').checked, announceMin: Number($('#annmin').value),
    };
    saveSettings(next);
    return next;
  };
  $('#target').addEventListener('change', (e) => {
    if (e.target.value && !parsePace(e.target.value)) e.target.setCustomValidity('Use min:sec, like 5:30');
    else e.target.setCustomValidity('');
    e.target.reportValidity();
  });
  $('#go').onclick = () => startRun(main, collect());
  $('#recover')?.addEventListener('click', async () => {
    const r = JSON.parse(localStorage.getItem(ACTIVE_KEY));
    localStorage.removeItem(ACTIVE_KEY);
    await saveRun(r);
  });
  $('#discard')?.addEventListener('click', () => { localStorage.removeItem(ACTIVE_KEY); renderSetup(main, false); });

  if (autostart && isNative) return void startRun(main, loadSettings());
  if (autostart) {
    // iOS needs one tap before the page may speak or play audio.
    const o = document.createElement('div');
    o.className = 'tap-overlay';
    o.innerHTML = `<div><div class="big">Tap to start</div><div class="muted">${s.targetPace ? `Target ${formatPace(s.targetPace)} /km` : 'No target pace set'}</div></div>`;
    o.onclick = () => { o.remove(); startRun(main, loadSettings()); };
    document.body.appendChild(o);
    onLeave(() => o.remove());
  }
}

// ------------------------------------------------------------------ running

const now = () => Date.now();
const speakQueue = () => { if (session && !isNative) for (const x of session.engine.speech()) speak(x.text, { interrupt: x.interrupt }); };

async function startRun(main, settings) {
  unlockSpeech(); // inside the tap
  autoConnect();
  const engine = isNative ? new NativeEngine() : new Engine();
  session = { engine, settings, watchId: null, timers: [], listener: null, remote: null, heard: '', voiceState: settings.voice ? 'starting' : 'off', hiddenAt: 0 };
  const args = { kind: 'run', now: now(), meta: { name: 'Run', sport: 'run' }, settings };
  if (isNative) {
    const st = await engine.start(args);
    session.geoDenied = Boolean(st.denied);
    attach(main);
    return;
  }
  engine.start(args);
  if (!('geolocation' in navigator)) speak('This browser has no GPS access.');
  else session.watchId = navigator.geolocation.watchPosition(onFix, onGeoError, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  keepAwake(true);
  if (settings.voice && recognitionSupported()) {
    session.listener = new Listener(onPhrase, (state) => { session && (session.voiceState = state); paint(); });
    session.listener.start();
  }
  if (settings.airpods) {
    session.remote = new AirPodsRemote({ onPress: () => command('status'), onDouble: () => command('pace'), onTriple: () => command('toggle') });
    session.remote.start('Run in progress').then((ok) => { session && (session.remoteOk = ok); paint(); });
  }
  session.offBeat = onBeat(() => { const bpm = liveBpm(); if (session && bpm) session.engine.beat({ bpm, t: now() }); });
  session.timers.push(setInterval(tick, 1000), setInterval(share, 10_000));
  document.addEventListener('visibilitychange', onVisibility);
  speakQueue();
  attach(main);
}

/** Shows the run in progress. In the iPhone app this also happens when the page was reloaded mid-run. */
function attach(main) {
  watchSynced(true, session.engine.state({ now: now() }).startedAt ?? now());
  if (isNative) {
    session.engine.onchange = (s) => { if (!session) return; session.heard = s.heard; paint(); };
    session.offFinished = onNative('finished', finishedByVoice);
    const back = async () => { if (document.visibilityState === 'visible' && session && !(await session.engine.refresh()).active) finishedByVoice(); };
    document.addEventListener('visibilitychange', back);
    session.offBeat = () => document.removeEventListener('visibilitychange', back);
  }
  renderLive(main);
}

function renderLive(main) {
  document.body.classList.add('running');
  main.innerHTML = `
    <div class="run-wrap">
      <div class="run-live">
        <div class="label">Pace /km</div>
        <div class="run-pace num" id="pace">–:––</div>
        <div><span class="pace-status" id="pstatus">Waiting for GPS</span></div>
        <div id="bandbox"></div>
        <div class="run-stats four">
          <div><b class="num" id="bpm">–</b><span id="bpmsub">heart rate</span></div>
          <div><b class="num" id="dist">0.00</b><span>km</span></div>
          <div><b class="num" id="time">0:00</b><span>time</span></div>
          <div><b class="num" id="avg">–:––</b><span>avg /km</span></div>
          <div><b class="num" id="rsteps">–</b><span id="rnote">steps</span></div>
          <div><b class="num" id="rkcal">–</b><span id="rkn">kcal</span></div>
        </div>
        <div class="run-heard" id="heard" aria-live="polite"></div>
        <div class="run-indicators" id="ind"></div>
      </div>
      <div class="run-controls">
        <button class="btn" id="pause">Pause</button>
        <button class="btn" id="say">Say pace</button>
        <button class="btn danger hold" id="finish">Hold to finish</button>
      </div>
    </div>`;
  $('#pause').onclick = () => command('toggle');
  $('#say').onclick = () => command('status');
  const fin = $('#finish');
  let holdTimer = null;
  const cancel = () => { clearTimeout(holdTimer); fin.classList.remove('holding'); };
  fin.addEventListener('pointerdown', () => { fin.classList.add('holding'); holdTimer = setTimeout(() => { cancel(); finishRun(); }, 800); });
  fin.addEventListener('pointerup', cancel);
  fin.addEventListener('pointerleave', cancel);
  fin.addEventListener('contextmenu', (e) => e.preventDefault());
  session.dark?.stop();
  // The iPhone app keeps going with the phone locked, so it needs no pocket screen.
  if (!isNative) session.dark = pocket(() => { const t = session.engine.state({ now: now() }); return [`${t.text.pace} /km`, [`${t.text.km} km`, t.text.time, t.bpm ? `${t.bpm} bpm` : ''].filter(Boolean).join(' · ')]; });
  // Leaving the Run tab keeps the run going; coming back re-renders this screen.
  onLeave(() => { session?.dark?.stop(); document.body.classList.remove('running'); });
  paint();
}

function onFix(pos) {
  if (!session) return;
  const { latitude: lat, longitude: lon, accuracy } = pos.coords;
  session.engine.fix({ lat, lon, accuracy, t: pos.timestamp || now() });
  speakQueue();
}

function onGeoError(err) {
  if (!session || err.code !== err.PERMISSION_DENIED) return;
  speak('Location permission is off, so I cannot measure pace.');
  session.geoDenied = true;
  paint();
}

function onPhrase(alternatives) {
  if (!session) return;
  for (const a of alternatives) {
    const c = parseCommand(a);
    if (!c) continue;
    session.heard = a;
    return void command(c.cmd, c.value);
  }
}

async function command(cmd, value) {
  if (!session) return;
  const r = await session.engine.command({ cmd, value, now: now() });
  if (cmd === 'target') saveSettings({ ...loadSettings(), targetPace: value });
  speakQueue();
  if (r.finish) return void finishRun();
  paint();
}

function tick() {
  if (!session) return;
  session.engine.tick({ now: now() });
  speakQueue();
  paint();
}

/** Live numbers for the Siri Shortcut, and a copy on the phone in case the page dies. */
function share() {
  if (!session) return;
  const s = session.engine.state({ now: now() });
  api('/api/live', { method: 'POST', body: JSON.stringify({ running: true, paused: s.state === 'paused', distanceM: s.distanceM, movingS: s.movingS, paceSecPerKm: s.pace, avgPaceSecPerKm: s.avgPace, targetPace: s.target, tolerance: s.tolerance }) }).catch(() => {});
  localStorage.setItem(ACTIVE_KEY, JSON.stringify(session.engine.result({ now: now() })));
}

function onVisibility() {
  if (!session) return;
  if (document.visibilityState === 'hidden') { session.hiddenAt = now(); return; }
  keepAwake(true); // the wake lock is dropped when the page is hidden
  session.listener?.kick();
  if (session.hiddenAt && now() - session.hiddenAt > 20_000) speak('Welcome back. GPS was paused while the screen was off.');
  session.hiddenAt = 0;
}

function paint() {
  if (!session || !$('#pace')) return;
  const s = session.engine.state({ now: now() });
  if (!s.text) return;
  const { pace } = s;
  $('#pace').textContent = s.text.pace;
  $('#dist').textContent = s.text.km;
  $('#time').textContent = s.text.time;
  $('#avg').textContent = s.text.avg;
  $('#pause').textContent = s.state === 'paused' ? 'Resume' : 'Pause';

  const m = movement(s.steps);
  $('#rsteps').textContent = m.steps ? m.steps.toLocaleString('en-GB') : '–';
  $('#rnote').textContent = m.note;
  $('#rkcal').textContent = m.kcal || '–';
  $('#rkn').textContent = m.kcal ? `kcal at ${m.at}` : 'kcal, after sync';
  const bpm = s.bpm;
  $('#bpm').textContent = bpm ?? heart.synced?.bpm ?? '–';
  $('#bpmsub').textContent = bpm || !heart.synced ? 'heart rate' : `bpm, ${Math.round((now() - heart.synced.at) / 60_000)} min ago`;
  const ps = $('#pstatus');
  ps.className = `pace-status ${s.paceStatus ?? ''}`;
  ps.textContent = s.state === 'paused' ? 'Paused'
    : session.geoDenied ? 'Location is off'
      : !s.hasFix ? 'Waiting for GPS'
        : !pace ? 'Measuring…'
          : { slow: 'Speed up', fast: 'Slow down', ok: 'On pace' }[s.paceStatus] ?? 'No target';

  const { target } = s;
  const bb = $('#bandbox');
  if (target) {
    const lo = target - 60;
    const hi = target + 60;
    const pos = (v) => `${Math.min(100, Math.max(0, ((v - lo) / (hi - lo)) * 100))}%`;
    const tol = s.tolerance;
    bb.innerHTML = `<div class="band" aria-hidden="true"><div class="zone" style="left:${pos(target - tol)};right:calc(100% - ${pos(target + tol)})"></div>${pace ? `<div class="marker" style="left:${pos(pace)}"></div>` : ''}</div>
      <div class="band-labels"><span>faster</span><span>target ${formatPace(target)}</span><span>slower</span></div>`;
  } else bb.innerHTML = '';

  const acc = s.accuracy;
  const ind = [];
  ind.push(`<span class="badge ${acc != null && acc <= 20 ? 'ok' : acc != null && acc <= 40 ? 'off' : 'err'}">GPS ${acc != null ? `±${Math.round(acc)} m` : '…'}</span>`);
  if (session.listener) ind.push(`<span class="badge ${session.voiceState === 'listening' ? 'ok' : 'off'}">voice ${esc(session.voiceState)}</span>`);
  if (session.remote) ind.push(`<span class="badge ${session.remoteOk ? 'ok' : 'off'}">AirPods ${session.remoteOk ? 'ready' : 'off'}</span>`);
  if (isNative && s.voice && s.voice !== 'off') ind.push(`<span class="badge ${s.voice === 'listening' ? 'ok' : 'off'}">${{ listening: 'listening', denied: 'microphone not allowed', unavailable: 'needs English dictation, use Hey Siri' }[s.voice]}</span>`);
  if (isNative) ind.push('<span class="badge ok">you can lock the phone</span>');
  else if (!isAwake()) ind.push('<span class="badge err">screen may lock</span>');
  if (s.muted) ind.push('<span class="badge off">coach quiet</span>');
  $('#ind').innerHTML = ind.join('');
  $('#heard').textContent = session.heard ? `Heard: “${session.heard}”` : '';
}

async function finishRun() {
  if (!session) return;
  const s = session;
  session = null;
  if (s.watchId != null) navigator.geolocation.clearWatch(s.watchId);
  s.timers.forEach(clearInterval);
  s.offBeat?.();
  s.offFinished?.();
  s.dark?.stop();
  disconnectHeart(); // stop using the band's battery
  watchSynced(false);
  s.listener?.stop();
  s.listener?.unsub?.();
  s.remote?.stop();
  document.removeEventListener('visibilitychange', onVisibility);
  keepAwake(false);
  const run = await s.engine.finish({ now: now() });
  if (isNative) s.engine.close();
  else {
    for (const x of s.engine.speech()) speak(x.text, { interrupt: x.interrupt });
    api('/api/live', { method: 'POST', body: JSON.stringify({ running: false, distanceM: run.distanceM, movingS: run.movingS }) }).catch(() => {});
  }
  localStorage.removeItem(ACTIVE_KEY);
  document.body.classList.remove('running');
  await saveRun(run);
}

/** "Finish run", "yes": the app has already closed the run and kept it. */
async function finishedByVoice() {
  if (!session) return;
  session.offBeat?.();
  session.offFinished?.();
  session.engine.close();
  session = null;
  watchSynced(false);
  document.body.classList.remove('running');
  await flushNative();
  navigate('/activity');
}

async function saveRun(run) {
  if (!run || run.distanceM < 10) { if (isNative && run) native('ack', { startedAt: run.startedAt }); navigate('/activity'); return; }
  try {
    const saved = await api('/api/runs', { method: 'POST', body: JSON.stringify(run) });
    if (isNative) await native('ack', { startedAt: run.startedAt });
    navigate(`/runs/${saved.id}`);
  } catch {
    // offline or Access session expired: keep it and retry next time the Run tab opens
    const pending = JSON.parse(localStorage.getItem(PENDING_KEY) || '[]');
    pending.push(run);
    localStorage.setItem(PENDING_KEY, JSON.stringify(pending));
    $('#main').innerHTML = '<div class="banner"><span class="dot"></span><div>The run is saved on this phone and will upload next time you open the Run tab.</div></div>';
  }
}

async function flushPending() {
  if (isNative) await flushNative();
  const pending = JSON.parse(localStorage.getItem(PENDING_KEY) || '[]');
  if (!pending.length) return;
  const left = [];
  for (const r of pending) {
    try { await api('/api/runs', { method: 'POST', body: JSON.stringify(r) }); } catch { left.push(r); }
  }
  localStorage.setItem(PENDING_KEY, JSON.stringify(left));
}

/** Runs the iPhone app finished but could not hand over, for example without signal. */
export async function flushNative() {
  for (const r of await native('pending')) {
    try {
      if (r.kind === 'run' && r.distanceM >= 10) await api('/api/runs', { method: 'POST', body: JSON.stringify(r) });
      await native('ack', { startedAt: r.startedAt });
    } catch { /* next time */ }
  }
}
