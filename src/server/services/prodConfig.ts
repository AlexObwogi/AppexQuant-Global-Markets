import { logger } from './logger.ts';
import { OFFICIAL_DERIV_OAUTH2_SCOPES } from '../deriv/scopes.ts';

export interface ProductionEnvValidationResult {
  ok: boolean;
  invalidVars: string[];
}

export function getValidatedMarkupPct(env: Record<string, string | undefined> = process.env): number {
  const raw = env.DERIV_MARKUP_PCT;
  if (raw === undefined || raw.trim() === '') return 0;
  const num = Number(raw.trim());
  if (!Number.isFinite(num) || num < 0 || num > 3) {
    throw new Error('DERIV_MARKUP_PCT must be a finite number between 0 and 3.');
  }
  return num;
}

export function validateProductionEnv(env: Record<string, string | undefined> = process.env): ProductionEnvValidationResult {
  if (env.NODE_ENV !== 'production') {
    return { ok: true, invalidVars: [] };
  }

  const invalidVars: string[] = [];

  const sessionSecret = env.SESSION_SECRET || '';
  if (sessionSecret.trim().length < 32) {
    invalidVars.push('SESSION_SECRET');
  }

  const dbUrl = (env.DATABASE_URL || '').trim();
  if (!dbUrl || (!dbUrl.startsWith('postgres://') && !dbUrl.startsWith('postgresql://'))) {
    invalidVars.push('DATABASE_URL');
  }

  const directUrl = (env.DIRECT_URL || '').trim();
  if (!directUrl || (!directUrl.startsWith('postgres://') && !directUrl.startsWith('postgresql://'))) {
    invalidVars.push('DIRECT_URL');
  }

  const clientId = (env.DERIV_CLIENT_ID || '').trim();
  if (!clientId) {
    invalidVars.push('DERIV_CLIENT_ID');
  }

  const redirectUri = (env.DERIV_REDIRECT_URI || '').trim();
  try {
    const parsed = new URL(redirectUri);
    if (parsed.protocol !== 'https:' || parsed.pathname !== '/api/auth/deriv/callback') {
      invalidVars.push('DERIV_REDIRECT_URI');
    }
  } catch {
    invalidVars.push('DERIV_REDIRECT_URI');
  }

  const appUrl = (env.APP_URL || '').trim();
  try {
    const parsedApp = new URL(appUrl);
    if (parsedApp.protocol !== 'https:') {
      invalidVars.push('APP_URL');
    }
  } catch {
    invalidVars.push('APP_URL');
  }

  const rawTrustProxy = (env.TRUST_PROXY_HOPS ?? '').trim();
  if (!/^\d+$/.test(rawTrustProxy) || Number(rawTrustProxy) < 0) {
    invalidVars.push('TRUST_PROXY_HOPS');
  }

  if (env.DERIV_MARKUP_PCT !== undefined && env.DERIV_MARKUP_PCT.trim() !== '') {
    try {
      getValidatedMarkupPct(env);
    } catch {
      invalidVars.push('DERIV_MARKUP_PCT');
    }
  }

  if (env.DERIV_OAUTH_SCOPES && env.DERIV_OAUTH_SCOPES.trim() !== '') {
    const tokens = env.DERIV_OAUTH_SCOPES.split(/[\s,+]+/).map((t) => t.trim().toLowerCase()).filter(Boolean);
    const officialSet = new Set<string>(OFFICIAL_DERIV_OAUTH2_SCOPES);
    if (tokens.some((t) => !officialSet.has(t) || t === 'application_read')) {
      invalidVars.push('DERIV_OAUTH_SCOPES');
    }
  }

  if (env.TOKEN_ENCRYPTION_KEY !== undefined && env.TOKEN_ENCRYPTION_KEY.trim() !== '') {
    const tek = env.TOKEN_ENCRYPTION_KEY.trim();
    if (!/^[a-f0-9]{64}$/i.test(tek) && tek.length < 32) {
      invalidVars.push('TOKEN_ENCRYPTION_KEY');
    }
  }

  if (env.DERIV_AFFILIATE_PARAM !== undefined && env.DERIV_AFFILIATE_PARAM.trim() !== '') {
    const param = env.DERIV_AFFILIATE_PARAM.trim().toLowerCase();
    if (!['t', 'affiliate_token', 'sidi', 'ca'].includes(param)) {
      invalidVars.push('DERIV_AFFILIATE_PARAM');
    }
  }

  if (env.VITEST) {
    invalidVars.push('VITEST');
  }

  if (env.ENABLE_RATE_LIMIT_TEST) {
    invalidVars.push('ENABLE_RATE_LIMIT_TEST');
  }

  return {
    ok: invalidVars.length === 0,
    invalidVars,
  };
}

