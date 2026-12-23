// One session: what to count, when to speak and what to save. No DOM and no browser APIs. The web
// page runs it directly; the iPhone app runs the same file natively, where a locked phone does not
// stop it. Every method takes one plain object, so it can be called across that border as JSON.
import { Coach, RunTracker, formatDuration, formatPace, spokenDuration, spokenKm, parseCommand, spokenPace, splitSentence, statusSentence } from './tracker.js';

const FRESH_BEAT = 10_000;

export class Engine {
  constructor() { this.clear(); }

  clear() {
    this.kind = null; // 'run' or 'activity'
    this.meta = {};
    this.settings = {};
    this.tracker = null;
    this.coach = null;
    this.hr = [];
    this.beatNow = null; // [t, bpm]
    this.lastFixAt = 0;
    this.gpsWarned = false;
    this.muted = false;
    this.pendingFinish = 0;
    this.lastAnnounceMin = 0;
    this.lastEval = 0;
    this.out = [];
  }

  get active() { return Boolean(this.tracker) && this.tracker.state !== 'finished'; }

  start({ kind, now, meta = {}, settings = {} }) {
    this.clear();
    Object.assign(this, { kind, meta, settings });
    this.tracker = kind === 'run' ? new RunTracker() : new RunTracker({ maxAccuracy: 25, maxSpeed: 25 });
    this.tracker.start(now);
    this.coach = new Coach({ targetPace: settings.targetPace ?? null, tolerance: settings.tolerance ?? 10 });
    this.muted = settings.coach === false;
    if (kind === 'run') this.say(`Run started.${settings.targetPace ? ` Target ${spokenPace(settings.targetPace)}.` : ''} Waiting for GPS.`);
    return this.state({ now });
  }

  say(text, interrupt = false) { this.out.push({ text, interrupt }); }
  /** What should be spoken now. Empties the queue. */
  speech() { return this.out.splice(0); }

  fix({ lat, lon, accuracy, t }) {
    if (!this.active) return;
    const first = !this.lastFixAt && accuracy <= 30;
    const r = this.tracker.addFix({ lat, lon, accuracy, t });
    // Standing still is not a lost signal, so every usable fix counts here.
    if (accuracy <= 50) { this.lastFixAt = t; this.gpsWarned = false; }
    if (this.kind !== 'run') return;
    if (first) this.say('GPS ready.');
    if (r.split && this.settings.announceKm !== false) this.say(splitSentence(r.split, this.tracker.avgPace(t)));
  }

  beat({ bpm, t }) {
    this.beatNow = [t, bpm];
    if (!this.active || this.tracker.state !== 'running') return;
    const last = this.hr.at(-1);
    if (!last || t - last[0] >= 5000) this.hr.push([t, bpm]);
  }

  bpm(now) { return this.beatNow && now - this.beatNow[0] < FRESH_BEAT ? this.beatNow[1] : null; }

  /** Call about once a second. Coaching is judged every ten seconds. */
  tick({ now }) {
    if (!this.active || this.kind !== 'run' || now - this.lastEval < 9_500) return;
    this.lastEval = now;
    const tr = this.tracker;
    if (tr.state !== 'running') return;
    const pace = tr.rollingPace(now);
    if (!this.muted) {
      const cue = this.coach.evaluate({ pace, movingS: tr.movingS(now), now });
      if (cue) this.say(cue.text);
      const every = this.settings.announceMin;
      const mins = Math.floor(tr.movingS(now) / 60);
      if (every && mins >= this.lastAnnounceMin + every && mins % every === 0) { this.lastAnnounceMin = mins; this.say(this.status(now)); }
    }
    if (this.lastFixAt && now - this.lastFixAt > 45_000 && !this.gpsWarned) { this.gpsWarned = true; this.say('GPS signal lost.'); }
  }

  pace(now) {
    const p = this.tracker.rollingPace(now);
    if (!p) return this.tracker.state === 'paused' ? 'Paused.' : 'No pace yet.';
    return `Pace ${spokenPace(p)}.${{ slow: ' A bit slow.', fast: ' A bit fast.', ok: ' On target.' }[this.coach.status(p)] ?? ''}`;
  }

