// Getting stronger and jumping higher: length and intensity per mode, records, sets per muscle group.
import { $, api, esc, fmt } from './app.js';
import { columnChart, lineChart } from './charts.js';
import { sportOf } from './live.js';

const signed = (v) => `${v > 0 ? '+' : ''}${fmt.one(v)}`;

export async function viewProgress(main) {
  $('#title').textContent = 'Progress';
  $('#datenav').innerHTML = '';
  document.title = 'Progress · Fitbit Hub';
  const d = await api('/api/progress');
  const jumps = d.exercises.filter((e) => e.jump);
  const rest = d.exercises.filter((e) => !e.jump);
  const row = (e) => `<details class="exrow" data-ex="${esc(e.id)}"><summary><span class="grow"><b>${esc(e.name)}</b><span class="meta num">best ${fmt.one(e.best)} ${esc(e.unit)}${e.change ? ` · ${signed(e.change)} since the first time` : ''}</span></span>${e.record ? '<span class="badge ok">new record</span>' : ''}</summary><div class="plot"></div></details>`;
  main.innerHTML = `
    <section class="card"><div class="card-head"><h2>Last 7 days</h2></div>
      ${d.modes.length ? `<ul class="list">${d.modes.map((m) => `<li><div class="grow"><div class="title">${sportOf(m.mode).icon} ${esc(sportOf(m.mode).name)}</div><div class="meta num">${m.sessions} × · ${m.minutes} min${m.effort ? ` · effort ${fmt.one(m.effort)}/10` : ''}</div></div><b class="num">${m.load}</b></li>`).join('')}</ul><p class="small muted">The number is training load: effort × minutes. Sessions you did not rate use heart rate instead.</p>` : '<p class="muted small">Nothing in the last 7 days. Start a session under Live.</p>'}
      ${d.weeks.some((w) => w.load) ? '<h3>Load per week</h3><div id="weeks"></div>' : ''}</section>
    <section class="card"><div class="card-head"><h2>Jumps</h2><a href="/live?sport=plyometrics">Jump</a></div>${jumps.length ? jumps.map(row).join('') : '<p class="muted small">Log a vertical, approach or broad jump with its height or length in cm. Test it every week or two, when you are fresh.</p>'}</section>
    <section class="card"><div class="card-head"><h2>Strength and skills</h2></div>${rest.length ? rest.map(row).join('') : '<p class="muted small">Log sets in gym, calisthenics or gymnastics to see this grow.</p>'}</section>
    ${d.groups.length ? `<section class="card"><div class="card-head"><h2>Sets this week</h2></div><ul class="list">${d.groups.map((g) => `<li><span class="grow">${esc(g.name)}</span><b class="num">${g.sets}</b></li>`).join('')}</ul><p class="small muted">About 10 hard sets a week per muscle group is a common guide for getting stronger.</p></section>` : ''}
    <section class="card"><div class="card-head"><h2>What affects you</h2></div>${d.effects.length ? `<ul class="list">${d.effects.map((e) => `<li><span class="grow">After ${esc(e.label.toLowerCase())}, ${esc(e.name)}</span><b class="num">${signed(e.diff)} ${esc(e.unit)}</b></li>`).join('')}</ul><p class="small muted">The night after, compared with other days. A link, not proof.</p>` : '<p class="muted small">Fill in “How is today?” on the Today page. This needs 5 days with a tag and 5 without.</p>'}</section>`;
  if ($('#weeks')) columnChart($('#weeks'), { name: 'Load', height: 130, format: (v) => String(Math.round(v)), data: d.weeks.map((w) => { const t = new Date(w.end).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); return { label: `Week to ${t}`, short: t, value: w.load }; }) });
  main.querySelectorAll('.exrow').forEach((el) => el.addEventListener('toggle', () => {
    const box = $('.plot', el);
    if (!el.open || box.firstChild) return;
    const e = d.exercises.find((x) => x.id === el.dataset.ex);
    if (e.points.length < 2) { box.innerHTML = '<p class="muted small">The chart starts after the second session.</p>'; return; }
    lineChart(box, { name: `${e.name} (${e.unit})`, points: e.points, height: 140, format: (v) => fmt.one(v), xFormat: (t) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) });
  }));
}
