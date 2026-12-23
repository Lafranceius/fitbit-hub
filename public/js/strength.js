// Exercise catalogue and progression rules. Used by the phone (offline) and by the server, so the
// next weight or jump costs no tokens. No DOM and no network in here.

/**
 * kind: weight (kg in total) | db (kg per hand) | bw (bodyweight, weight = added kg) | time (seconds) | jump
 * lo/hi: rep range (seconds for time), inc: smallest sensible step in kg, rest: seconds
 * jump only: level 1-3, measure: height | distance | null, next: harder variation
 */
const E = (id, name, group, kind, lo, hi, inc, rest, extra = {}) => ({ id, name, group, kind, lo, hi, inc, rest, sets: 3, ...extra });
export const CATALOG = [
  E('back-squat', 'Back squat', 'Legs', 'weight', 5, 8, 2.5, 150, { bar: true }),
  E('front-squat', 'Front squat', 'Legs', 'weight', 5, 8, 2.5, 150, { bar: true }),
  E('goblet-squat', 'Goblet squat', 'Legs', 'weight', 8, 12, 2, 90),
  E('deadlift', 'Deadlift', 'Legs', 'weight', 3, 6, 5, 180, { bar: true }),
  E('trap-bar-deadlift', 'Trap bar deadlift', 'Legs', 'weight', 4, 6, 5, 180, { bar: true }),
  E('romanian-deadlift', 'Romanian deadlift', 'Legs', 'weight', 6, 10, 2.5, 120, { bar: true }),
  E('hip-thrust', 'Hip thrust', 'Legs', 'weight', 6, 10, 5, 120, { bar: true }),
  E('leg-press', 'Leg press', 'Legs', 'weight', 8, 12, 5, 120),
  E('bulgarian-split-squat', 'Bulgarian split squat', 'Legs', 'db', 8, 12, 2, 90),
  E('walking-lunge', 'Walking lunge', 'Legs', 'db', 8, 12, 2, 90),
  E('step-up', 'Step-up', 'Legs', 'db', 8, 12, 2, 90),
  E('leg-curl', 'Leg curl', 'Legs', 'weight', 8, 12, 2.5, 75),
  E('leg-extension', 'Leg extension', 'Legs', 'weight', 10, 15, 2.5, 75),
  E('nordic-curl', 'Nordic curl', 'Legs', 'bw', 4, 8, 0, 120),
  E('standing-calf-raise', 'Standing calf raise', 'Legs', 'weight', 8, 15, 5, 60),
  E('seated-calf-raise', 'Seated calf raise', 'Legs', 'weight', 10, 15, 5, 60),
  E('single-leg-calf-raise', 'Single-leg calf raise', 'Legs', 'bw', 10, 20, 2.5, 60),
  E('bench-press', 'Bench press', 'Push', 'weight', 5, 8, 2.5, 150, { bar: true }),
  E('incline-bench-press', 'Incline bench press', 'Push', 'weight', 6, 10, 2.5, 120, { bar: true }),
  E('db-bench-press', 'Dumbbell bench press', 'Push', 'db', 8, 12, 2, 90),
  E('incline-db-press', 'Incline dumbbell press', 'Push', 'db', 8, 12, 2, 90),
  E('overhead-press', 'Overhead press', 'Push', 'weight', 5, 8, 2.5, 120, { bar: true }),
  E('db-shoulder-press', 'Dumbbell shoulder press', 'Push', 'db', 8, 12, 2, 90),
  E('dip', 'Dip', 'Push', 'bw', 6, 12, 2.5, 120),
  E('push-up', 'Push-up', 'Push', 'bw', 8, 20, 0, 75, { next: 'diamond-push-up' }),
  E('chest-fly', 'Chest fly', 'Push', 'weight', 10, 15, 2.5, 60),
  E('lateral-raise', 'Lateral raise', 'Push', 'db', 10, 20, 1, 60),
  E('triceps-pushdown', 'Triceps pushdown', 'Push', 'weight', 10, 15, 2.5, 60),
  E('pull-up', 'Pull-up', 'Pull', 'bw', 4, 10, 2.5, 120),
  E('chin-up', 'Chin-up', 'Pull', 'bw', 4, 10, 2.5, 120),
  E('lat-pulldown', 'Lat pulldown', 'Pull', 'weight', 8, 12, 2.5, 90),
  E('barbell-row', 'Barbell row', 'Pull', 'weight', 6, 10, 2.5, 120, { bar: true }),
  E('db-row', 'Dumbbell row', 'Pull', 'db', 8, 12, 2, 90),
  E('cable-row', 'Seated cable row', 'Pull', 'weight', 8, 12, 2.5, 90),
  E('face-pull', 'Face pull', 'Pull', 'weight', 12, 20, 2.5, 60),
  E('biceps-curl', 'Biceps curl', 'Pull', 'db', 8, 12, 1, 60),
  E('hammer-curl', 'Hammer curl', 'Pull', 'db', 8, 12, 1, 60),
  E('plank', 'Plank', 'Core', 'time', 30, 75, 0, 60),
  E('side-plank', 'Side plank (each side)', 'Core', 'time', 20, 60, 0, 45),
  E('copenhagen-plank', 'Copenhagen plank (each side)', 'Core', 'time', 15, 40, 0, 60),
  E('hollow-hold', 'Hollow hold', 'Core', 'time', 20, 45, 0, 60),
  E('dead-bug', 'Dead bug', 'Core', 'bw', 8, 14, 0, 45),
  E('hanging-leg-raise', 'Hanging leg raise', 'Core', 'bw', 6, 15, 0, 75),
  E('pallof-press', 'Pallof press', 'Core', 'weight', 8, 12, 2.5, 45),
  E('farmers-carry', "Farmer's carry", 'Core', 'time', 30, 60, 0, 90),
  E('power-clean', 'Power clean', 'Power', 'weight', 2, 4, 2.5, 180, { bar: true }),
  E('kettlebell-swing', 'Kettlebell swing', 'Power', 'weight', 10, 15, 4, 75),
  E('med-ball-slam', 'Medicine ball slam', 'Power', 'weight', 6, 10, 1, 60),
  E('jump-squat', 'Loaded jump squat', 'Power', 'weight', 3, 5, 2.5, 150),
  E('pogo-jump', 'Pogo jumps', 'Plyo', 'jump', 10, 20, 0, 60, { level: 1, measure: null, next: 'single-leg-pogo' }),
  E('snap-down', 'Snap-down to stick', 'Plyo', 'jump', 4, 6, 0, 60, { level: 1, measure: null, next: 'box-jump' }),
  E('box-jump', 'Box jump', 'Plyo', 'jump', 3, 5, 0, 90, { level: 1, measure: null, next: 'countermovement-jump' }),
  E('countermovement-jump', 'Vertical jump', 'Plyo', 'jump', 3, 5, 0, 90, { level: 2, measure: 'height', next: 'hurdle-hop' }),
  E('broad-jump', 'Broad jump', 'Plyo', 'jump', 3, 5, 0, 90, { level: 2, measure: 'distance', next: 'bounding' }),
  E('lateral-bound', 'Lateral bound (each side)', 'Plyo', 'jump', 3, 6, 0, 75, { level: 2, measure: 'distance', next: 'bounding' }),
  E('split-jump', 'Split squat jump', 'Plyo', 'jump', 4, 8, 0, 90, { level: 2, measure: null, next: 'bounding' }),
  E('approach-jump', 'Approach jump', 'Plyo', 'jump', 2, 4, 0, 120, { level: 2, measure: 'height', next: 'drop-jump' }),
  E('single-leg-pogo', 'Single-leg pogo', 'Plyo', 'jump', 8, 12, 0, 75, { level: 3, measure: null }),
  E('hurdle-hop', 'Hurdle hops', 'Plyo', 'jump', 4, 6, 0, 120, { level: 3, measure: null, next: 'drop-jump' }),
  E('bounding', 'Bounding', 'Plyo', 'jump', 6, 10, 0, 120, { level: 3, measure: null }),
  E('drop-jump', 'Drop jump', 'Plyo', 'jump', 3, 5, 0, 150, { level: 3, measure: 'height' }),
  // Calisthenics. `next` is the harder version.
  ...[
    E('incline-push-up', 'Incline push-up', 'Push', 'bw', 8, 20, 0, 75, { next: 'push-up' }),
    E('diamond-push-up', 'Diamond push-up', 'Push', 'bw', 6, 15, 0, 90, { next: 'archer-push-up' }),
    E('archer-push-up', 'Archer push-up (each side)', 'Push', 'bw', 4, 10, 0, 120, { next: 'one-arm-push-up' }),
    E('one-arm-push-up', 'One-arm push-up (each side)', 'Push', 'bw', 1, 6, 0, 150),
    E('pike-push-up', 'Pike push-up', 'Push', 'bw', 5, 12, 0, 90, { next: 'wall-handstand-push-up' }),
    E('wall-handstand-push-up', 'Wall handstand push-up', 'Push', 'bw', 2, 8, 0, 150),
    E('inverted-row', 'Inverted row', 'Pull', 'bw', 8, 15, 0, 90, { next: 'negative-pull-up' }),
    E('negative-pull-up', 'Slow negative pull-up', 'Pull', 'bw', 3, 6, 0, 120, { next: 'pull-up' }),
    E('explosive-pull-up', 'Explosive pull-up', 'Pull', 'bw', 3, 6, 0, 150, { next: 'muscle-up' }),
    E('muscle-up', 'Muscle-up', 'Pull', 'bw', 1, 5, 0, 180),
    E('dead-hang', 'Dead hang', 'Pull', 'time', 20, 60, 0, 60, { next: 'inverted-row' }),
    E('bodyweight-squat', 'Bodyweight squat', 'Legs', 'bw', 15, 30, 0, 60, { next: 'box-pistol' }),
    E('box-pistol', 'Pistol squat to box (each side)', 'Legs', 'bw', 5, 10, 0, 90, { next: 'pistol-squat' }),
    E('pistol-squat', 'Pistol squat (each side)', 'Legs', 'bw', 3, 8, 0, 120),
    E('l-sit', 'L-sit', 'Core', 'time', 8, 30, 0, 75),
    E('toes-to-bar', 'Toes to bar', 'Core', 'bw', 5, 12, 0, 90),
    E('dragon-flag', 'Dragon flag', 'Core', 'bw', 3, 8, 0, 120),
  ].map((e) => ({ ...e, mode: 'calisthenics' })),
  // Gymnastics strength and skills.
  ...[
    E('wall-handstand', 'Wall handstand', 'Push', 'time', 20, 60, 0, 90, { next: 'handstand' }),
    E('handstand', 'Free handstand', 'Push', 'time', 5, 30, 0, 90),
    E('press-to-handstand', 'Press to handstand', 'Push', 'bw', 1, 5, 0, 150),
    E('ring-support', 'Ring support hold', 'Push', 'time', 15, 45, 0, 90, { next: 'ring-dip' }),
    E('ring-dip', 'Ring dip', 'Push', 'bw', 3, 10, 0, 150),
    E('planche-lean', 'Planche lean', 'Push', 'time', 15, 30, 0, 90, { next: 'tuck-planche' }),
    E('tuck-planche', 'Tuck planche', 'Push', 'time', 5, 20, 0, 120, { next: 'adv-tuck-planche' }),
    E('adv-tuck-planche', 'Advanced tuck planche', 'Push', 'time', 5, 15, 0, 150, { next: 'straddle-planche' }),
    E('straddle-planche', 'Straddle planche', 'Push', 'time', 3, 10, 0, 180),
    E('ring-row', 'Ring row', 'Pull', 'bw', 8, 15, 0, 90),
    E('tuck-front-lever', 'Tuck front lever', 'Pull', 'time', 8, 20, 0, 120, { next: 'adv-tuck-front-lever' }),
    E('adv-tuck-front-lever', 'Advanced tuck front lever', 'Pull', 'time', 5, 15, 0, 150, { next: 'straddle-front-lever' }),
    E('straddle-front-lever', 'Straddle front lever', 'Pull', 'time', 3, 10, 0, 180, { next: 'front-lever' }),
    E('front-lever', 'Front lever', 'Pull', 'time', 3, 10, 0, 180),
    E('german-hang', 'German hang', 'Pull', 'time', 10, 30, 0, 90, { next: 'skin-the-cat' }),
    E('skin-the-cat', 'Skin the cat', 'Pull', 'bw', 2, 6, 0, 120, { next: 'back-lever' }),
    E('back-lever', 'Back lever', 'Pull', 'time', 3, 10, 0, 180),
    E('arch-hold', 'Arch hold', 'Core', 'time', 20, 45, 0, 60),
    E('bridge', 'Bridge', 'Mobility', 'time', 15, 45, 0, 60),
    E('front-split', 'Front split (each side)', 'Mobility', 'time', 30, 90, 0, 30),
    E('middle-split', 'Middle split', 'Mobility', 'time', 30, 90, 0, 30),
    E('cartwheel', 'Cartwheel', 'Tumbling', 'bw', 3, 8, 0, 60, { next: 'round-off' }),
    E('round-off', 'Round-off', 'Tumbling', 'bw', 3, 6, 0, 90),
    E('back-handspring', 'Back handspring', 'Tumbling', 'bw', 2, 5, 0, 120),
    E('back-tuck', 'Back tuck', 'Tumbling', 'bw', 1, 4, 0, 150),
  ].map((e) => ({ ...e, mode: 'gymnastics' })),
];

