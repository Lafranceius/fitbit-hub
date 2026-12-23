// Alarm times. No DOM, so it can be tested.
/** Minutes from now until it rings next. `day` 0 is Monday. */
export function minutesUntil(a, now = new Date()) {
  const today = (now.getDay() + 6) % 7;
  const at = a.hour * 60 + a.minute - (now.getHours() * 60 + now.getMinutes());
  const inDays = (d) => { const n = (d - today + 7) % 7; return n === 0 && at <= 0 ? 7 : n; };
  const n = a.days.length ? Math.min(...a.days.map(inDays)) : at <= 0 ? 1 : 0;
  return n * 1440 + at;
}
