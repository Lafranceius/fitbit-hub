import { expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { kvSet, openDb } from '../src/db.js';
import type { Client } from '../src/google/client.js';
import { Syncer } from '../src/sync.js';

it('opening the app fetches only recent key data, and not twice in a row', async () => {
  const db = openDb(':memory:');
  kvSet(db, 'google_tokens', { access_token: 'a', refresh_token: 'r', expires_at: Date.now() + 1e7, scope: '' });
  const calls: string[] = [];
  const client = { get: async (p: string) => { calls.push(p); return {}; }, post: async (p: string) => { calls.push(p); return {}; } } as unknown as Client;
  const s = new Syncer(loadConfig({ TZ: 'UTC', DB_PATH: ':memory:' }), db, client);
  await s.sync('first');
  const full = calls.length;
  calls.length = 0;
  await s.quickSync();
  expect(calls.length).toBeGreaterThan(10);
  expect(calls.length).toBeLessThan(25);
  expect(calls.some((c) => c.includes('/food/'))).toBe(false);
  expect(calls.filter((c) => c.includes('/heart-rate/dataPoints:rollUp')).length).toBe(2);
  calls.length = 0;
  await s.quickSync();
  expect(calls.length).toBe(0);
  await s.sync('timer');
  expect(calls.length).toBeGreaterThan(25);
  expect(full).toBeGreaterThan(25);
});