const I = (id, sets, lo, hi) => ({ id, sets, lo, hi });
/** Modes where sets are logged. The exercises that belong to a mode come first in its list. */
export const SET_MODES = ['gym', 'calisthenics', 'gymnastics', 'plyometrics', 'morning'];
/** The quick set in the morning. It is a habit, not a workout: it has its own history and is not a strength session. */
export const MORNING = 'morning';
export const MORNING_ITEMS = [{ id: 'pull-up', sets: 3, lo: 4, hi: 10 }, { id: 'push-up', sets: 3, lo: 8, hi: 20 }];
export const fits = (ex, mode) => (mode === MORNING ? ex.kind === 'bw' && ex.group !== 'Tumbling' || ex.group === 'Core' : mode === 'plyometrics' ? ex.kind === 'jump' || ex.group === 'Power' : mode === 'calisthenics' ? ex.mode === mode || (!ex.mode && ex.kind === 'bw') : mode === 'gymnastics' ? ex.mode === mode || ex.group === 'Core' : !ex.mode);
/** The mode of a routine that does not say: jumps, gymnastics or calisthenics when at least half of it is. */
export function modeOf(items) {
  const ex = items.map((i) => CATALOG.find((c) => c.id === i.id)).filter(Boolean);
  const half = (f) => ex.filter(f).length * 2 >= ex.length;
  return half((e) => e.kind === 'jump') ? 'plyometrics' : half((e) => e.mode === 'gymnastics') ? 'gymnastics' : half((e) => e.mode === 'calisthenics' || (!e.mode && e.kind === 'bw')) ? 'calisthenics' : 'gym';
}

