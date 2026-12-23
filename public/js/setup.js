// One page that walks through everything only the person can do, on the phone they do it on.
import { $, api, esc } from './app.js';
import { bluetoothSupported } from './heart.js';

export async function viewSetup(main) {
  $('#title').textContent = 'Set up this phone';
  $('#datenav').innerHTML = '';
  document.title = 'Set up · Fitbit Hub';
  const d = await api('/api/ai');
  const android = /Android/i.test(navigator.userAgent);
  const installed = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const ok = (yes, t) => `<span class="badge ${yes ? 'ok' : 'off'}">${t}</span>`;
  const host = location.host;
  main.innerHTML = `
    <section class="card setup"><div class="card-head"><h2>1. App on your Home Screen</h2>${ok(installed, installed ? 'done' : 'not yet')}</div>
      ${android ? '<ol><li>In Chrome, open the ⋮ menu.</li><li>Tap <b>Add to Home screen</b>, then <b>Install</b>.</li></ol>'
    : '<ol><li>Open this site in <b>Safari</b>.</li><li>Tap <b>Share</b> (the square with an arrow).</li><li>Tap <b>Add to Home Screen</b>, keep <b>Open as Web App</b> on if you see it, then <b>Add</b>.</li><li>Open it from the new icon and log in once.</li></ol>'}</section>
    <section class="card setup"><div class="card-head"><h2>2. See your heart rate live</h2>${ok(bluetoothSupported(), bluetoothSupported() ? 'this browser works' : 'not in this browser')}</div>
      <p class="small">The band can send your heart rate straight to this app while you train. It is off until you turn it on. You can skip this: without it, heart rate is filled in after the band syncs.</p>
      <ol><li>Open Google's <b>Google Health</b> app, the one you paired the band with.</li><li>Tap <b>Connections</b>, then <b>Fitbit Air</b>, then <b>Share heart rate</b>. It uses more of the band's battery.</li>
      ${android ? '<li>Come back here in Chrome.</li>' : `<li>Safari and the Home Screen app cannot use Bluetooth. Install the free browser <b>Bluefy</b> from the App Store and open <b>${esc(host)}</b> in it.</li>`}
      <li>Tap <b>Live</b>, then <b>Connect band</b>, and pick your Fitbit.</li></ol></section>
    ${android ? '' : `<section class="card setup"><div class="card-head"><h2>3. Widget</h2></div>
      <p class="small">Shows readiness, today's session, steps and your last heart rate. iPhone decides when it updates, often every 15 minutes or more, so it is not live.</p>
      <ol><li>On a computer, open Cloudflare <b>Zero Trust</b> → <b>Access controls</b> → <b>Service credentials</b> → <b>Service Tokens</b>. Create one named <b>widget</b>. Keep the page open: the secret is shown once.</li>
      <li>Go to <b>Access controls</b> → <b>Applications</b> and edit the app for <b>${esc(host)}</b>. Add a policy with action <b>Service Auth</b> that includes the service token <b>widget</b>. Save.</li>
      <li>Install <b>Scriptable</b> from the App Store.</li>
      <li><button class="btn primary" id="copyw">Copy the widget</button></li>
      <li>In Scriptable, tap <b>+</b>, paste, and name it <b>Fitbit Hub</b>.</li>
      <li>Tap ▶ and paste the Client ID and Client Secret. You should see your numbers.</li>
      <li>Hold the Home Screen, tap <b>Edit</b> → <b>Add Widget</b> → <b>Scriptable</b>. Hold the new widget, tap <b>Edit Widget</b>, and choose <b>Fitbit Hub</b> as the script.</li></ol>
      <p class="small muted">The token can only read these widget numbers and the pace of a run in progress. It cannot open the rest of your data.</p></section>`}
    <section class="card setup"><div class="card-head"><h2>${android ? 3 : 4}. Claude</h2></div>
      <ol><li>In Cloudflare, edit the same application. Under <b>Advanced settings</b>, turn on <b>Managed OAuth</b> and allow <code>https://claude.ai/api/mcp/auth_callback</code>.</li>
      <li>On <a href="https://claude.ai/customize/connectors" target="_blank" rel="noopener">claude.ai</a>, add a custom connector with <code>${esc(d.connectorUrl)}</code></li></ol></section>`;
  $('#copyw')?.addEventListener('click', async (e) => {
    try {
      // Safari only allows copying right after a tap, so the text is handed over as a promise.
      const text = fetch('/widget.txt').then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.text(); }).then((t) => t.replace('__ORIGIN__', location.origin));
      if (window.ClipboardItem) await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text.then((t) => new Blob([t], { type: 'text/plain' })) })]);
      else await navigator.clipboard.writeText(await text);
      e.target.textContent = 'Copied';
    } catch { e.target.textContent = 'Could not copy. Try again.'; }
  });
}
