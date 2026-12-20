// All runtime settings come from the environment (see .env.example). Nothing secret has a default.

export interface Config {
  port: number;
  host: string;
  publicUrl: string;
  dbPath: string;
  timeZone: string;
  googleClientId: string;
  googleClientSecret: string;
  accessTeamDomain: string;
  accessAud: string;
  syncIntervalMin: number;
  backfillDays: number;
}

function int(v: string | undefined, def: number, min: number, max: number): number {
  const n = Number.parseInt(v ?? '', 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const team = (env.CF_ACCESS_TEAM_DOMAIN ?? '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  return {
    port: int(env.PORT, 8096, 1, 65535),
    host: env.HOST?.trim() || '127.0.0.1',
    publicUrl: (env.PUBLIC_URL?.trim() || 'http://localhost:8096').replace(/\/+$/, ''),
    dbPath: env.DB_PATH?.trim() || './data/hub.db',
    timeZone: env.TZ?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    googleClientId: env.GOOGLE_CLIENT_ID?.trim() ?? '',
    googleClientSecret: env.GOOGLE_CLIENT_SECRET?.trim() ?? '',
    accessTeamDomain: team,
    accessAud: env.CF_ACCESS_AUD?.trim() ?? '',
    syncIntervalMin: int(env.SYNC_INTERVAL_MIN, 15, 5, 24 * 60),
    backfillDays: int(env.BACKFILL_DAYS, 30, 1, 3650),
  };
}

export const googleConfigured = (c: Config) => Boolean(c.googleClientId && c.googleClientSecret);
export const accessConfigured = (c: Config) => Boolean(c.accessTeamDomain && c.accessAud);