export const TEMPLATES = [
  { id: 'full-a', name: 'Full body A', note: 'Squat, press, row', items: [I('box-jump', 3, 3, 5), I('back-squat', 3, 5, 8), I('bench-press', 3, 5, 8), I('barbell-row', 3, 6, 10), I('single-leg-calf-raise', 3, 10, 20), I('plank', 3, 30, 75)] },
  { id: 'full-b', name: 'Full body B', note: 'Hinge, pull, single leg', items: [I('broad-jump', 3, 3, 5), I('romanian-deadlift', 3, 6, 10), I('overhead-press', 3, 5, 8), I('pull-up', 3, 4, 10), I('bulgarian-split-squat', 3, 8, 12), I('side-plank', 3, 20, 60)] },
  { id: 'plyo-1', mode: 'plyometrics', name: 'Plyo: foundations', note: 'Low impact, learn to land', items: [I('snap-down', 3, 4, 6), I('pogo-jump', 3, 10, 20), I('box-jump', 4, 3, 5), I('broad-jump', 3, 3, 3)] },
  { id: 'plyo-2', mode: 'plyometrics', name: 'Plyo: jump higher', note: 'Max effort, full rest', items: [I('pogo-jump', 2, 10, 15), I('countermovement-jump', 4, 3, 5), I('broad-jump', 3, 3, 5), I('split-jump', 3, 4, 6)] },
  { id: 'runner', name: 'Runner strength', note: 'Calves, hips and trunk, 30 min', items: [I('goblet-squat', 3, 8, 12), I('step-up', 3, 8, 12), I('single-leg-calf-raise', 3, 10, 20), I('copenhagen-plank', 2, 15, 40), I('dead-bug', 3, 8, 14)] },
  { id: 'home', name: 'No equipment', note: 'Anywhere', items: [I('pogo-jump', 3, 10, 20), I('push-up', 3, 8, 20), I('split-jump', 3, 4, 8), I('single-leg-calf-raise', 3, 10, 20), I('hollow-hold', 3, 20, 45)] },
  { id: 'cali-1', mode: 'calisthenics', name: 'Calisthenics basics', note: 'Push, pull, legs, core', items: [I('pull-up', 3, 4, 10), I('dip', 3, 6, 12), I('inverted-row', 3, 8, 15), I('push-up', 3, 8, 20), I('box-pistol', 3, 5, 10), I('hollow-hold', 3, 20, 45)] },
  { id: 'cali-2', mode: 'calisthenics', name: 'Calisthenics skills', note: 'Muscle-up, pistol and L-sit', items: [I('explosive-pull-up', 4, 3, 6), I('archer-push-up', 3, 4, 10), I('pike-push-up', 3, 5, 12), I('pistol-squat', 3, 3, 8), I('l-sit', 4, 8, 30), I('toes-to-bar', 3, 5, 12)] },
  { id: 'gymn-1', mode: 'gymnastics', name: 'Handstand and body line', note: 'Skills first, while fresh', items: [I('wall-handstand', 4, 20, 60), I('handstand', 5, 5, 30), I('planche-lean', 3, 15, 30), I('hollow-hold', 3, 20, 45), I('arch-hold', 3, 20, 45), I('bridge', 3, 15, 45)] },
  { id: 'gymn-2', mode: 'gymnastics', name: 'Rings and levers', note: 'Straight-arm strength, long rests', items: [I('ring-support', 3, 15, 45), I('tuck-front-lever', 4, 8, 20), I('tuck-planche', 4, 5, 20), I('ring-row', 3, 8, 15), I('german-hang', 3, 10, 30), I('front-split', 2, 30, 90)] },
  { id: 'volley-jump', mode: 'plyometrics', name: 'Jump for volleyball', note: 'Approach, block and landing', items: [I('snap-down', 2, 4, 6), I('pogo-jump', 3, 10, 20), I('approach-jump', 5, 2, 4), I('countermovement-jump', 3, 3, 5), I('lateral-bound', 3, 3, 6)] },
];

