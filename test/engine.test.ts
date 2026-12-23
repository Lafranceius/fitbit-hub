import { describe, expect, it } from 'vitest';
import { minutesUntil } from '../public/js/wake.js';
import { Engine } from '../public/js/engine.js';
import { openDb } from '../src/db.js';
import { parseRunInput, saveRun } from '../src/runs.js';

const T0 = Date.UTC(2026, 11, 1, 10);
const step = 1 / 111_195; // about one metre of latitude in degrees
/** Runs north at `mps` for `secs`, one fix and one beat a second. Returns everything said. */
function go(e: Engine, from: number, secs: number, mps: number, start = 0) {
  const said: string[] = [];
  for (let i = 1; i <= secs; i++) {
    const now = from + i * 1000;
    e.fix({ lat: 10 + (start + i * mps) * step, lon: 10, accuracy: 5, t: now });
    e.beat({ bpm: 150, t: now });
    e.tick({ now });
    said.push(...e.speech().map((x: { text: string }) => x.text));
  }
  return said;
}

describe('session engine', () => {
  it('runs a coached kilometre', () => {
    const e = new Engine();
    e.start({ kind: 'run', now: T0, settings: { targetPace: 300, tolerance: 10, coach: true, announceKm: true } });
    const said = go(e, T0, 420, 2.5); // 6:40 per km
    expect(said[0]).toContain('Run started');
    expect(said).toContain('GPS ready.');
    expect(said.some((x) => x.startsWith('Speed up'))).toBe(true);
    expect(said.some((x) => x.startsWith('Kilometer 1.'))).toBe(true);
    const s = e.state({ now: T0 + 420_000 });
    expect(s.distanceM).toBeGreaterThan(1030);
    expect(s.distanceM).toBeLessThan(1070);
    expect(s.bpm).toBe(150);
    expect(s.text!.km).toBe('1.05');
  });
  it('goes on after being saved to disk and read back', () => {
    const a = new Engine();
    a.start({ kind: 'run', now: T0, settings: { targetPace: 400 } });
    go(a, T0, 100, 3);
    const b = new Engine();
    b.restore(JSON.parse(JSON.stringify(a.snapshot())));
    go(b, T0 + 100_000, 100, 3, 300);
    const r = b.finish({ now: T0 + 200_000 })!;
    expect(r.distanceM).toBeGreaterThan(580);
    expect(r.startedAt).toBe(T0);
    expect(r.hr!.length).toBeGreaterThan(35);
    expect(b.state({ now: T0 + 200_000 }).active).toBe(false);
  });
  it('does not count while paused and answers commands', () => {
    const e = new Engine();
    e.start({ kind: 'activity', now: T0, meta: { id: 'x' } });
    go(e, T0, 30, 5);
    const before = e.state({ now: T0 + 30_000 }).distanceM;
    expect(e.command({ cmd: 'pause', now: T0 + 30_000 }).text).toBe('Paused.');
    go(e, T0 + 30_000, 30, 5, 150);
    expect(e.state({ now: T0 + 60_000 }).distanceM).toBe(before);
    expect(e.state({ now: T0 + 60_000 }).movingS).toBe(30);
    expect(e.command({ cmd: 'confirm', now: T0 + 60_000 }).finish).toBe(false);
  });
  it('says so once when GPS is gone', () => {
    const e = new Engine();
    e.start({ kind: 'run', now: T0, settings: {} });
    go(e, T0, 20, 3);
    const said: string[] = [];
    for (let i = 21; i < 200; i++) { e.tick({ now: T0 + i * 1000 }); said.push(...e.speech().map((x: { text: string }) => x.text)); }
    expect(said.filter((x) => x === 'GPS signal lost.')).toHaveLength(1);
  });
  it('saves a run that is sent twice only once', () => {
    const db = openDb(':memory:');
    const run = parseRunInput({ startedAt: T0, endedAt: T0 + 600_000, distanceM: 2000, movingS: 600, splits: [], track: [] })!;
    expect(saveRun(db, run).id).toBe(saveRun(db, run).id);
  });
});

describe('alarms', () => {
  it('finds the next time an alarm rings', () => {
    const wed = new Date(2026, 11, 23, 8, 0); // a Wednesday
    expect(minutesUntil({ hour: 9, minute: 30, days: [] }, wed)).toBe(90);
    expect(minutesUntil({ hour: 7, minute: 0, days: [] }, wed)).toBe(23 * 60);
    expect(minutesUntil({ hour: 7, minute: 0, days: [2] }, wed)).toBe(7 * 1440 - 60);
    expect(minutesUntil({ hour: 7, minute: 0, days: [2, 3] }, wed)).toBe(23 * 60);
  });
});

describe('spoken commands', () => {
  const t0 = 1_800_000_000_000;
  const run = (settings = {}) => { const e = new Engine(); e.start({ kind: 'run', now: t0, settings }); e.speech(); return e; };
  it('obeys a short command and ignores a chat', () => {
    const e = run();
    expect(e.phrase({ text: 'Target five thirty', now: t0 })).toMatchObject({ finish: false });
    expect(e.state({ now: t0 }).target).toBe(330);
    for (const [said, sec] of [['Target 545', 345], ['target 5:45', 345], ['Target five45', 345], ['target 6', 360], ['target 1015', 615]] as const) { e.phrase({ text: said, now: t0 }); expect(e.state({ now: t0 }).target).toBe(sec); }
    expect(e.phrase({ text: 'I think we should pause here and get some coffee', now: t0 })).toBeNull();
    expect(e.phrase({ text: 'start', now: t0 })).toBeNull();
    expect(e.state({ now: t0 }).state).toBe('running');
    e.phrase({ text: 'pause', now: t0 });
    expect(e.state({ now: t0 }).state).toBe('paused');
  });
  it('finishes only after a yes', () => {
    const e = run();
    expect(e.phrase({ text: 'yes', now: t0 })!.finish).toBe(false);
    expect(e.phrase({ text: 'finish run', now: t0 })!.finish).toBe(false);
    expect(e.phrase({ text: 'yes', now: t0 + 3000 })!.finish).toBe(true);
  });
  it('listens during runs only, and only when asked to', () => {
    expect(run().wantsVoice()).toBe(true);
    expect(run({ voice: false }).wantsVoice()).toBe(false);
    const e = new Engine();
    e.start({ kind: 'activity', now: t0 });
    expect(e.wantsVoice()).toBe(false);
  });
});
