import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// A stand-in for the Scriptable app: enough to run the widget and read what it draws.
async function run(family: string | null, answer: () => unknown, keys = true, typed = ['', '']) {
  const lines: string[] = [];
  const asked: Record<string, string>[] = [];
  const store = new Map<string, string>(keys ? [['fitbit-hub-id', 'i'], ['fitbit-hub-secret', 's']] : []);
  class ListWidget { addText(t: string) { lines.push(t); return { centerAlignText() {} }; } addSpacer() {} async presentMedium() {} }
  class Alert { addTextField() {} addSecureTextField() {} addAction() {} addCancelAction() {} async presentAlert() { return 0; } textFieldValue(i: number) { return typed[i]; } }
  class Request { headers = {}; response = { statusCode: 403 }; constructor(public url: string) {} async loadJSON() { asked.push({ url: this.url, ...this.headers }); return answer(); } }
  const Color = Object.assign(class { constructor(public hex: string) {} }, { white: () => null });
  const src = readFileSync('public/widget.txt', 'utf8').replace('__ORIGIN__', 'https://hub.example.test');
  const AsyncFunction = (async () => {}).constructor as new (...a: string[]) => (...a: unknown[]) => Promise<void>;
  await new AsyncFunction('ListWidget', 'Alert', 'Request', 'Color', 'Font', 'Keychain', 'Script', 'config', src)(ListWidget, Alert, Request, Color, { boldSystemFont() {}, systemFont() {} },
    { contains: (k: string) => store.has(k), get: (k: string) => store.get(k), set: (k: string, v: string) => store.set(k, v) }, { setWidget() {}, complete() {} }, { runsInWidget: family !== null, widgetFamily: family });
  return { lines, asked, store };
}
const data = { readiness: 72, plan: 'Jump training', detail: 'Fresh legs', steps: 4200, heart: { bpm: 61, at: Date.now() - 300_000 }, bed: '22:15' };

it('draws every size, with the age of the heart rate', async () => {
  const small = await run('small', () => data);
  expect(small.lines).toEqual(['READINESS', '72', 'Jump training', '4200 steps', '61 bpm, 5 min ago']);
  expect(small.asked[0]).toEqual({ url: 'https://hub.example.test/api/widget', 'CF-Access-Client-Id': 'i', 'CF-Access-Client-Secret': 's' });
  expect((await run('medium', () => ({ ...data, readiness: null, heart: null }))).lines).toContain('Learning');
  for (const f of ['accessoryInline', 'accessoryCircular', 'accessoryRectangular']) expect((await run(f, () => data)).lines.join()).toContain('72');
});
it('says what is wrong, and cleans pasted keys', async () => {
  expect((await run('small', () => data, false)).lines.join()).toContain('run this once');
  expect((await run('small', () => { throw new Error('html'); })).lines.join()).toContain('Login refused');
  const r = await run(null, () => data, false, ['CF-Access-Client-Id: abc.access ', ' CF-Access-Client-Secret: xyz']);
  expect([...r.store.values()]).toEqual(['abc.access', 'xyz']);
});