const DAY = 86_400_000;
export const roundTo = (v, step) => (step > 0 ? Math.round(Math.round(v / step) * step * 100) / 100 : v);
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
export const loaded = (ex) => ex.kind === 'weight' || ex.kind === 'db';

/** Estimated one-rep max (Epley, reps in reserve counted as reps). Null above 12 effective reps, where it is a guess. */
export function e1rm(weight, reps, rir = 0) {
  const r = reps + (rir ?? 0);
  if (!(weight > 0) || !(reps > 0) || r > 12) return null;
  return r === 1 ? weight : weight * (1 + r / 30);
}
export const bestE1rm = (sets) => sets.reduce((b, s) => Math.max(b, (!s.warmup && e1rm(s.weight, s.reps, s.rir)) || 0), 0) || null;

/** Kilos per side for a barbell, biggest plates first. Null when the plates cannot make the weight. */
export function platesPerSide(total, bar = 20) {
  let side = (total - bar) / 2;
  if (side < 0) return null;
  const out = [];
  for (const p of [25, 20, 15, 10, 5, 2.5, 1.25]) while (side >= p - 1e-9) { out.push(p); side -= p; }
  return side < 0.01 ? out : null;
}

/** "60 kg × 8", "+5 kg × 6", "45 s", "5 × 48 cm" */
export function setText(ex, s) {
  if (ex.kind === 'time') return `${s.secs ?? 0} s`;
  if (ex.kind === 'jump') return `${s.reps ?? 0} jumps${s.cm ? `, best ${s.cm} cm` : ''}`;
  if (ex.kind === 'bw') return `${s.weight ? `+${s.weight} kg × ` : ''}${s.reps ?? 0}${s.weight ? '' : ' reps'}`;
  return `${s.weight ?? 0} kg${ex.kind === 'db' ? ' per hand' : ''} × ${s.reps ?? 0}`;
}

