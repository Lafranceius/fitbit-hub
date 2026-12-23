import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { listRoutines } from '../src/train.js';

const env = { PUBLIC_URL: 'http://localhost:1', TZ: 'UTC', DB_PATH: ':memory:' };

it('the Claude app can read a summary and save a routine', async () => {
  const db = openDb(':memory:');
  const app = createApp({ cfg: loadConfig(env), db, syncer: null, publicDir: 'public' });
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL('http://localhost:1/mcp'), { fetch: async (u, i) => app.request(String(u), { ...i, headers: { ...Object.fromEntries(new Headers(i?.headers)), origin: 'https://claude.ai' } }) }));
  expect(client.getInstructions()).toContain('get_training_summary');
  expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['get_training_summary', 'get_day', 'get_activities', 'get_daily_trends', 'list_exercises', 'save_routine']);
  const call = async (name: string, args = {}) => (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  expect((await call('get_training_summary')).content[0]!.text).toContain('Weekly goals');
  expect((await call('get_daily_trends')).content[0]!.text).toBe('No band data yet.'); // never demo numbers
  expect((await call('save_routine', { name: 'Bad', items: [{ id: 'nope', sets: 1, lo: 1, hi: 1 }] })).isError).toBe(true);
  await call('save_routine', { name: 'Jump day', items: [{ id: 'box-jump', sets: 3, lo: 3, hi: 5 }] });
  expect(listRoutines(db)[0]).toMatchObject({ name: 'Jump day', own: true });
});

it('is closed without Access and to other sites', async () => {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  const locked = createApp({ cfg: loadConfig({ ...env, CF_ACCESS_TEAM_DOMAIN: 'x.cloudflareaccess.com', CF_ACCESS_AUD: 'a' }), db: openDb(':memory:'), syncer: null, publicDir: 'public' });
  expect((await locked.request('/mcp', { method: 'POST', body, headers: { ...headers, origin: 'https://claude.ai' } })).status).toBe(403);
  const open = createApp({ cfg: loadConfig(env), db: openDb(':memory:'), syncer: null, publicDir: 'public' });
  expect((await open.request('/mcp', { method: 'POST', body, headers: { ...headers, origin: 'https://evil.test' } })).status).toBe(403);
  expect((await open.request('/api/routines/x', { method: 'DELETE', headers: { origin: 'https://claude.ai' } })).status).toBe(403);
});
