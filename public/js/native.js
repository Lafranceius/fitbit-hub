// The bridge to the iPhone app. In a normal browser `isNative` is false and nothing here runs.
const port = globalThis.window?.webkit?.messageHandlers?.hub ?? null;
export const isNative = Boolean(port);
/** Asks the app to do something. Resolves with its answer. */
export const native = (op, args = {}) => (port ? port.postMessage({ op, args }) : Promise.reject(new Error('not in the app')));

const subs = new Map();
export function onNative(type, fn) {
  if (!subs.has(type)) subs.set(type, new Set());
  subs.get(type).add(fn);
  return () => subs.get(type).delete(fn);
}
if (isNative) window.hubEvent = (type, data) => subs.get(type)?.forEach((fn) => fn(data));

/** Same methods as Engine, answered by the app. It keeps counting while this page sleeps. */
export class NativeEngine {
  constructor() { this.last = { active: false }; this.off = onNative('state', (s) => { this.last = s; this.onchange?.(s); }); }
  async start(a) { this.last = await native('start', a); return this.last; }
  state() { return this.last; }
  async refresh() { this.last = await native('state'); this.onchange?.(this.last); return this.last; }
  async command(a) { const r = await native('command', a); await this.refresh(); return r; }
  finish() { return native('finish'); }
  discard() { return native('discard'); }
  close() { this.off(); }
}