export function targetText(ex, t) {
  if (ex.kind === 'time') return `${t.sets} × ${t.secs} s`;
  if (ex.kind === 'jump') return `${t.sets} × ${t.reps} jumps${t.cm ? `, beat ${t.cm} cm` : ''}`;
  if (loaded(ex) && !t.weight) return `${t.sets} × ${t.reps}, find a weight`;
  if (ex.kind === 'bw') return `${t.sets} × ${t.reps}${t.weight ? ` with +${t.weight} kg` : ''}`;
  return `${t.sets} × ${t.reps} at ${t.weight} kg${ex.kind === 'db' ? ' per hand' : ''}`;
}

/**
 * What to do next for one exercise.
 * @param ex catalogue entry, optionally with sets/lo/hi from the routine
 * @param history sessions, newest first: [{ at, sets: [{weight,reps,secs,cm,rir,warmup}] }]
 * @param ctx { now, readiness } readiness 0-100 or null
 * @returns {{ kind:'start'|'up'|'hold'|'down', sets:number, reps?:number, secs?:number, weight?:number, cm?:number, why:string, stalled?:boolean }}
 */
export function suggest(ex, history, ctx = {}) {
  const now = ctx.now ?? Date.now();
  const low = ctx.readiness != null && ctx.readiness < 40;
  const past = history.map((h) => ({ at: h.at, sets: h.sets.filter((s) => !s.warmup) })).filter((h) => h.sets.length);
  const sets = low ? Math.max(1, ex.sets - 1) : ex.sets;
  const tired = low ? ' Readiness is low, so one set less and nothing heavier.' : '';
  const last = past[0];
  const away = last ? Math.floor((now - last.at) / DAY) : 0;

  if (ex.kind === 'jump') return suggestJump(ex, past, { away, low, sets });

  if (ex.kind === 'time') {
    if (!last) return { kind: 'start', sets, secs: ex.lo, why: `Start with ${ex.lo} s and stop before your form breaks.` };
    const held = Math.min(...last.sets.map((s) => s.secs ?? 0));
    if (away > 21) return { kind: 'down', sets, secs: Math.max(5, roundTo(held * 0.8, 5)), why: `${away} days since last time, so start a bit shorter.` };
    if (low) return { kind: 'hold', sets, secs: Math.max(5, held), why: `Same as last time.${tired}` };
    if (held >= ex.hi) return { kind: 'hold', sets, secs: ex.hi, why: `You hold ${ex.hi} s on every set. ${harder(ex)}` };
    return { kind: 'up', sets, secs: Math.min(ex.hi, held + 5), why: `Shortest hold last time was ${held} s. Add 5 s.` };
  }

  if (!last) {
    return loaded(ex)
      ? { kind: 'start', sets, reps: ex.lo, weight: 0, why: `First time. Work up to a weight you can lift ${ex.lo} times with 2–3 reps left in the tank.` }
      : { kind: 'start', sets, reps: ex.lo, weight: 0, why: `First time. Aim for ${ex.lo} clean reps with 2–3 left in the tank.` };
  }

  const top = Math.max(...last.sets.map((s) => s.weight ?? 0));
  const work = last.sets.filter((s) => (s.weight ?? 0) >= top - 1e-9);
  const reps = work.map((s) => s.reps ?? 0);
  const minReps = Math.min(...reps);
  const rir = mean(work.map((s) => s.rir).filter((r) => r != null));
  const canLoad = ex.inc > 0;
  const step = ex.inc || 0;

  if (away > 21) {
    const w = canLoad ? Math.max(0, roundTo(top * 0.9, step)) : top;
    return { kind: 'down', sets, reps: ex.lo, weight: w, why: `${away} days since last time. Start ${canLoad && top ? 'about 10% lighter' : 'easy'} and build back.` };
  }
  if (low) return { kind: 'hold', sets, reps: Math.max(1, Math.min(ex.hi, minReps)), weight: top, why: `Same weight as last time.${tired}` };

  const allTop = reps.length >= Math.min(ex.sets, 2) && minReps >= ex.hi;
  if (allTop && (rir == null || rir >= 1)) {
    if (!canLoad) return { kind: 'up', sets, reps: minReps + 1, weight: top, why: `You got ${ex.hi} or more on every set. ${ex.next ? harder(ex) : 'Add a rep.'}` };
    const jump = rir != null && rir >= 3.5 ? 2 * step : step;
    return { kind: 'up', sets, reps: ex.lo, weight: roundTo(top + jump, step), why: `All sets hit ${ex.hi} reps${rir != null ? ` with about ${Math.round(rir)} left` : ''}. Add ${jump} kg and start again at ${ex.lo}.` };
  }
  if (allTop) return { kind: 'hold', sets, reps: ex.hi, weight: top, why: `You hit ${ex.hi} on every set but had nothing left. Repeat it once with a rep in reserve, then go up.` };

  if (minReps < ex.lo) {
    const prev = past[1];
    const prevTop = prev ? Math.max(...prev.sets.map((s) => s.weight ?? 0)) : null;
    const missedBefore = prev && prevTop >= top - 1e-9 && Math.min(...prev.sets.filter((s) => (s.weight ?? 0) >= prevTop - 1e-9).map((s) => s.reps ?? 0)) < ex.lo;
    if (missedBefore && canLoad && top > 0) {
      const w = Math.max(0, Math.min(top - step, roundTo(top * 0.9, step)));
      return { kind: 'down', sets, reps: ex.lo, weight: w, why: `Under ${ex.lo} reps two sessions in a row. Drop about 10% and build up again.` };
    }
    return { kind: 'hold', sets, reps: ex.lo, weight: top, why: `One set was under ${ex.lo} reps. Same weight, get ${ex.lo} on every set.` };
  }

  const stalled = isStalled(past);
  if (rir != null && rir >= 3.5 && canLoad && loaded(ex)) return { kind: 'up', sets, reps: Math.max(ex.lo, Math.min(ex.hi, minReps)), weight: roundTo(top + step, step), why: `You had about 4 reps left. That is too light, so add ${step} kg now.` };
  return {
    kind: 'up', sets, reps: Math.min(ex.hi, minReps + 1), weight: top, stalled,
    why: stalled
      ? 'No progress in the last four sessions. Try more rest between sets, one extra set, or a similar exercise for a few weeks.'
      : `Same weight, one more rep per set. At ${ex.hi} on every set the weight goes up.`,
  };
}

