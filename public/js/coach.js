// The coach: AI chat, AI-made sessions, and a copy button for people who already pay for a chat app.
import { $, api, esc } from './app.js';
import { CATALOG } from './strength.js';

const QUICK = ['What should I train today?', 'Review my last workout', 'How do I jump higher?', 'What weight should I use next?', 'Am I doing too much?', 'What am I missing for general fitness?'];
// Where questions go. `link` fills the message in; without it the message is copied and pasted once.
// To add an app: one line here and its id in AI_APPS in src/train.ts.
const APPS = {
  claude: { name: 'Claude', url: 'https://claude.ai/new', link: (m) => `https://claude.ai/new?q=${encodeURIComponent(m)}` },
  chatgpt: { name: 'ChatGPT', url: 'https://chatgpt.com/', link: (m) => `https://chatgpt.com/?q=${encodeURIComponent(m)}` },
  gemini: { name: 'Gemini', url: 'https://gemini.google.com/app' },
  other: { name: 'Another app' },
};
const LAST = 'coach:last';
const md = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/^[-*] /gm, '• ').replace(/\n/g, '<br>');

export async function viewCoach(main, params, switched = false) {
  $('#title').textContent = 'Coach';
  $('#datenav').innerHTML = '';
  document.title = 'Coach · Fitbit Hub';
  const [d, t] = await Promise.all([api('/api/ai'), api('/api/train')]);
  const ready = d.status.ready;
  // AIs set up on the server answer here in the app. The rest open their own app.
  const here = d.status.providers;
  const chosen = t.settings.aiApp === 'auto' && ready ? d.status.provider : t.settings.aiApp;
  const id = here.some((p) => p.id === chosen) || APPS[chosen] ? chosen : 'claude';
  const builtin = here.some((p) => p.id === id);
  const app = builtin ? here.find((p) => p.id === id) : id === 'other' ? { ...APPS.other, url: t.settings.aiUrl } : APPS[id];
  const linked = () => Boolean(localStorage.getItem('claude:linked'));
  const cost = (s) => s.free ? 'Runs on your own computer. Free.' : `$${s.usd < 0.01 ? s.usd.toFixed(4) : s.usd.toFixed(2)} of $${s.budgetUsd} used this month · ${s.calls} calls`;
  main.innerHTML = `
    <section class="card"><div class="label muted small">Today</div><h2 class="plan">${esc(t.plan.title)}</h2><p>${esc(t.plan.detail)}</p><p class="small muted">${t.plan.why.map(esc).join(' · ')}</p><a class="btn primary block" href="${esc(t.plan.link)}">${t.plan.kind === 'rest' || t.plan.kind === 'easy' ? 'Track a walk' : 'Start'}</a></section>
    ${id !== 'claude' ? '' : `<details class="card"><summary><b>${linked() ? 'Claude connector: on' : 'Let Claude save workouts here'}</b></summary>
      <p class="small">Until this is set up, your data is sent along with each question. With the connector, Claude reads it itself and can save workouts. No API key.</p>
      <ol class="small"><li>In Cloudflare Zero Trust, edit this app's Access application and turn on <b>Managed OAuth</b> under Advanced settings. Allow the redirect <code>https://claude.ai/api/mcp/auth_callback</code>.</li>
      <li>On claude.ai, open <a href="https://claude.ai/customize/connectors" target="_blank" rel="noopener">Connectors</a>, add a custom connector named <b>Fitbit Hub</b> with this address: <code>${esc(d.connectorUrl)}</code></li><li>Sign in when it asks.</li></ol>
      <button class="btn" id="linked">${linked() ? 'Turn off' : 'It is connected'}</button></details>`}
    <section class="card"><div class="card-head"><h2>Ask</h2>${builtin && d.messages.length ? '<button class="linkbtn" id="clear">Clear chat</button>' : ''}</div>
      <label class="field"><span>Ask with</span><select id="app">${[...here.map((p) => [p.id, `${p.name}, here in the app (${p.model})`]), ...Object.entries(APPS).map(([k, a]) => [k, `${a.name}${k === 'other' ? '' : ' app'}`])].map(([k, n]) => `<option value="${k}" ${k === id ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
      ${id === 'other' ? `<label class="field"><span>Its web address</span><input type="url" id="appurl" placeholder="https://" value="${esc(t.settings.aiUrl)}"></label>` : ''}
      <div id="sent" aria-live="polite"></div>
      <div class="chat" id="chat" aria-live="polite">${!builtin ? '' : d.messages.map((m) => `<div class="msg ${m.role}">${md(m.text)}</div>`).join('')}</div>
      <div class="chips">${QUICK.map((q) => `<button data-q="${esc(q)}">${esc(q)}</button>`).join('')}</div>
      <form id="ask"><input type="text" id="q" maxlength="1500" placeholder="Ask about training, jumping, recovery" aria-label="Question" autocomplete="off"><button class="btn primary">${builtin ? 'Send' : 'Ask'}</button></form>
      <div class="row-btns" style="margin-top:.6rem"><button class="btn" id="make">Make me a session</button><button class="btn" id="copy">Copy my data</button></div>
      <div id="made"></div>
      <p class="small muted" id="cost">${builtin ? cost(d.status) : ''}</p></section>
    <details class="card"><summary>What is sent to the AI</summary><p class="small muted">${builtin ? `Only this text, your question and the last few messages go to ${id === 'builtin' ? 'Anthropic' : id === 'openai' ? 'OpenAI' : 'the AI on your own computer'}.` : `This text and your question go to ${esc(app.name)}.${id === 'claude' ? ' With the connector, Claude can also look up your tracked activities with your notes, and daily numbers from the band.' : ''}`} No name and no GPS tracks.</p><pre class="json">${esc(d.summary)}</pre></details>`;

  let busy = false;
  const run = async (fn) => {
    if (busy) return;
    busy = true;
    main.querySelectorAll('#ask button, #make, .chips button').forEach((b) => (b.disabled = true));
    try { await fn(); } finally { busy = false; main.querySelectorAll('#ask button, #make, .chips button').forEach((b) => (b.disabled = false)); }
  };
  const say = (role, html) => { const m = document.createElement('div'); m.className = `msg ${role}`; m.innerHTML = html; $('#chat').append(m); m.scrollIntoView({ block: 'nearest' }); return m; };
  const message = (text) => (id === 'claude' && linked() ? `Use my Fitbit Hub connector. ${text}` : `${d.role}\n\nMy data:\n${d.summary}\n\nMy question: ${text}`);
  const hand = async (text) => {
    localStorage.setItem(LAST, text);
    const box = $('#sent');
    if (!app.url) { box.innerHTML = '<p class="small">Add the web address of the app first.</p>'; return; }
    const m = message(text);
    const filled = app.link?.(m);
    const url = filled && filled.length <= 8000 ? filled : app.url;
    let copied = true;
    try { await navigator.clipboard.writeText(m); } catch { copied = false; }
    window.open(url, '_blank', 'noopener');
    const how = url === filled ? `Your message is filled in. Press send if it has not gone already.${copied ? ' It is also copied, in case the box is empty.' : ''}` : copied ? 'Your message is copied. Paste it and send.' : 'Could not copy. Use the text under “What is sent to the AI”.';
    box.innerHTML = `<p class="small">${how} <a href="${esc(url)}" target="_blank" rel="noopener">Open ${esc(app.name)}</a></p>`;
  };
  const ask = (text) => run(async () => {
    if (!builtin) return hand(text);
    localStorage.setItem(LAST, text);
    say('user', md(text));
    const m = say('assistant', '<span class="muted">Thinking…</span>');
    try { const r = await api('/api/ai/ask', { method: 'POST', body: JSON.stringify({ text }) }); m.innerHTML = md(r.text); $('#cost').textContent = cost(r.status); } catch (e) { m.innerHTML = `<span class="muted">${esc(e.message)}</span>`; }
  });
  const make = () => run(async () => {
    if (!builtin) return hand(`Make me a gym session${id === 'claude' && linked() ? ' and save it as a routine' : ''}. ${$('#q').value || 'Pick what suits today.'}`);
    const box = $('#made');
    box.innerHTML = '<p class="muted small">Writing a session…</p>';
    try {
      const { routine: r, status } = await api('/api/ai/routine', { method: 'POST', body: JSON.stringify({ text: $('#q').value }) });
      $('#cost').textContent = cost(status);
      const name = (id) => CATALOG.find((c) => c.id === id)?.name ?? id;
      box.innerHTML = `<div class="target"><b>${esc(r.name)}</b><span class="small">${esc(r.note)}</span><ul class="small">${r.items.map((i) => `<li>${esc(name(i.id))}: ${i.sets} × ${i.lo}–${i.hi}</li>`).join('')}</ul><button class="btn primary" id="keep">Save to my routines</button></div>`;
      $('#keep').onclick = async () => { await api(`/api/routines/${r.id}`, { method: 'PUT', body: JSON.stringify(r) }); box.innerHTML = '<p class="small">Saved. <a href="/live?sport=gym">Open routines</a></p>'; };
    } catch (e) { box.innerHTML = `<p class="muted small">${esc(e.message)}</p>`; }
  });
  $('#ask').onsubmit = (e) => { e.preventDefault(); const q = $('#q').value.trim(); if (q) { $('#q').value = ''; ask(q); } };
  main.querySelectorAll('[data-q]').forEach((b) => (b.onclick = () => ask(b.dataset.q)));
  $('#make').onclick = make;
  $('#linked')?.addEventListener('click', () => { if (linked()) localStorage.removeItem('claude:linked'); else localStorage.setItem('claude:linked', '1'); viewCoach(main, params); });
  const change = async (body) => {
    try { await api('/api/train/settings', { method: 'PUT', body: JSON.stringify(body) }); } catch (e) { $('#sent').innerHTML = `<p class="small">${esc(e.message)}</p>`; return; }
    await viewCoach(main, new URLSearchParams(), true);
  };
  $('#app').onchange = (e) => change({ aiApp: e.target.value });
  $('#appurl')?.addEventListener('change', (e) => change({ aiUrl: e.target.value }));
  const last = localStorage.getItem(LAST);
  if (switched && last && (builtin || app.url)) {
    $('#sent').innerHTML = `<button class="btn block" id="resend">Send my last question to ${esc(app.name)}</button><p class="small muted">“${esc(last)}”</p>`;
    $('#resend').onclick = () => { $('#sent').innerHTML = ''; ask(last); };
  }
  $('#clear')?.addEventListener('click', async () => { await api('/api/ai/messages', { method: 'DELETE' }); $('#chat').innerHTML = ''; });
  $('#copy').onclick = async (e) => {
    const text = `${d.role}\n\nMy data:\n${d.summary}\n\nMy question: ${$('#q').value}`;
    try { await navigator.clipboard.writeText(text); e.target.textContent = 'Copied'; } catch { e.target.textContent = 'Could not copy. Open the text below.'; }
  };
  if (params.get('make')) { $('#q').placeholder = 'What kind of session? e.g. 30 min, dumbbells only'; $('#q').focus(); }
}
