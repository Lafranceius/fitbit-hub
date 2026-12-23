// Cloudflare Access (Zero Trust) guard.
//
// Cloudflare Access sits in front of the tunnel and adds a signed JWT to every request it lets
// through (header Cf-Access-Jwt-Assertion, cookie CF_Authorization). We verify that JWT here too,
// so the app is never usable through the tunnel without Access, even if the Access policy is
// removed or a second hostname is pointed at the port by mistake.
//
// Rules:
//  - Access configured (team domain + AUD): every request except /healthz needs a valid token.
//  - Access NOT configured: requests that came through Cloudflare (cf-ray / cf-connecting-ip
//    headers) get a 503 "locked" page. Requests from the machine itself (local dev, curl on the
//    Pi) are allowed. The server only listens on 127.0.0.1.
import { createPublicKey, verify as cryptoVerify, type KeyObject, type JsonWebKey } from 'node:crypto';
import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { accessConfigured, type Config } from './config.js';

export interface AccessClaims {
  aud: string | string[];
  iss: string;
  exp: number;
  nbf?: number;
  iat?: number;
  email?: string;
  common_name?: string; // service tokens (Siri Shortcuts)
  sub?: string;
}

type KeyFetcher = () => Promise<JsonWebKey[]>;

function b64urlDecode(s: string): Buffer {
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

export class AccessVerifier {
  private keys = new Map<string, KeyObject>();
  private fetchedAt = 0;
  private inflight: Promise<void> | null = null;

  constructor(
    private readonly teamDomain: string,
    private readonly aud: string,
    private readonly fetchKeys: KeyFetcher = defaultFetcher(teamDomain),
    private readonly now: () => number = () => Date.now(),
  ) {}

  private async refresh(force = false): Promise<void> {
    if (!force && this.keys.size && this.now() - this.fetchedAt < 60 * 60 * 1000) return;
    if (this.inflight) return this.inflight;
    this.inflight = (async () => {
      try {
        const jwks = await this.fetchKeys();
        const next = new Map<string, KeyObject>();
        for (const jwk of jwks) {
          const kid = (jwk as { kid?: string }).kid;
          if (!kid) continue;
          next.set(kid, createPublicKey({ key: jwk, format: 'jwk' }));
        }
        if (next.size) {
          this.keys = next;
          this.fetchedAt = this.now();
        }
      } finally {
        this.inflight = null;
      }
    })();
    return this.inflight;
  }

  /** Returns the claims when the token is valid, otherwise null. Never throws. */
  async verify(token: string | undefined | null): Promise<AccessClaims | null> {
    try {
      if (!token) return null;
      const parts = token.split('.');
      if (parts.length !== 3) return null;
      const [h, p, s] = parts as [string, string, string];
      const header = JSON.parse(b64urlDecode(h).toString('utf8')) as { alg?: string; kid?: string };
      if (header.alg !== 'RS256' || !header.kid) return null;

      await this.refresh();
      let key = this.keys.get(header.kid);
      if (!key) {
        // Keys rotate; fetch again once (rate-limited by the 60 s guard below).
        if (this.now() - this.fetchedAt > 60 * 1000) await this.refresh(true);
        key = this.keys.get(header.kid);
      }
      if (!key) return null;

      const ok = cryptoVerify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, b64urlDecode(s));
      if (!ok) return null;

      const claims = JSON.parse(b64urlDecode(p).toString('utf8')) as AccessClaims;
      const nowS = Math.floor(this.now() / 1000);
      const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      if (!auds.includes(this.aud)) return null;
      if (claims.iss !== `https://${this.teamDomain}`) return null;
      if (typeof claims.exp !== 'number' || claims.exp < nowS - 30) return null;
      if (typeof claims.nbf === 'number' && claims.nbf > nowS + 30) return null;
      return claims;
    } catch {
      return null;
    }
  }
}

function defaultFetcher(teamDomain: string): KeyFetcher {
  return async () => {
    const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`Access certs: HTTP ${res.status}`);
    const body = (await res.json()) as { keys?: JsonWebKey[] };
    return body.keys ?? [];
  };
}

const LOCKED_PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Locked</title><body style="font:16px/1.5 system-ui;background:#111;color:#eee;max-width:34rem;margin:3rem auto;padding:0 1rem">
<h1 style="font-size:1.4rem">Locked until Cloudflare Access is set up</h1>
<p>This server holds health data, so it refuses every request that comes through the tunnel until
Cloudflare Zero Trust Access protects it and the server knows how to check the Access token.</p>
<ol><li>Create an Access application for this hostname, with a policy that only allows you.</li>
<li>Put <code>CF_ACCESS_TEAM_DOMAIN</code> and <code>CF_ACCESS_AUD</code> in the server's <code>.env</code> and restart it.</li></ol>
</body></html>`;

export function accessGuard(cfg: Config, verifier: AccessVerifier | null): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.path === '/healthz') return next();

    if (!accessConfigured(cfg) || !verifier) {
      const viaCloudflare = Boolean(c.req.header('cf-ray') || c.req.header('cf-connecting-ip'));
      if (viaCloudflare) {
        return c.html(LOCKED_PAGE, 503, { 'Cache-Control': 'no-store' });
      }
      c.set('identity' as never, 'local' as never);
      return next();
    }

    const token = c.req.header('cf-access-jwt-assertion') || getCookie(c, 'CF_Authorization');
    const claims = await verifier.verify(token);
    if (!claims) {
      return c.text('Forbidden: missing or invalid Cloudflare Access token', 403, { 'Cache-Control': 'no-store' });
    }
    // A service token sits on a phone in a widget or a Siri Shortcut. It may only read these.
    if (!claims.email && claims.common_name && !(c.req.method === 'GET' && ['/api/widget', '/api/live', '/api/say'].includes(c.req.path))) {
      return c.text('Forbidden: this service token can only read the widget and the live run', 403, { 'Cache-Control': 'no-store' });
    }
    c.set('identity' as never, (claims.email || claims.common_name || claims.sub || 'access') as never);
    return next();
  };
}
