import { logger } from './logger.ts';

export interface ProductionEnvValidationResult {
  ok: boolean;
  invalidVars: string[];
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

export function assertProductionEnvValidOrExit(): void {
  const result = validateProductionEnv(process.env);
  if (!result.ok) {
    logger.error('Fatal production configuration error: invalid, missing, or disallowed environment variables', {
      invalidVars: result.invalidVars,
    });
    process.exit(1);
  }
}