const harder = (ex) => { const n = CATALOG.find((c) => c.id === ex.next); return n ? `Time for the next step: ${n.name.toLowerCase()}.` : 'Pick a harder version instead of going longer.'; };

function isStalled(past) {
  if (past.length < 5) return false;
  const best = past.slice(0, 5).map((h) => bestE1rm(h.sets));
  return best.every((b) => b != null) && Math.max(...best.slice(0, 4)) <= best[4] * 1.005;
}

function suggestJump(ex, past, { away, low, sets }) {
  const last = past[0];
  const best = Math.max(0, ...past.slice(0, 8).flatMap((h) => h.sets.map((s) => s.cm ?? 0)));
  const beat = ex.measure && best ? { cm: best } : {};
  if (!last) return { kind: 'start', sets, reps: ex.lo, why: 'Every jump at full effort with a quiet landing. Stop the set when height or landing gets worse.' };
  if (away > 21) return { kind: 'down', sets: Math.max(2, ex.sets - 1), reps: ex.lo, ...beat, why: `${away} days since last time. Tendons need a gentle restart.` };
  if (low) return { kind: 'down', sets: Math.max(1, ex.sets - 1), reps: ex.lo, ...beat, why: 'Readiness is low. Keep it short and sharp, or move jumps to another day.' };
  const lastBest = Math.max(0, ...last.sets.map((s) => s.cm ?? 0));
  if (ex.measure && best && lastBest && lastBest < best * 0.92) return { kind: 'hold', sets: ex.sets, reps: ex.lo, ...beat, why: `Last session peaked ${Math.round((1 - lastBest / best) * 100)}% under your best. Rest fully between sets and do not add jumps.` };
  const doneSets = last.sets.length;
  const reps = Math.min(...last.sets.map((s) => s.reps ?? 0));
  if (reps < ex.hi) return { kind: 'up', sets: Math.max(1, Math.min(doneSets, 5)), reps: Math.max(ex.lo, reps + 1), ...beat, why: 'One more jump per set than last time.' };
  if (doneSets < 5) return { kind: 'up', sets: doneSets + 1, reps: ex.lo, ...beat, why: `${doneSets} × ${ex.hi} done. Add a set and go back to ${ex.lo} jumps.` };
  const next = CATALOG.find((c) => c.id === ex.next);
  return { kind: 'hold', sets: 4, reps: ex.lo, ...beat, why: next ? `You have built enough volume here. Try ${next.name.toLowerCase()} next.` : 'Enough volume. Work on height and stiffness, not more jumps.' };
}

