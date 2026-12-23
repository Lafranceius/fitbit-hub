// Pure run logic: GPS filtering, distance, splits, rolling pace, coaching decisions and voice
// command parsing. No DOM, no browser APIs, so it is unit-tested (test/tracker.test.ts).

const R = 6371008.8; // mean Earth radius, metres
const rad = (d) => (d * Math.PI) / 180;

/** Great-circle distance in metres. */
export function haversine(lat1, lon1, lat2, lon2) {
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** 330 -> "5:30" */
export function formatPace(sec) {
  if (sec == null || !Number.isFinite(sec) || sec <= 0) return '–:––';
  const t = Math.round(sec);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

/** 3725 -> "1:02:05", 605 -> "10:05" */
export function formatDuration(sec) {
  const t = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

/** Pace for speech: 330 -> "5 30", 305 -> "5 oh 5", 360 -> "6 flat". */
export function spokenPace(sec) {
  const t = Math.round(sec);
  const m = Math.floor(t / 60);
  const s = t % 60;
  if (s === 0) return `${m} flat`;
  return s < 10 ? `${m} oh ${s}` : `${m} ${s}`;
}

export function spokenDuration(sec) {
  const t = Math.round(sec);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  if (h) return `${h} hour${h > 1 ? 's' : ''} ${m} minute${m === 1 ? '' : 's'}`;
  if (m) return `${m} minute${m === 1 ? '' : 's'}${s ? ` ${s}` : ''}`;
  return `${s} seconds`;
}

export function spokenKm(m) {
  const km = m / 1000;
  return km < 1 ? `${Math.round(m / 10) * 10} meters` : `${km.toFixed(2).replace(/\.?0+$/, '')} kilometers`;
}

/** "5:30" | "530" | "5 30" -> 330 seconds per km; null if not a pace between 2:00 and 20:00. */
export function parsePace(text) {
  const m = /^\s*(\d{1,2})\s*[:. ]?\s*(\d{2})?\s*$/.exec(String(text ?? ''));
  if (!m) return null;
  const sec = Number(m[1]) * 60 + Number(m[2] ?? 0);
  return Number(m[2] ?? 0) < 60 && sec >= 120 && sec <= 1200 ? sec : null;
}

// ------------------------------------------------------------------ tracker

export class RunTracker {
  /**
   * @param {{ maxAccuracy?: number, maxSpeed?: number }} [opts]
   */
  constructor(opts = {}) {
    this.maxAccuracy = opts.maxAccuracy ?? 30; // metres; worse fixes are ignored
    this.maxSpeed = opts.maxSpeed ?? 10; // m/s; faster jumps are GPS glitches
    this.state = 'idle';
    this.startT = 0;
    this.endT = 0;
    this.pausedMs = 0;
    this.pauseStart = 0;
    this.distanceM = 0;
    this.anchor = null; // last accepted fix
    this.samples = []; // { t, d } cumulative distance at time t (for rolling pace)
    this.track = []; // [lat, lon, t]
    this.splits = []; // { km, seconds }
    this.lastSplitMoving = 0;
    this.lastFixT = 0;
    this.lastAccuracy = null;
  }

  start(t) {
    this.state = 'running';
    this.startT = t;
    this.samples = [{ t, d: 0 }];
  }

  pause(t) {
    if (this.state !== 'running') return;
    this.state = 'paused';
    this.pauseStart = t;
  }

  resume(t) {
    if (this.state !== 'paused') return;
    this.pausedMs += t - this.pauseStart;
    this.state = 'running';
    this.anchor = null; // don't count distance covered while paused
    this.samples.push({ t, d: this.distanceM });
  }

  finish(t) {
    if (this.state === 'paused') this.resume(t);
    if (this.state !== 'running') return;
    this.state = 'finished';
    this.endT = t;
  }

  /** Moving time in seconds at time t (excludes pauses). */
  movingS(t) {
    if (this.state === 'idle') return 0;
    const end = this.state === 'finished' ? this.endT : t;
    const paused = this.pausedMs + (this.state === 'paused' ? t - this.pauseStart : 0);
    return Math.max(0, (end - this.startT - paused) / 1000);
  }

  /**
   * Feed one GPS fix. Returns { accepted, split } where split is set when a kilometre was completed.
   * @param {{ lat: number, lon: number, accuracy?: number, t: number }} fix
   */
  addFix(fix) {
    this.lastAccuracy = fix.accuracy ?? null;
    if (this.state !== 'running') return { accepted: false, split: null };
    const acc = fix.accuracy ?? 0;
    // Accept a worse fix only if we have had nothing usable for 15 s.
    const limit = fix.t - this.lastFixT > 15000 ? Math.max(this.maxAccuracy, 50) : this.maxAccuracy;
    if (acc > limit) return { accepted: false, split: null };

    if (!this.anchor) {
      this.anchor = fix;
      this.lastFixT = fix.t;
      this.track.push([fix.lat, fix.lon, fix.t]);
      return { accepted: true, split: null };
    }
    const d = haversine(this.anchor.lat, this.anchor.lon, fix.lat, fix.lon);
    const dt = (fix.t - this.anchor.t) / 1000;
    if (dt <= 0) return { accepted: false, split: null };
    if (d / dt > this.maxSpeed) return { accepted: false, split: null }; // glitch
    // Jitter: wait until we have clearly moved further than the fix uncertainty.
    if (d < Math.max(3, Math.min(acc, 20) * 0.5)) {
      this.lastFixT = fix.t;
      return { accepted: false, split: null };
    }

    const before = this.distanceM;
    this.distanceM += d;
    let split = null;
    const kmBefore = Math.floor(before / 1000);
    const kmAfter = Math.floor(this.distanceM / 1000);
    if (kmAfter > kmBefore) {
      // Interpolate the moment the kilometre mark was crossed.
      const frac = (kmAfter * 1000 - before) / d;
      const tCross = this.anchor.t + frac * (fix.t - this.anchor.t);
      const moving = this.movingS(tCross);
      split = { km: kmAfter, seconds: Math.round((moving - this.lastSplitMoving) * 10) / 10 };
      this.lastSplitMoving = moving;
      this.splits.push(split);
    }
    this.anchor = fix;
    this.lastFixT = fix.t;
    this.samples.push({ t: fix.t, d: this.distanceM });
    if (this.samples.length > 2000) this.samples.splice(0, 1000);
    this.track.push([fix.lat, fix.lon, fix.t]);
    return { accepted: true, split };
  }

  /** Pace (s/km) over the last `windowS` seconds, using now as the end so stopping shows up. */
  rollingPace(t, windowS = 30) {
    if (this.state !== 'running') return null;
    const from = t - windowS * 1000;
    let start = this.samples[0];
    for (let i = this.samples.length - 1; i >= 0; i--) {
      if (this.samples[i].t <= from) { start = this.samples[i]; break; }
      start = this.samples[i];
    }
    if (!start) return null;
    const dd = this.distanceM - start.d;
    const dt = (t - Math.max(start.t, this.startT)) / 1000;
    if (dt < 8 || dd < 15) return null;
    const pace = dt / (dd / 1000);
    return pace > 1800 ? null : pace;
  }

  avgPace(t) {
    if (this.distanceM < 50) return null;
    return this.movingS(t) / (this.distanceM / 1000);
  }

  summary(t) {
    return {
      startedAt: this.startT,
      endedAt: this.state === 'finished' ? this.endT : t,
      distanceM: Math.round(this.distanceM * 10) / 10,
      movingS: Math.round(this.movingS(t)),
      splits: this.splits,
      track: this.track,
    };
  }
}

// ------------------------------------------------------------------ coach

export class Coach {
  /**
   * @param {{ targetPace?: number|null, tolerance?: number, warmupS?: number, cooldownS?: number, consecutive?: number }} [opts]
   */
  constructor(opts = {}) {
    this.targetPace = opts.targetPace ?? null;
    this.tolerance = opts.tolerance ?? 10;
    this.warmupS = opts.warmupS ?? 60;
    this.cooldownS = opts.cooldownS ?? 40;
    this.consecutive = opts.consecutive ?? 2;
    this.streakStatus = null;
    this.streak = 0;
    this.lastCueAt = -Infinity;
    this.correcting = false;
  }

  status(pace) {
    if (!this.targetPace || pace == null) return null;
    if (pace > this.targetPace + this.tolerance) return 'slow';
    if (pace < this.targetPace - this.tolerance) return 'fast';
    return 'ok';
  }

  /**
   * Call every ~10 s. Returns a cue to speak, or null.
   * @param {{ pace: number|null, movingS: number, now: number }} s
   */
  evaluate({ pace, movingS, now }) {
    const st = this.status(pace);
    if (!st || movingS < this.warmupS) return null;
    if (st === this.streakStatus) this.streak++;
    else { this.streakStatus = st; this.streak = 1; }

    if (st === 'ok') {
      if (this.correcting && this.streak >= this.consecutive) {
        this.correcting = false;
        this.lastCueAt = now;
        return { kind: 'ok', text: `Good. You're on pace, ${spokenPace(pace)}.` };
      }
      return null;
    }
    if (this.streak < this.consecutive || now - this.lastCueAt < this.cooldownS * 1000) return null;
    this.lastCueAt = now;
    this.correcting = true;
    const target = spokenPace(this.targetPace);
    return st === 'slow'
      ? { kind: 'faster', text: `Speed up. Pace ${spokenPace(pace)}, target ${target}.` }
      : { kind: 'slower', text: `Slow down. Pace ${spokenPace(pace)}, target ${target}.` };
  }
}

export function splitSentence(split, avgPace) {
  const avg = avgPace ? ` Average ${spokenPace(avgPace)}.` : '';
  return `Kilometer ${split.km}. Split ${spokenPace(split.seconds)}.${avg}`;
}

export function statusSentence({ pace, avgPace, distanceM, movingS, targetPace, tolerance, paused }) {
  const parts = [];
  if (paused) parts.push('Paused.');
  parts.push(pace ? `Pace ${spokenPace(pace)}.` : 'No pace yet.');
  parts.push(`${spokenKm(distanceM)}, ${spokenDuration(movingS)}.`);
  if (avgPace) parts.push(`Average ${spokenPace(avgPace)}.`);
  if (targetPace && pace) {
    const tol = tolerance ?? 10;
    if (pace > targetPace + tol) parts.push(`${Math.round(pace - targetPace)} seconds slower than target.`);
    else if (pace < targetPace - tol) parts.push(`${Math.round(targetPace - pace)} seconds faster than target.`);
    else parts.push('On target.');
  }
  return parts.join(' ');
}

// ------------------------------------------------------------------ voice commands

const ONES = { zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50 };

/** "target five thirty five" -> "target 5 35" */
export function wordsToDigits(text) {
  const out = [];
  const tokens = String(text).toLowerCase().replace(/-/g, ' ').split(/\s+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const w = tokens[i];
    if (w in TENS) {
      const next = tokens[i + 1];
      if (next && next in ONES && ONES[next] > 0 && ONES[next] < 10) { out.push(String(TENS[w] + ONES[next])); i++; }
      else out.push(String(TENS[w]));
    } else if (w === 'oh' || w === 'o') {
      const next = tokens[i + 1];
      const digit = next in ONES && ONES[next] > 0 && ONES[next] < 10 ? ONES[next] : /^[1-9]$/.test(next ?? '') ? Number(next) : null;
      if (/^\d+$/.test(out[out.length - 1] ?? '') && digit !== null) { out.push(`0${digit}`); i++; }
      else out.push(w);
    } else if (w in ONES) {
      out.push(String(ONES[w]));
    } else if (w === 'flat') {
      out.push('00');
    } else out.push(w);
  }
  return out.join(' ');
}

/**
 * Turns a recognised phrase into a command.
 * @returns {{ cmd: string, value?: number } | null}
 */
export function parseCommand(raw) {
  const text = wordsToDigits(String(raw ?? '').toLowerCase().replace(/[.,!?]/g, ' ').replace(/([a-z])(\d)/g, '$1 $2')).replace(/\s+/g, ' ').trim();
  if (!text) return null;

  // Speech recognition writes "five forty five" as 545.
  const joined = /\b(?:target|goal|set(?: my)? pace)\b(?: pace)?(?: to| at| of)?\s+(\d{1,2})([0-5]\d)\b/.exec(text);
  if (joined) {
    const sec = Number(joined[1]) * 60 + Number(joined[2]);
    if (sec >= 120 && sec <= 1200) return { cmd: 'target', value: sec };
  }
  const target = /\b(?:target|goal|set(?: my)? pace)\b(?: pace)?(?: to| at| of)?\s+(\d{1,2})(?:\s*(?::|minutes?|min)\s*(?:and\s*)?|\s+)?(\d{1,2})?/.exec(text);
  if (target) {
    const sec = Number(target[1]) * 60 + Number(target[2] ?? 0);
    if (sec >= 120 && sec <= 1200 && Number(target[2] ?? 0) < 60) return { cmd: 'target', value: sec };
  }
  if (/\b(no target|clear target|remove target|target off)\b/.test(text)) return { cmd: 'clear-target' };
  if (/\b(yes|confirm|confirmed|yeah do it)\b/.test(text)) return { cmd: 'confirm' };
  if (/\b(finish|end|stop|done|complete)\b.*\b(run|workout|running)\b|\b(i'?m|i am) done\b|\bfinish run\b|\bend run\b/.test(text)) return { cmd: 'finish' };
  if (/\b(resume|continue|unpause|go again|start again)\b/.test(text)) return { cmd: 'resume' };
  if (/\b(pause|hold on|wait)\b/.test(text)) return { cmd: 'pause' };
  if (/\b(mute|be quiet|quiet|silence|coach off)\b/.test(text)) return { cmd: 'mute' };
  if (/\b(unmute|coach on|talk to me)\b/.test(text)) return { cmd: 'unmute' };
  if (/\b(heart|pulse|bpm)\b/.test(text)) return { cmd: 'heart' };
  if (/\b(how am i doing|status|update|report|how's it going|how is it going)\b/.test(text)) return { cmd: 'status' };
  if (/\b(how far|distance|kilometers?|kilometres?)\b/.test(text)) return { cmd: 'distance' };
  if (/\b(how long|time|duration|elapsed)\b/.test(text)) return { cmd: 'time' };
  if (/\b(average)\b/.test(text)) return { cmd: 'average' };
  if (/\b(pace|speed|how fast|split)\b/.test(text)) return { cmd: 'pace' };
  if (/\b(start|go|let'?s go|i will run|i'?ll run|run)\b/.test(text)) return { cmd: 'start' };
  return null;
}
