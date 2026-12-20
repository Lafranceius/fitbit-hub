// The run screen: GPS pace, spoken coaching through AirPods, voice commands, AirPods buttons.
import { $, api, esc, navigate, onLeave } from './app.js';
import { Coach, RunTracker, formatDuration, formatPace, parseCommand, parsePace, spokenDuration, spokenKm, spokenPace, splitSentence, statusSentence } from './tracker.js';
import { AirPodsRemote, Listener, keepAwake, recognitionSupported, speak, speechSupported, unlockSpeech } from './voice.js';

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
  if (session && session.tracker.state !== 'finished') { renderLive(main); return; }
  await flushPending();
  renderSetup(main, params.get('start') === '1');
}

// ------------------------------------------------------------------ setup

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
        <div class="switch"><span>Voice commands${recognitionSupported() ? '' : ' <span class="muted small">(not supported in this browser)</span>'}</span><input type="checkbox" id="voice" ${s.voice && recognitionSupported() ? 'checked' : ''} ${recognitionSupported() ? '' : 'disabled'}></div>
        <div class="switch"><span>AirPods presses tell me my pace</span><input type="checkbox" id="airpods" ${s.airpods ? 'checked' : ''}></div>
      </section>
      <button class="btn primary block" id="go" style="min-height:64px;font-size:1.15rem">Start run</button>
      <section class="card help" style="margin-top:.9rem">
        <h2 style="margin-bottom:.4rem">While running</h2>
        <ul class="small">
          <li>Say <b>"pace"</b>, <b>"how am I doing"</b>, <b>"distance"</b>, <b>"time"</b>, <b>"average"</b>.</li>
          <li>Say <b>"target five thirty"</b> to change the target, <b>"no target"</b> to clear it.</li>
          <li>Say <b>"pause"</b>, <b>"resume"</b>, <b>"be quiet"</b>, <b>"coach on"</b>, <b>"finish run"</b> (then <b>"yes"</b>).</li>
          <li>AirPods: press once for full status, twice for pace, three times to pause or resume.</li>
          <li>Keep the screen on (the app holds it awake). Locking the phone pauses GPS in the browser.</li>
          <li>Live pace comes from the phone's GPS. Google's API has no live Fitbit data, so heart rate is added to the run after your tracker syncs.</li>
        </ul>
      </section>
    </div>`;

  const collect = () => {
    const tp = parsePace($('#target').value);
    const next = {
      targetPace: tp, tolerance: Number($('#tol').value), coach: $('#coach').checked, voice: $('#voice').checked,
      airpods: $('#airpods').checked, announceKm: $('#annkm').checked, announceMin: Number($('#annmin').value),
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

function startRun(main, settings) {
  unlockSpeech(); // inside the tap
  const now = Date.now();
  const tracker = new RunTracker();
  tracker.start(now);
  session = {
    tracker,
    settings,
    coach: new Coach({ targetPace: settings.targetPace, tolerance: settings.tolerance }),
    muted: !settings.coach,
    pendingFinish: 0,
    lastAnnounceMin: 0,
    lastFixAt: 0,
    watchId: null,
    timers: [],
    listener: null,
    remote: null,
    heard: '',
    voiceState: settings.voice ? 'starting' : 'off',
    hiddenAt: 0,
  };

  if (!('geolocation' in navigator)) {
    speak('This browser has no GPS access.');
  } else {
    session.watchId = navigator.geolocation.watchPosition(onFix, onGeoError, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  }
  keepAwake(true);

  if (settings.voice && recognitionSupported()) {
    session.listener = new Listener(onPhrase, (state) => { session && (session.voiceState = state); paint(); });
    session.listener.start();
  }
  if (settings.airpods) {
    session.remote = new AirPodsRemote({
      onPress: () => say(statusNow(), true),
      onDouble: () => say(paceNow(), true),
      onTriple: () => togglePause(),
    });
    session.remote.start('Run in progress').then((ok) => { session && (session.remoteOk = ok); paint(); });
  }

  session.timers.push(setInterval(paint, 1000));
  session.timers.push(setInterval(tick10, 10_000));
  document.addEventListener('visibilitychange', onVisibility);

  const t = settings.targetPace ? ` Target ${spokenPace(settings.targetPace)}.` : '';
  say(`Run started.${t} Waiting for GPS.`);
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
        <div class="run-stats">
          <div><b class="num" id="dist">0.00</b><span>km</span></div>
          <div><b class="num" id="time">0:00</b><span>time</span></div>
          <div><b class="num" id="avg">–:––</b><span>avg /km</span></div>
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
  $('#pause').onclick = togglePause;
  $('#say').onclick = () => say(statusNow(), true);
  const fin = $('#finish');
  let holdTimer = null;
  const cancel = () => { clearTimeout(holdTimer); fin.classList.remove('holding'); };
  fin.addEventListener('pointerdown', () => { fin.classList.add('holding'); holdTimer = setTimeout(() => { cancel(); finishRun(); }, 800); });
  fin.addEventListener('pointerup', cancel);
  fin.addEventListener('pointerleave', cancel);
  fin.addEventListener('contextmenu', (e) => e.preventDefault());
  // Leaving the Run tab keeps the run going; coming back re-renders this screen.
  onLeave(() => document.body.classList.remove('running'));
  paint();
}

function onFix(pos) {
  if (!session) return;
  const { latitude: lat, longitude: lon, accuracy } = pos.coords;
  const t = pos.timestamp || Date.now();
  const firstGood = !session.lastFixAt && accuracy <= 30;
  const res = session.tracker.addFix({ lat, lon, accuracy, t });
  if (res.accepted) session.lastFixAt = t;
  if (firstGood) say('GPS ready.');
  if (res.split && session.settings.announceKm) say(splitSentence(res.split, session.tracker.avgPace(Date.now())));
}

function onGeoError(err) {
  if (!session) return;
  if (err.code === err.PERMISSION_DENIED) {
    say('Location permission is off, so I cannot measure pace.');
    session.geoDenied = true;
    paint();
  }
}

function paceNow() {
  const p = session.tracker.rollingPace(Date.now());
  if (!p) return session.tracker.state === 'paused' ? 'Paused.' : 'No pace yet.';
  const st = session.coach.status(p);
  const tail = st === 'slow' ? ' A bit slow.' : st === 'fast' ? ' A bit fast.' : st === 'ok' ? ' On target.' : '';
  return `Pace ${spokenPace(p)}.${tail}`;
}

function statusNow() {
  const now = Date.now();
  const tr = session.tracker;
  return statusSentence({
    pace: tr.rollingPace(now), avgPace: tr.avgPace(now), distanceM: tr.distanceM, movingS: tr.movingS(now),
    targetPace: session.coach.targetPace, tolerance: session.coach.tolerance, paused: tr.state === 'paused',
  });
}

function say(text, interrupt = false) {
  if (!speechSupported()) return;
  speak(text, { interrupt });
}

function onPhrase(alternatives) {
  if (!session) return;
  let cmd = null;
  for (const a of alternatives) { cmd = parseCommand(a); if (cmd) { session.heard = a; break; } }
  if (!cmd) return;
  paint();
  const tr = session.tracker;
  const now = Date.now();
  switch (cmd.cmd) {
    case 'pace': return say(paceNow(), true);
    case 'status': return say(statusNow(), true);
    case 'distance': return say(`${spokenKm(tr.distanceM)}.`, true);
    case 'time': return say(`${spokenDuration(tr.movingS(now))}.`, true);
    case 'average': { const a = tr.avgPace(now); return say(a ? `Average ${spokenPace(a)}.` : 'Not enough distance yet.', true); }
    case 'heart': return say('Live heart rate is not available from Fitbit. Check your tracker. It is added to this run after it syncs.', true);
    case 'pause': if (tr.state === 'running') togglePause(); return;
    case 'resume': if (tr.state === 'paused') togglePause(); return;
    case 'target':
      session.coach.targetPace = cmd.value;
      session.settings.targetPace = cmd.value;
      saveSettings({ ...loadSettings(), targetPace: cmd.value });
      return say(`Target set to ${spokenPace(cmd.value)}.`, true);
    case 'clear-target':
      session.coach.targetPace = null;
      return say('Target cleared.', true);
    case 'mute': session.muted = true; return say('Coach is quiet. Ask me anything still.', true);
    case 'unmute': session.muted = false; return say('Coach is on.', true);
    case 'finish':
      session.pendingFinish = now;
      return say('Finish the run? Say yes.', true);
    case 'confirm':
      if (now - session.pendingFinish < 12_000) finishRun();
      return;
    default: return;
  }
}

function togglePause() {
  const tr = session.tracker;
  const now = Date.now();
  if (tr.state === 'running') { tr.pause(now); say('Paused.', true); }
  else if (tr.state === 'paused') { tr.resume(now); say('Resumed.', true); }
  paint();
}

function tick10() {
  if (!session) return;
  const now = Date.now();
  const tr = session.tracker;
  const pace = tr.rollingPace(now);
  if (tr.state === 'running' && !session.muted) {
    const cue = session.coach.evaluate({ pace, movingS: tr.movingS(now), now });
    if (cue) say(cue.text);
    const every = session.settings.announceMin;
    if (every) {
      const mins = Math.floor(tr.movingS(now) / 60);
      if (mins >= session.lastAnnounceMin + every && mins % every === 0) { session.lastAnnounceMin = mins; say(statusNow()); }
    }
  }
  if (tr.state === 'running' && session.lastFixAt && now - session.lastFixAt > 45_000 && !session.gpsWarned) {
    session.gpsWarned = true;
    say('GPS signal lost.');
  }
  if (session.lastFixAt && now - session.lastFixAt < 15_000) session.gpsWarned = false;

  // live state for the Siri Shortcut, and a local snapshot in case the page dies
  api('/api/live', {
    method: 'POST',
    body: JSON.stringify({ running: true, paused: tr.state === 'paused', distanceM: tr.distanceM, movingS: tr.movingS(now), paceSecPerKm: pace, avgPaceSecPerKm: tr.avgPace(now), targetPace: session.coach.targetPace, tolerance: session.coach.tolerance }),
  }).catch(() => {});
  localStorage.setItem(ACTIVE_KEY, JSON.stringify({ ...tr.summary(now), targetPace: session.coach.targetPace }));
}

function onVisibility() {
  if (!session) return;
  if (document.visibilityState === 'hidden') { session.hiddenAt = Date.now(); return; }
  keepAwake(true); // the wake lock is dropped when the page is hidden
  session.listener?.kick();
  if (session.hiddenAt && Date.now() - session.hiddenAt > 20_000) say('Welcome back. GPS was paused while the screen was off.');
  session.hiddenAt = 0;
}

function paint() {
  if (!session || !$('#pace')) return;
  const now = Date.now();
  const tr = session.tracker;
  const pace = tr.rollingPace(now);
  $('#pace').textContent = formatPace(pace);
  $('#dist').textContent = (tr.distanceM / 1000).toFixed(2);
  $('#time').textContent = formatDuration(tr.movingS(now));
  $('#avg').textContent = formatPace(tr.avgPace(now));
  $('#pause').textContent = tr.state === 'paused' ? 'Resume' : 'Pause';

  const ps = $('#pstatus');
  const st = session.coach.status(pace);
  ps.className = `pace-status ${st ?? ''}`;
  ps.textContent = tr.state === 'paused' ? 'Paused'
    : session.geoDenied ? 'Location is off'
      : !session.lastFixAt ? 'Waiting for GPS'
        : !pace ? 'Measuring…'
          : st === 'slow' ? 'Speed up' : st === 'fast' ? 'Slow down' : st === 'ok' ? 'On pace' : 'No target';

  const target = session.coach.targetPace;
  const bb = $('#bandbox');
  if (target) {
    const lo = target - 60;
    const hi = target + 60;
    const pos = (v) => `${Math.min(100, Math.max(0, ((v - lo) / (hi - lo)) * 100))}%`;
    const tol = session.coach.tolerance;
    bb.innerHTML = `<div class="band" aria-hidden="true"><div class="zone" style="left:${pos(target - tol)};right:calc(100% - ${pos(target + tol)})"></div>${pace ? `<div class="marker" style="left:${pos(pace)}"></div>` : ''}</div>
      <div class="band-labels"><span>faster</span><span>target ${formatPace(target)}</span><span>slower</span></div>`;
  } else bb.innerHTML = '';

  const acc = tr.lastAccuracy;
  const ind = [];
  ind.push(`<span class="badge ${acc != null && acc <= 20 ? 'ok' : acc != null && acc <= 40 ? 'off' : 'err'}">GPS ${acc != null ? `±${Math.round(acc)} m` : '…'}</span>`);
  if (session.listener) ind.push(`<span class="badge ${session.voiceState === 'listening' ? 'ok' : 'off'}">voice ${esc(session.voiceState)}</span>`);
  if (session.remote) ind.push(`<span class="badge ${session.remoteOk ? 'ok' : 'off'}">AirPods ${session.remoteOk ? 'ready' : 'off'}</span>`);
  if (session.muted) ind.push('<span class="badge off">coach quiet</span>');
  $('#ind').innerHTML = ind.join('');
  $('#heard').textContent = session.heard ? `Heard: “${session.heard}”` : '';
}

async function finishRun() {
  if (!session) return;
  const s = session;
  const now = Date.now();
  s.tracker.finish(now);
  if (s.watchId != null) navigator.geolocation.clearWatch(s.watchId);
  s.timers.forEach(clearInterval);
  s.listener?.stop();
  s.listener?.unsub?.();
  s.remote?.stop();
  document.removeEventListener('visibilitychange', onVisibility);
  keepAwake(false);
  const sum = s.tracker.summary(now);
  const avg = s.tracker.avgPace(now);
  say(`Run finished. ${spokenKm(sum.distanceM)} in ${spokenDuration(sum.movingS)}.${avg ? ` Average ${spokenPace(avg)}.` : ''}`, true);
  api('/api/live', { method: 'POST', body: JSON.stringify({ running: false, distanceM: sum.distanceM, movingS: sum.movingS }) }).catch(() => {});
  session = null;
  localStorage.removeItem(ACTIVE_KEY);
  document.body.classList.remove('running');
  await saveRun({ ...sum, targetPace: s.coach.targetPace });
}

async function saveRun(run) {
  if (!run || run.distanceM < 10) { navigate('/activity'); return; }
  try {
    const saved = await api('/api/runs', { method: 'POST', body: JSON.stringify(run) });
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
  const pending = JSON.parse(localStorage.getItem(PENDING_KEY) || '[]');
  if (!pending.length) return;
  const left = [];
  for (const r of pending) {
    try { await api('/api/runs', { method: 'POST', body: JSON.stringify(r) }); } catch { left.push(r); }
  }
  localStorage.setItem(PENDING_KEY, JSON.stringify(left));
}