/** The next set in the same session: the same again. A better weight is only offered, as `tip`. */
export function nextSet(ex, done, target) {
  if (ex.kind === 'time') return { secs: done.secs };
  if (ex.kind === 'jump') return { reps: done.reps };
  const w = done.weight ?? 0;
  if (done.warmup) return { weight: w, reps: target.reps ?? done.reps };
  const same = { weight: w, reps: done.reps };
  if (!(ex.inc > 0) || (!loaded(ex) && !w)) return same;
  if (done.rir != null && done.rir >= 4 && done.reps >= (target.reps ?? ex.lo)) return { ...same, tip: { weight: roundTo(w + ex.inc, ex.inc), reps: done.reps, why: 'That was easy' } };
  if (done.reps < ex.lo && w > 0) return { ...same, tip: { weight: Math.max(0, Math.min(w - ex.inc, roundTo(w * 0.93, ex.inc))), reps: ex.lo, why: `Under ${ex.lo} reps` } };
  return same;
}

export const contacts = (sets) => sets.reduce((a, s) => a + (s.warmup ? 0 : s.reps ?? 0), 0);
export const volume = (ex, sets) => (loaded(ex) ? sets.reduce((a, s) => a + (s.warmup ? 0 : (s.weight ?? 0) * (s.reps ?? 0) * (ex.kind === 'db' ? 2 : 1)), 0) : 0);
