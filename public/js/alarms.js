// Alarms on the iPhone, set from here. Only in the iPhone app: a website cannot ring a locked phone.
// The band's own alarm cannot be set by other apps, so it is not touched.
import { $, api, esc } from './app.js';
import { native } from './native.js';
import { minutesUntil } from './wake.js';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const LAST = 'alarm:last';
const two = (n) => String(n).padStart(2, '0');
const when = (a) => (a.days.length === 7 ? 'Every day' : a.days.length === 5 && !a.days.some((d) => d > 4) ? 'Weekdays' : a.days.length ? a.days.map((d) => DAYS[d]).join(', ') : 'Once');

export async function wakeChip(el) {
  try {
    const { alarms } = await native('alarms.list');
    const next = alarms.sort((a, b) => minutesUntil(a) - minutesUntil(b))[0];
    if (el) el.textContent = next ? `${two(next.hour)}:${two(next.minute)}` : 'Set alarm';
  } catch { /* the chip still links to the page */ }
}

export async function viewAlarms(main) {
  $('#title').textContent = 'Alarms';
  $('#datenav').innerHTML = '';
  document.title = 'Alarms · Fitbit Hub';
  const need = await api('/api/train').then((t) => t.settings.sleepNeedH).catch(() => 8);
  const time = localStorage.getItem(LAST) || '07:00';
  main.innerHTML = `
    <form class="card" id="new"><label class="field"><span>Wake up at</span><input type="time" name="time" value="${esc(time)}" required class="bigtime"></label>
      <div class="days">${DAYS.map((d, i) => `<button type="button" data-day="${i}" aria-pressed="false">${d}</button>`).join('')}</div>
      <p class="small muted" id="hint" aria-live="polite"></p>
      <button class="btn primary block big">Set alarm</button></form>
    <section class="card"><div class="card-head"><h2>Your alarms</h2></div><div id="list"></div></section>
    <p class="small muted">Rings on the iPhone, also on silent and in Focus. It does not vibrate the band: Google does not let other apps set the band's alarm. If the band has an alarm of its own in Google Health, it still goes off.</p>`;
  const form = $('#new');
  const picked = () => [...form.querySelectorAll('[aria-pressed="true"]')].map((b) => Number(b.dataset.day));
  const hint = () => {
    const [h, m] = form.elements.time.value.split(':').map(Number);
    if (!Number.isFinite(h)) return;
    const left = minutesUntil({ hour: h, minute: m, days: picked() });
    const bed = new Date(Date.now() + left * 60_000 - need * 3600_000);
    $('#hint').textContent = `${picked().length ? when({ days: picked() }) : 'Once'}, in ${Math.floor(left / 60)} h ${left % 60} min.${bed > Date.now() ? ` For ${need} h of sleep, be asleep by ${two(bed.getHours())}:${two(bed.getMinutes())}.` : ` That is less than the ${need} h of sleep you need.`}`;
  };
  form.querySelectorAll('[data-day]').forEach((b) => (b.onclick = () => { b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true')); hint(); }));
  form.elements.time.oninput = hint;
  hint();
  const draw = async () => {
    const { alarms, state } = await native('alarms.list');
    $('#list').innerHTML = state === 'unsupported' ? '<p class="small">Alarms need iOS 26 or newer.</p>'
      : state === 'denied' ? '<p class="small">Alarms are turned off for this app. <button class="linkbtn" id="opens">Open Settings</button></p>'
        : alarms.length ? `<ul class="list">${alarms.map((a) => `<li><div class="grow"><div class="title num" style="font-size:1.5rem">${two(a.hour)}:${two(a.minute)}</div><div class="meta">${when(a)}</div></div><button class="btn" data-off="${esc(a.id)}">Delete</button></li>`).join('')}</ul>` : '<p class="small muted">None set.</p>';
    $('#opens')?.addEventListener('click', () => native('settings'));
    $('#list').querySelectorAll('[data-off]').forEach((b) => (b.onclick = async () => { await native('alarms.cancel', { id: b.dataset.off }); draw(); }));
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const [hour, minute] = form.elements.time.value.split(':').map(Number);
    localStorage.setItem(LAST, form.elements.time.value);
    const b = $('.primary', form);
    b.disabled = true; // the iPhone may be asking for permission first
    const r = await native('alarms.set', { hour, minute, days: picked() }).finally(() => { b.disabled = false; });
    $('#hint').textContent = r.ok ? 'Set.' : r.error;
    draw();
  };
  await draw();
}