export interface AuthRuntimeEnvValidationResult {
  ok: boolean;
  missingVars: string[];
  invalidVars: string[];
  hints: string[];
}

export function validateAuthRuntimeEnv(
  env: Record<string, string | undefined> = process.env
): AuthRuntimeEnvValidationResult {
  const isProdOrVercel = env.NODE_ENV === 'production' || Boolean(env.VERCEL);
  if (!isProdOrVercel) {
    return { ok: true, missingVars: [], invalidVars: [], hints: [] };
  }

  const missingVars: string[] = [];
  const invalidVars: string[] = [];
  const hints: string[] = [];

  const dbUrl = (env.DATABASE_URL || '').trim();
  if (!dbUrl) {
    missingVars.push('DATABASE_URL');
  } else if (!dbUrl.startsWith('postgres://') && !dbUrl.startsWith('postgresql://')) {
    invalidVars.push('DATABASE_URL');
  } else {
    try {
      const parsedDb = new URL(dbUrl);
      if (env.VERCEL && /^db\.[a-z0-9-]+\.supabase\.co$/i.test(parsedDb.hostname)) {
        invalidVars.push('DATABASE_URL');
        hints.push(
          'DATABASE_URL points to the IPv6-only direct Supabase host (db.*.supabase.co). Use the Supabase IPv4 Transaction Pooler URI (port 6543, *.pooler.supabase.com with ?pgbouncer=true&connection_limit=1).'
        );
      }
    } catch {
      invalidVars.push('DATABASE_URL');
    }
  }

  const sessionSecret = (env.SESSION_SECRET || '').trim();
  if (!sessionSecret) {
    missingVars.push('SESSION_SECRET');
  } else if (sessionSecret.length < 32) {
    invalidVars.push('SESSION_SECRET');
  }

  const clientId = (env.DERIV_CLIENT_ID || '').trim();
  if (!clientId) {
    missingVars.push('DERIV_CLIENT_ID');
  }

  const redirectUri = (env.DERIV_REDIRECT_URI || '').trim();
  if (redirectUri) {
    try {
      const parsed = new URL(redirectUri);
      if (parsed.protocol !== 'https:' || parsed.pathname !== '/api/auth/deriv/callback') {
        invalidVars.push('DERIV_REDIRECT_URI');
      }
    } catch {
      invalidVars.push('DERIV_REDIRECT_URI');
    }
  }

  const appUrl = (env.APP_URL || '').trim();
  if (appUrl) {
    try {
      const parsedApp = new URL(appUrl);
      if (parsedApp.protocol !== 'https:') {
        invalidVars.push('APP_URL');
      }
    } catch {
      invalidVars.push('APP_URL');
    }
  }

  return {
    ok: missingVars.length === 0 && invalidVars.length === 0,
    missingVars,
    invalidVars,
    hints,
  };
}

export function assertProductionEnvValidOrExit(): void {
  const result = validateProductionEnv(process.env);
  if (!result.ok) {
    logger.error('Fatal production configuration error: invalid, missing, or disallowed environment variables', {
      invalidVars: result.invalidVars,
    });
    process.exit(1);
  }
}
