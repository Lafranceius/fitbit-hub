import { describe, expect, it } from 'vitest';
import { Coach, RunTracker, formatPace, haversine, parseCommand, parsePace, spokenPace, statusSentence, wordsToDigits } from '../public/js/tracker.js';

// Moves north from (51.48, 0.0) at `speed` m/s with one fix per second.
const LAT0 = 51.48;
const LON0 = 0.0;
const metresToLat = (m: number) => m / 111_195;

function runAt(tracker: any, t0: number, seconds: number, speed: number, startM = 0) {
  const splits: any[] = [];
  for (let i = 0; i <= seconds; i++) {
    const r = tracker.addFix({ lat: LAT0 + metresToLat(startM + i * speed), lon: LON0, accuracy: 5, t: t0 + i * 1000 });
    if (r.split) splits.push(r.split);
  }
  return splits;
}

describe('formatting', () => {
  it('formats and speaks paces', () => {
    expect(formatPace(330)).toBe('5:30');
    expect(formatPace(null)).toBe('–:––');
    expect(spokenPace(330)).toBe('5 30');
    expect(spokenPace(305)).toBe('5 oh 5');
    expect(spokenPace(360)).toBe('6 flat');
  });
  it('parses typed paces', () => {
    expect(parsePace('5:30')).toBe(330);
    expect(parsePace('530')).toBe(330);
    expect(parsePace('6')).toBe(360);
    expect(parsePace('5:75')).toBeNull();
    expect(parsePace('1:00')).toBeNull();
  });
  it('haversine is about right', () => {
    expect(haversine(LAT0, LON0, LAT0 + metresToLat(1000), LON0)).toBeCloseTo(1000, 0);
  });
});

describe('RunTracker', () => {
  it('measures distance, pace and kilometre splits', () => {
    const tr = new RunTracker();
    const t0 = 1_800_000_000_000;
    tr.start(t0);
    const splits = runAt(tr, t0, 700, 3.0); // 2100 m at 3 m/s = 5:33/km
    expect(tr.distanceM).toBeGreaterThan(2090);
    expect(tr.distanceM).toBeLessThan(2110);
    expect(splits.map((s) => s.km)).toEqual([1, 2]);
    expect(splits[0].seconds).toBeCloseTo(333.3, 0);
    expect(tr.rollingPace(t0 + 700_000)).toBeCloseTo(333.3, -1);
    expect(tr.avgPace(t0 + 700_000)).toBeCloseTo(333.3, -1);
  });

  it('ignores inaccurate fixes and GPS jumps', () => {
    const tr = new RunTracker();
    const t0 = 1_800_000_000_000;
    tr.start(t0);
    tr.addFix({ lat: LAT0, lon: LON0, accuracy: 5, t: t0 });
    expect(tr.addFix({ lat: LAT0 + metresToLat(10), lon: LON0, accuracy: 80, t: t0 + 3000 }).accepted).toBe(false);
    expect(tr.addFix({ lat: LAT0 + metresToLat(500), lon: LON0, accuracy: 5, t: t0 + 4000 }).accepted).toBe(false);
    expect(tr.distanceM).toBe(0);
  });

  it('does not count jitter while standing still, and pace goes stale', () => {
    const tr = new RunTracker();
    const t0 = 1_800_000_000_000;
    tr.start(t0);
    for (let i = 0; i < 60; i++) tr.addFix({ lat: LAT0 + metresToLat((i % 2) * 2), lon: LON0, accuracy: 8, t: t0 + i * 1000 });
    expect(tr.distanceM).toBeLessThan(5);
    expect(tr.rollingPace(t0 + 60_000)).toBeNull();
  });

  it('excludes paused time and distance walked while paused', () => {
    const tr = new RunTracker();
    const t0 = 1_800_000_000_000;
    tr.start(t0);
    runAt(tr, t0, 100, 3); // 300 m in 100 s
    tr.pause(t0 + 100_000);
    runAt(tr, t0 + 100_000, 60, 1.5, 300); // walking while paused: ignored
    tr.resume(t0 + 160_000);
    runAt(tr, t0 + 160_000, 100, 3, 390);
    expect(tr.movingS(t0 + 260_000)).toBeCloseTo(200, 0);
    expect(tr.distanceM).toBeGreaterThan(590);
    expect(tr.distanceM).toBeLessThan(610);
    tr.finish(t0 + 260_000);
    const s = tr.summary(t0 + 999_000);
    expect(s.movingS).toBe(200);
  });
});

describe('Coach', () => {
  const base = { now: 0, movingS: 120 };
  it('says speed up only after two slow checks, then respects the cooldown', () => {
    const c = new Coach({ targetPace: 330, tolerance: 10, cooldownS: 40 });
    expect(c.evaluate({ ...base, pace: 360, now: 0 })).toBeNull();
    expect(c.evaluate({ ...base, pace: 360, now: 10_000 })?.kind).toBe('faster');
    expect(c.evaluate({ ...base, pace: 360, now: 20_000 })).toBeNull(); // cooldown
    expect(c.evaluate({ ...base, pace: 360, now: 55_000 })?.text).toMatch(/^Speed up\. Pace 6 flat, target 5 30\./);
  });
  it('says slow down when too fast and confirms when back on pace', () => {
    const c = new Coach({ targetPace: 330, tolerance: 10 });
    c.evaluate({ ...base, pace: 300, now: 0 });
    expect(c.evaluate({ ...base, pace: 300, now: 10_000 })?.kind).toBe('slower');
    c.evaluate({ ...base, pace: 332, now: 20_000 });
    expect(c.evaluate({ ...base, pace: 332, now: 30_000 })?.kind).toBe('ok');
    expect(c.evaluate({ ...base, pace: 332, now: 40_000 })).toBeNull();
  });
  it('stays quiet during warm-up and without a target', () => {
    expect(new Coach({ targetPace: 330 }).evaluate({ pace: 400, movingS: 30, now: 0 })).toBeNull();
    expect(new Coach().evaluate({ pace: 400, movingS: 300, now: 0 })).toBeNull();
  });
  it('builds a status sentence', () => {
    expect(statusSentence({ pace: 345, avgPace: 340, distanceM: 3200, movingS: 1100, targetPace: 330, tolerance: 10, paused: false }))
      .toBe('Pace 5 45. 3.2 kilometers, 18 minutes 20. Average 5 40. 15 seconds slower than target.');
  });
});

describe('voice commands', () => {
  it('converts number words', () => {
    expect(wordsToDigits('target five thirty five')).toBe('target 5 35');
    expect(wordsToDigits('five oh five')).toBe('5 05');
  });
  it.each([
    ["what's my pace", 'pace'],
    ['how am I doing', 'status'],
    ['how far have I run', 'distance'],
    ['how long have I been running', 'time'],
    ['pause', 'pause'],
    ['resume', 'resume'],
    ['finish run', 'finish'],
    ["I'm done", 'finish'],
    ['yes', 'confirm'],
    ['be quiet', 'mute'],
    ['I will run', 'start'],
    ['banana', null],
  ])('%s -> %s', (phrase, cmd) => {
    expect(parseCommand(phrase)?.cmd ?? null).toBe(cmd);
  });
  it('parses target paces in several forms', () => {
    expect(parseCommand('target five thirty')).toEqual({ cmd: 'target', value: 330 });
    expect(parseCommand('set pace to 5:45')).toEqual({ cmd: 'target', value: 345 });
    expect(parseCommand('target 6 minutes')).toEqual({ cmd: 'target', value: 360 });
    expect(parseCommand('target five oh five')).toEqual({ cmd: 'target', value: 305 });
  });
});
