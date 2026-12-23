// Heart rate during an activity. First choice: straight from the band over Bluetooth, about once a
// second (standard Heart Rate service). Otherwise the newest value Google has, shown with its age.
import { api } from './app.js';
import { isNative, native, onNative } from './native.js';

export const bluetoothSupported = () => isNative || Boolean(navigator.bluetooth?.requestDevice);

/** Heart Rate Measurement characteristic: flags, then 8 or 16 bit bpm. */
export function parseHeartRate(view) {
  const wide = view.getUint8(0) & 1;
  if (view.byteLength < (wide ? 3 : 2)) return null;
  const bpm = wide ? view.getUint16(1, true) : view.getUint8(1);
  return bpm >= 25 && bpm <= 250 ? bpm : null;
}

export const heart = { state: 'off', bpm: null, at: 0, synced: null, error: '', found: [] };
const subs = new Set();
export function onBeat(fn) { subs.add(fn); return () => subs.delete(fn); }
const tell = () => subs.forEach((fn) => fn(heart));

// In the iPhone app the band is handled natively and reports here.
// `found` lists bands nearby the first time, so nobody connects to a stranger's.
onNative('heart', (h) => { Object.assign(heart, h, { at: h.bpm ? Date.now() : heart.at }); tell(); });

let device = null;
let wanted = false;
let retry = null;
const USED = 'heart:used'; // the band was connected on this phone before
export const usedBefore = () => localStorage.getItem(USED) === '1';

function onValue(e) {
  const bpm = parseHeartRate(e.target.value);
  if (!bpm) return;
  Object.assign(heart, { state: 'live', bpm, at: Date.now(), error: '' });
  tell();
}

async function link() {
  const server = await device.gatt.connect();
  const ch = await (await server.getPrimaryService('heart_rate')).getCharacteristic('heart_rate_measurement');
  ch.removeEventListener('characteristicvaluechanged', onValue);
  ch.addEventListener('characteristicvaluechanged', onValue);
  await ch.startNotifications();
}
/** A connection that hangs counts as failed, so the next try can start. */
const open = () => Promise.race([link(), new Promise((_, no) => setTimeout(() => no(new Error('The band did not answer')), 15_000))]);

// Some browsers never report a lost connection. Silence for 12 seconds means it is gone.
setInterval(() => {
  if (!wanted || heart.state !== 'live' || Date.now() - heart.at < 12_000) return;
  try { device?.gatt?.disconnect(); } catch { /* already gone */ }
  reconnect(500);
}, 4000);

function reconnect(wait = 2000) {
  clearTimeout(retry);
  if (!wanted) return;
  heart.state = 'lost';
  tell();
  retry = setTimeout(() => open().catch(() => reconnect(Math.min(30_000, wait * 1.7))), wait);
}

/** Call from a tap. Opens the browser's device picker. */
export async function connectHeart(id = null) {
  if (isNative) { await native('heart.connect', { id }); return true; }
  if (!bluetoothSupported()) return false;
  heart.error = '';
  try {
    device = await navigator.bluetooth.requestDevice({ filters: [{ services: ['heart_rate'] }, { namePrefix: 'Fitbit' }], optionalServices: ['heart_rate'] });
    wanted = true;
    heart.state = 'connecting';
    tell();
    device.addEventListener('gattserverdisconnected', () => reconnect());
    await open();
    localStorage.setItem(USED, '1');
    return true;
  } catch (e) {
    wanted = false;
    localStorage.removeItem(USED); // do not ask again at every start
    heart.state = 'off';
    heart.error = e?.name === 'NotFoundError' ? 'No band chosen. Turn on Share heart rate in the Google Health app first.' : `Could not connect: ${e?.message ?? e}`;
    tell();
    return false;
  }
}

export function disconnectHeart() {
  if (isNative) return void native('heart.disconnect');
  wanted = false;
  clearTimeout(retry);
  try { device?.gatt?.disconnect(); } catch { /* already gone */ }
  Object.assign(heart, { state: 'off', bpm: null, at: 0 });
  tell();
}

/** Call from the tap that starts a session. Connects by itself if the band was used here before.
 * The iPhone app does this on its own at every start. */
export function autoConnect() { if (isNative) return; if (heart.state === 'off' && usedBefore()) connectHeart(); }

/** Bluetooth value if it is fresh, else null. */
export const liveBpm = () => (heart.bpm && Date.now() - heart.at < 10_000 ? heart.bpm : null);

let poll = null;
let movePoll = null;
let moved = null;
/** Steps and calories since the start. The phone counts steps at once if it is carried; the band catches up when it syncs. */
export function movement(phoneSteps) {
  const band = moved?.steps ?? 0;
  const phone = phoneSteps ?? 0;
  const at = moved?.syncedTo ? new Date(moved.syncedTo).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '';
  return { steps: Math.max(band, phone) || null, note: phone >= band && phone ? 'steps, live' : band ? `steps at ${at}` : 'steps, after sync', kcal: moved?.kcal ?? null, at };
}
/** While an activity runs without Bluetooth, ask Google for its newest value. */
export function watchSynced(on, from = null) {
  clearInterval(poll);
  clearInterval(movePoll);
  poll = movePoll = null;
  moved = null;
  if (!on) return;
  if (from) {
    // Steps cannot be read over Bluetooth. The band hands them to Google now and then, so ask for the newest.
    const move = async () => {
      if (document.visibilityState !== 'visible') return;
      try { moved = await api(`/api/band/since?from=${Math.round(from)}`); } catch { /* offline */ }
    };
    move();
    movePoll = setInterval(move, 60_000);
  }
  const get = async () => {
    if (liveBpm() || document.visibilityState !== 'visible') return;
    try { heart.synced = (await api('/api/heart/latest')).heart; tell(); } catch { /* offline */ }
  };
  get();
  poll = setInterval(get, 30_000);
}
