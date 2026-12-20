// Google OAuth 2.0 web-server flow (with PKCE) for the Google Health API.
// Tokens live only in the SQLite database on the server (kv table), never in the browser.
import { createHash, randomBytes } from 'node:crypto';
import type { Config } from '../config.js';
import { kvDelete, kvGet, kvSet, type DB } from '../db.js';
import { ALL_READ_SCOPES } from './catalog.js';

export const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
export const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
export const REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';

export interface StoredTokens {
  access_token: string;
  refresh_token?: string;
  expires_at: number; // ms epoch
  scope: string;
  connected_at: number;
}

interface PendingAuth {
  state: string;
  verifier: string;
  created_at: number;
}

const TOKENS_KEY = 'google_tokens';
const PENDING_KEY = 'oauth_pending';
const AUTH_ERROR_KEY = 'google_auth_error';

const b64url = (b: Buffer) => b.toString('base64url');

export const redirectUri = (cfg: Config) => `${cfg.publicUrl}/oauth/callback`;

export function buildAuthUrl(cfg: Config, db: DB): string {
  const state = b64url(randomBytes(24));
  const verifier = b64url(randomBytes(48));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  kvSet(db, PENDING_KEY, { state, verifier, created_at: Date.now() } satisfies PendingAuth);
  const params = new URLSearchParams({
    client_id: cfg.googleClientId,
    redirect_uri: redirectUri(cfg),
    response_type: 'code',
    scope: ALL_READ_SCOPES.join(' '),
    access_type: 'offline', // needed for a refresh token
    prompt: 'consent', // always hand out a fresh refresh token on (re)connect
    include_granted_scopes: 'true',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  return `${AUTH_ENDPOINT}?${params}`;
}

async function tokenRequest(body: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(body),
    signal: AbortSignal.timeout(15000),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const err = new Error(`token endpoint: ${res.status} ${String(json.error ?? '')} ${String(json.error_description ?? '')}`.trim());
    (err as Error & { oauthError?: string }).oauthError = String(json.error ?? '');
    throw err;
  }
  return json;
}

export async function handleCallback(cfg: Config, db: DB, code: string, state: string): Promise<StoredTokens> {
  const pending = kvGet<PendingAuth>(db, PENDING_KEY);
  kvDelete(db, PENDING_KEY);
  if (!pending || pending.state !== state || Date.now() - pending.created_at > 15 * 60 * 1000) {
    throw new Error('OAuth state did not match or expired. Start the connection again.');
  }
  const json = await tokenRequest({
    code,
    client_id: cfg.googleClientId,
    client_secret: cfg.googleClientSecret,
    redirect_uri: redirectUri(cfg),
    grant_type: 'authorization_code',
    code_verifier: pending.verifier,
  });
  const previous = kvGet<StoredTokens>(db, TOKENS_KEY);
  const tokens: StoredTokens = {
    access_token: String(json.access_token),
    refresh_token: (json.refresh_token as string | undefined) ?? previous?.refresh_token,
    expires_at: Date.now() + Number(json.expires_in ?? 3600) * 1000,
    scope: String(json.scope ?? ''),
    connected_at: Date.now(),
  };
  kvSet(db, TOKENS_KEY, tokens);
  kvDelete(db, AUTH_ERROR_KEY);
  return tokens;
}

export function getTokens(db: DB): StoredTokens | undefined {
  return kvGet<StoredTokens>(db, TOKENS_KEY);
}

export function authError(db: DB): string | undefined {
  return kvGet<string>(db, AUTH_ERROR_KEY);
}

export function grantedScopes(db: DB): Set<string> {
  return new Set((getTokens(db)?.scope ?? '').split(/\s+/).filter(Boolean));
}

let refreshing: Promise<string> | null = null;

/** A valid access token, refreshing it when it is about to expire. Throws if not connected. */
export async function accessToken(cfg: Config, db: DB, forceRefresh = false): Promise<string> {
  const t = getTokens(db);
  if (!t) throw new Error('not connected');
  if (!forceRefresh && t.expires_at - 90_000 > Date.now()) return t.access_token;
  if (!t.refresh_token) throw new Error('no refresh token; reconnect');
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      const json = await tokenRequest({
        client_id: cfg.googleClientId,
        client_secret: cfg.googleClientSecret,
        refresh_token: t.refresh_token!,
        grant_type: 'refresh_token',
      });
      const next: StoredTokens = {
        ...t,
        access_token: String(json.access_token),
        refresh_token: (json.refresh_token as string | undefined) ?? t.refresh_token,
        expires_at: Date.now() + Number(json.expires_in ?? 3600) * 1000,
        scope: String(json.scope ?? t.scope),
      };
      kvSet(db, TOKENS_KEY, next);
      kvDelete(db, AUTH_ERROR_KEY);
      return next.access_token;
    } catch (e) {
      if ((e as { oauthError?: string }).oauthError === 'invalid_grant') {
        // Refresh token revoked or expired (Testing-mode apps: after 7 days). Needs a reconnect.
        kvSet(db, AUTH_ERROR_KEY, 'Google sign-in expired. Reconnect on the Data page.');
      }
      throw e;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

export async function disconnect(db: DB): Promise<void> {
  const t = getTokens(db);
  kvDelete(db, TOKENS_KEY);
  kvDelete(db, AUTH_ERROR_KEY);
  const token = t?.refresh_token ?? t?.access_token;
  if (token) {
    await fetch(REVOKE_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(10000),
    }).catch(() => undefined);
  }
}
