// Thin Google Health API client: throttled (the per-user limit is 300 requests/minute),
// retries 429/5xx with exponential backoff + jitter, refreshes the token once on 401.
import type { Config } from '../config.js';
import type { DB } from '../db.js';
import { accessToken } from './oauth.js';

export const API_ROOT = 'https://health.googleapis.com';
const MIN_GAP_MS = 250; // ≈ 4 requests/second, under the 5/s per-user limit

export class ApiError extends Error {
  constructor(public status: number, public reason: string, message: string) {
    super(message);
  }
}

let lastRequest = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function throttle() {
  const wait = lastRequest + MIN_GAP_MS - Date.now();
  lastRequest = Math.max(Date.now(), lastRequest + MIN_GAP_MS);
  if (wait > 0) await sleep(wait);
}

export interface Client {
  get<T = unknown>(path: string, query?: Record<string, string | undefined>): Promise<T>;
  post<T = unknown>(path: string, body: unknown): Promise<T>;
}

export function makeClient(cfg: Config, db: DB): Client {
  async function call<T>(method: 'GET' | 'POST', path: string, query?: Record<string, string | undefined>, body?: unknown): Promise<T> {
    const url = new URL(path, API_ROOT);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== '') url.searchParams.set(k, v);

    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      await throttle();
      const token = await accessToken(cfg, db);
      const res = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30000),
      }).catch((e: Error) => {
        if (attempt < 3) return null; // network blip: retry
        throw e;
      });
      if (!res) {
        await sleep(1000 * 2 ** attempt + Math.random() * 500);
        continue;
      }
      if (res.ok) return (await res.json()) as T;

      if (res.status === 401 && !refreshed) {
        refreshed = true;
        await accessToken(cfg, db, true);
        continue;
      }
      if ([408, 429, 500, 502, 503, 504].includes(res.status) && attempt < 4) {
        const retryAfter = Number(res.headers.get('retry-after'));
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000 * 2 ** attempt + Math.random() * 1000);
        continue;
      }
      const text = await res.text();
      let reason = '';
      let message = text.slice(0, 400);
      try {
        const j = JSON.parse(text) as { error?: { message?: string; status?: string; details?: { reason?: string }[] } };
        reason = j.error?.details?.find((d) => d.reason)?.reason ?? j.error?.status ?? '';
        message = j.error?.message ?? message;
      } catch { /* not JSON */ }
      throw new ApiError(res.status, reason, `${method} ${url.pathname}: ${res.status} ${reason} ${message}`.trim());
    }
  }
  return {
    get: (path, query) => call('GET', path, query),
    post: (path, body) => call('POST', path, undefined, body),
  };
}
