// Browser audio plumbing for the run coach:
//  - speak(): speech synthesis (plays through AirPods like any audio)
//  - Listener: continuous speech recognition (where the browser has it)
//  - AirPodsRemote: AirPods / headphone button presses via the Media Session API
//  - wake lock: keeps the screen (and so GPS + JS) alive during a run
//
// iOS rules worth knowing: audio and speech must be unlocked by a tap, and a locked phone
// suspends the page (no GPS, no speech). So a run keeps the screen on with a wake lock.

let voicePref = null;
const listeners = new Set();
let speaking = 0;

export const speechSupported = () => 'speechSynthesis' in window;

function pickVoice(lang = 'en') {
  const voices = speechSynthesis.getVoices();
  if (voicePref) {
    const v = voices.find((x) => x.voiceURI === voicePref);
    if (v) return v;
  }
  return voices.find((v) => v.lang.startsWith(lang) && /premium|enhanced|siri/i.test(v.name))
    ?? voices.find((v) => v.lang === 'en-US' && v.localService)
    ?? voices.find((v) => v.lang.startsWith(lang))
    ?? null;
}

export function setVoice(uri) { voicePref = uri || null; }
export function listVoices() { return speechSupported() ? speechSynthesis.getVoices().filter((v) => v.lang.startsWith('en')) : []; }
export function onSpeaking(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export const isSpeaking = () => speaking > 0;

/** Speaks text. Returns a promise that resolves when done (or after a timeout). */
export function speak(text, { interrupt = false, rate = 1.05 } = {}) {
  if (!speechSupported() || !text) return Promise.resolve();
  if (interrupt) speechSynthesis.cancel();
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(text);
    const v = pickVoice();
    if (v) u.voice = v;
    u.lang = v?.lang ?? 'en-US';
    u.rate = rate;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      speaking = Math.max(0, speaking - 1);
      listeners.forEach((fn) => fn(speaking > 0));
      resolve();
    };
    u.onend = finish;
    u.onerror = finish;
    speaking++;
    listeners.forEach((fn) => fn(true));
    speechSynthesis.speak(u);
    setTimeout(finish, 3000 + text.length * 120); // Safari sometimes never fires onend
  });
}

/** Must run inside a tap handler on iOS: unlocks speech for later timer-driven announcements. */
export function unlockSpeech() {
  if (!speechSupported()) return;
  const u = new SpeechSynthesisUtterance(' ');
  u.volume = 0;
  speechSynthesis.speak(u);
}

// ------------------------------------------------------------------ recognition

export const recognitionSupported = () => Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);

export class Listener {
  constructor(onPhrase, onState = () => {}) {
    this.onPhrase = onPhrase;
    this.onState = onState;
    this.active = false;
    this.rec = null;
    this.restartTimer = null;
    this.unsub = onSpeaking((busy) => (busy ? this.suspend() : this.kick()));
  }

  start() {
    if (!recognitionSupported()) { this.onState('unsupported'); return false; }
    this.active = true;
    this.kick();
    return true;
  }

  stop() {
    this.active = false;
    clearTimeout(this.restartTimer);
    try { this.rec?.abort(); } catch { /* already stopped */ }
    this.rec = null;
    this.onState('off');
  }

  suspend() {
    // Don't let the coach's own voice be heard as a command.
    try { this.rec?.abort(); } catch { /* ignore */ }
    this.rec = null;
  }

  kick() {
    clearTimeout(this.restartTimer);
    if (!this.active || this.rec || isSpeaking()) return;
    const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
    const rec = new Rec();
    rec.lang = 'en-US';
    rec.continuous = true;
    rec.interimResults = false;
    rec.maxAlternatives = 3;
    rec.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (!e.results[i].isFinal) continue;
        const alts = Array.from(e.results[i]).map((a) => a.transcript);
        this.onPhrase(alts);
      }
    };
    rec.onstart = () => this.onState('listening');
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        this.active = false;
        this.onState('denied');
      }
    };
    rec.onend = () => {
      if (this.rec === rec) this.rec = null;
      if (this.active) this.restartTimer = setTimeout(() => this.kick(), 400);
      else this.onState('off');
    };
    this.rec = rec;
    try { rec.start(); } catch { this.rec = null; this.restartTimer = setTimeout(() => this.kick(), 1000); }
  }
}

// ------------------------------------------------------------------ AirPods / headphone buttons

/** A short, nearly silent WAV, looped so the page owns the media session. */
function silentWavUrl(seconds = 2, rateHz = 8000) {
  const n = seconds * rateHz;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rateHz, true); v.setUint32(28, rateHz * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, i % 2 ? 1 : -1, true); // inaudible, but not digital silence
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}

export class AirPodsRemote {
  /**
   * @param {{ onPress: () => void, onDouble: () => void, onTriple: () => void }} handlers
   *   single press = play/pause, double = next track, triple = previous track
   */
  constructor(handlers) {
    this.handlers = handlers;
    this.audio = null;
    this.supported = 'mediaSession' in navigator;
  }

  /** Call from a tap handler. */
  async start(title = 'Run coach') {
    if (!this.supported) return false;
    if (!this.audio) {
      this.audio = new Audio(silentWavUrl());
      this.audio.loop = true;
      this.audio.volume = 0.01;
      this.audio.setAttribute('playsinline', '');
    }
    try { await this.audio.play(); } catch { return false; }
    navigator.mediaSession.metadata = new MediaMetadata({ title, artist: 'Fitbit Hub', album: 'Press AirPods for your pace' });
    const keepPlaying = () => { this.audio?.play().catch(() => {}); navigator.mediaSession.playbackState = 'playing'; };
    const set = (action, fn) => { try { navigator.mediaSession.setActionHandler(action, fn); } catch { /* unsupported action */ } };
    set('play', () => { keepPlaying(); this.handlers.onPress(); });
    set('pause', () => { keepPlaying(); this.handlers.onPress(); });
    set('nexttrack', () => { keepPlaying(); this.handlers.onDouble(); });
    set('previoustrack', () => { keepPlaying(); this.handlers.onTriple(); });
    navigator.mediaSession.playbackState = 'playing';
    return true;
  }

  stop() {
    if (!this.supported) return;
    for (const a of ['play', 'pause', 'nexttrack', 'previoustrack']) { try { navigator.mediaSession.setActionHandler(a, null); } catch { /* ignore */ } }
    this.audio?.pause();
    navigator.mediaSession.playbackState = 'none';
  }
}

// ------------------------------------------------------------------ wake lock

let lock = null;
export async function keepAwake(on) {
  if (!('wakeLock' in navigator)) return false;
  try {
    if (on && !lock) {
      lock = await navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => { lock = null; });
    } else if (!on && lock) {
      await lock.release();
      lock = null;
    }
    return true;
  } catch {
    return false;
  }
}
export const isAwake = () => Boolean(lock);