  status(now) {
    const tr = this.tracker;
    const bpm = this.bpm(now);
    return statusSentence({ pace: tr.rollingPace(now), avgPace: tr.avgPace(now), distanceM: tr.distanceM, movingS: tr.movingS(now), targetPace: this.coach.targetPace, tolerance: this.coach.tolerance, paused: tr.state === 'paused' }) + (bpm ? ` Heart rate ${bpm}.` : '');
  }

  /** A spoken or tapped command. Returns the sentence it answers with, and queues it unless `silent`. */
  command({ cmd, value = undefined, now, silent = false }) {
    if (!this.active) return { text: 'Nothing is running.', finish: false };
    const tr = this.tracker;
    let finish = false;
    const text = (() => {
      switch (cmd) {
        case 'pace': return this.pace(now);
        case 'status': return this.kind === 'run' ? this.status(now) : `${spokenDuration(tr.movingS(now))}.${this.bpm(now) ? ` Heart rate ${this.bpm(now)}.` : ''}`;
        case 'distance': return `${spokenKm(tr.distanceM)}.`;
        case 'time': return `${spokenDuration(tr.movingS(now))}.`;
        case 'average': { const a = tr.avgPace(now); return a ? `Average ${spokenPace(a)}.` : 'Not enough distance yet.'; }
        case 'heart': { const b = this.bpm(now); return b ? `Heart rate ${b}.` : 'The band is not connected.'; }
        case 'pause': if (tr.state !== 'running') return 'Already paused.'; tr.pause(now); return 'Paused.';
        case 'resume': if (tr.state !== 'paused') return 'Already running.'; tr.resume(now); return 'Resumed.';
        case 'toggle': if (tr.state === 'paused') { tr.resume(now); return 'Resumed.'; } tr.pause(now); return 'Paused.';
        case 'target': this.coach.targetPace = value; this.settings.targetPace = value; return `Target set to ${spokenPace(value)}.`;
        case 'clear-target': this.coach.targetPace = null; this.settings.targetPace = null; return 'Target cleared.';
        case 'mute': this.muted = true; return 'Coach is quiet. Ask me anything still.';
        case 'unmute': this.muted = false; return 'Coach is on.';
        case 'finish': this.pendingFinish = now; return 'Finish the run? Say yes.';
        case 'confirm': finish = now - this.pendingFinish < 12_000; return '';
        default: return '';
      }
    })();
    if (text && !silent) this.say(text, true);
    return { text, finish };
  }

  /** Something was said nearby. Only short sentences count, so a chat along the way does nothing. */
  phrase({ text, now }) {
    if (!this.active || String(text).trim().split(/\s+/).length > 7) return null;
    const c = parseCommand(text);
    return !c || c.cmd === 'start' ? null : this.command({ ...c, now });
  }
  wantsVoice() { return this.kind === 'run' && this.settings.voice !== false; }

  state({ now }) {
    const tr = this.tracker;
    if (!tr) return { active: false };
    const pace = tr.rollingPace(now);
    return {
      active: this.active, kind: this.kind, meta: this.meta, state: tr.state, startedAt: tr.startT, now,
      movingS: tr.movingS(now), distanceM: tr.distanceM, pace, avgPace: tr.avgPace(now), accuracy: tr.lastAccuracy,
      hasFix: this.lastFixAt > 0, target: this.coach.targetPace, tolerance: this.coach.tolerance, paceStatus: this.coach.status(pace),
      muted: this.muted, bpm: this.bpm(now),
      text: { pace: formatPace(pace), avg: formatPace(tr.avgPace(now)), km: (tr.distanceM / 1000).toFixed(2), time: formatDuration(tr.movingS(now)) },
    };
  }

  /** Everything to save so far. */
  result({ now }) { return { kind: this.kind, meta: this.meta, ...this.tracker.summary(now), targetPace: this.coach.targetPace, hr: this.hr }; }

  finish({ now }) {
    if (!this.tracker) return null;
    this.tracker.finish(now);
    const r = this.result({ now });
    const avg = this.tracker.avgPace(now);
    if (this.kind === 'run') this.say(`Run finished. ${spokenKm(r.distanceM)} in ${spokenDuration(r.movingS)}.${avg ? ` Average ${spokenPace(avg)}.` : ''}`, true);
    return r;
  }

  snapshot() { return { ...this, out: [] }; }
  restore(s) {
    this.clear();
    if (!s?.tracker) return;
    Object.assign(this, s, { tracker: Object.assign(new RunTracker(), s.tracker), coach: Object.assign(new Coach(), s.coach) });
  }
}
