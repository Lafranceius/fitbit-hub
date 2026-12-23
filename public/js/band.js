// The band has no screen, so these cards stand in for it: sessions it noticed, logging one
// afterwards, and the daily journal.
import { $, api, esc, fmt } from './app.js';
import { MODES, SPORTS, logPast, sportOf } from './live.js';
import { SET_MODES } from './strength.js';

const options = (sel) => `<optgroup label="Main">${MODES.map((s) => `<option value="${s.id}" ${s.id === sel ? 'selected' : ''}>${s.name}</option>`).join('')}</optgroup><optgroup label="Other">${SPORTS.filter((s) => !MODES.includes(s)).map((s) => `<option value="${s.id}" ${s.id === sel ? 'selected' : ''}>${s.name}</option>`).join('')}</optgroup>`;
const effort = '<label class="field"><span>How hard, 1–10</span><select name="rpe"><option value="">Choose</option>' + ['1 very easy', '2', '3 easy', '4', '5 moderate', '6', '7 hard', '8', '9', '10 everything'].map((t, i) => `<option value="${i + 1}">${t}</option>`).join('') + '</select></label>';

/** Saves the form, or opens the set logger when the person wants to add sets. */
async function submit(form, start, end, after) {
  const mode = form.elements.mode.value;
  const rpe = Number(form.elements.rpe.value) || null;
  const a = { sport: mode, name: sportOf(mode).name, startedAt: start, endedAt: end, rpe };
  const msg = $('.msgline', form);
  if (form.dataset.sets === '1') { await logPast(a, true); return; }
  if (!rpe) { msg.textContent = 'Choose how hard it was first.'; return; }
  msg.textContent = (await logPast(a, false)) ? 'Saved.' : 'Saved on this phone. It is sent when you have signal.';
  setTimeout(after, 700);
}
const buttons = '<div class="row-btns"><button class="btn primary" data-go="0">Save</button><button class="btn" data-go="1">Add sets</button></div><p class="small muted msgline" aria-live="polite"></p>';
function wire(form, span, after) {
  const show = () => { $('[data-go="1"]', form).hidden = !SET_MODES.includes(form.elements.mode.value); };
  form.elements.mode.onchange = show;
  show();
  form.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => { form.dataset.sets = b.dataset.go; }));
  form.onsubmit = (e) => { e.preventDefault(); const s = span(); if (s) submit(form, s[0], s[1], after); };
}

/** One tap on the mode saves it. Effort is worked out from heart rate when nobody rates it. */
export function drawNoticed(box, list, again) {
  box.innerHTML = list.map((n, i) => {
    const first = [...MODES].sort((a, b) => (b.id === n.guess) - (a.id === n.guess));
    return `<section class="card asked" data-n="${i}"><div class="card-head"><h2>What was this?</h2><button type="button" class="linkbtn" data-no>Not training</button></div>
    <p class="small muted">${Math.round((n.end - n.start) / 60_000)} min, ${fmt.dayTime(n.start)}${n.avg ? `, average ${n.avg} bpm` : ''}. One tap saves it.</p>
    <div class="modes">${first.map((m) => `<button data-mode="${m.id}">${m.icon}<span>${m.name}</span></button>`).join('')}</div><p class="small muted msgline" aria-live="polite"></p>
    <details><summary class="small muted">Something else, or add effort and sets</summary><form style="margin-top:.7rem"><div class="grid2"><label class="field"><span>Mode</span><select name="mode">${options(n.guess ?? 'gym')}</select></label>${effort}</div>${buttons}</form></details></section>`;
  }).join('');
  box.querySelectorAll('.asked').forEach((f) => {
    const n = list[Number(f.dataset.n)];
    wire($('form', f), () => [n.start, n.end], again);
    f.querySelectorAll('[data-mode]').forEach((b) => (b.onclick = async () => {
      f.querySelectorAll('[data-mode]').forEach((x) => { x.disabled = true; });
      const ok = await logPast({ sport: b.dataset.mode, name: sportOf(b.dataset.mode).name, startedAt: n.start, endedAt: n.end, rpe: null }, false);
      $('.msgline', f).textContent = ok ? `Saved as ${sportOf(b.dataset.mode).name.toLowerCase()}.` : 'Saved on this phone. It is sent when you have signal.';
      setTimeout(again, 900);
    }));
    $('[data-no]', f).onclick = async () => { await api('/api/band/dismiss', { method: 'POST', body: JSON.stringify({ start: n.start }) }); f.remove(); };
  });
}

export function drawPastForm(box) {
  const now = new Date(Date.now() - 3600_000);
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  box.innerHTML = `<details class="card"><summary><b>Log one you already did</b></summary><form>
    <div class="grid2"><label class="field"><span>Mode</span><select name="mode">${options('beach-volleyball')}</select></label>${effort}
    <label class="field"><span>Started</span><input type="datetime-local" name="at" value="${local}" required></label><label class="field"><span>Minutes</span><input type="number" name="min" min="1" max="600" value="60" required></label></div>${buttons}</form></details>`;
  const f = $('form', box);
  wire(f, () => {
    const start = new Date(f.elements.at.value).getTime();
    const end = start + Number(f.elements.min.value) * 60_000;
    if (!Number.isFinite(end) || end > Date.now() + 60_000) { $('.msgline', f).textContent = 'That ends in the future. Check the start time and minutes.'; return null; }
    return [start, end];
  }, () => drawPastForm(box));
}

export function drawJournal(box, d) {
  const j = d.journal ?? { tags: [], sore: null };
  const sore = ['None', 'A little', 'Sore', 'Very sore'];
  const paint = () => {
    const said = [j.sore == null ? '' : `Soreness: ${sore[j.sore].toLowerCase()}`, ...j.tags.map((k) => d.tags[k])].filter(Boolean).join(', ');
    const open = $('details', box)?.open;
    box.innerHTML = `<details class="card fold" ${open ? 'open' : ''}><summary><span class="grow"><b>How is today?</b><span class="meta">${esc(said) || 'Optional: soreness, alcohol, stress and more'}</span></span></summary>
      <div class="small muted">Sore muscles</div><div class="chips wrap">${sore.map((t, i) => `<button data-sore="${i}" aria-pressed="${j.sore === i}">${t}</button>`).join('')}</div>
      <div class="small muted">Today I had</div><div class="chips wrap">${Object.entries(d.tags).map(([k, t]) => `<button data-tag="${k}" aria-pressed="${j.tags.includes(k)}">${esc(t)}</button>`).join('')}</div><p class="small muted"><span id="jmsg" aria-live="polite"></span> <a href="/progress">What affects you</a></p></details>`;
    const put = async () => { paint(); try { await api('/api/journal', { method: 'PUT', body: JSON.stringify(j) }); $('#jmsg', box).textContent = 'Saved.'; } catch { $('#jmsg', box).textContent = 'Not saved. Try again with signal.'; } };
    box.querySelectorAll('[data-sore]').forEach((b) => (b.onclick = () => { const v = Number(b.dataset.sore); j.sore = j.sore === v ? null : v; put(); }));
    box.querySelectorAll('[data-tag]').forEach((b) => (b.onclick = () => { const k = b.dataset.tag; j.tags = j.tags.includes(k) ? j.tags.filter((x) => x !== k) : [...j.tags, k]; put(); }));
  };
  paint();
}
