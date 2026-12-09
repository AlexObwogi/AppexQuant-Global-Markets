/**
 * QUANTIS - Environment Build Guard
 * - Validates VITE_DERIV_*_URL contain no query params, hashes, or sensitive tokens.
 * - When VERCEL_ENV === 'production': fails clearly (variable NAMES and reasons only, never values)
 *   if required production env vars are missing/invalid:
 *     - DATABASE_URL: pooler host, port 6543, pgbouncer=true, connection_limit=1 (rejects db.*.supabase.co)
 *     - DIRECT_URL: pooler host, port 5432 (rejects db.*.supabase.co)
 *     - SESSION_SECRET: >= 32 chars
 *     - DERIV_CLIENT_ID: non-empty
 *     - APP_URL: valid https URL
 *     - DERIV_REDIRECT_URI: valid https URL ending with /api/auth/deriv/callback with origin === APP_URL origin
 * - In Vercel Preview (VERCEL_ENV === 'preview') or local dev, logs warnings without failing the build.
 */

const cashierVarsToCheck = [
  'VITE_DERIV_DEPOSIT_URL',
  'VITE_DERIV_WITHDRAW_URL',
  'VITE_DERIV_TRANSFER_URL',
  'VITE_DERIV_P2P_URL',
];

let hasError = false;

function reportIssue(isError, message) {
  if (isError) {
    console.error(`[QUANTIS BuildGuard] ${message}`);
    hasError = true;
  } else {
    console.warn(`[QUANTIS BuildGuard] Warning: ${message}`);
  }
}

for (const varName of cashierVarsToCheck) {
  const val = process.env[varName];
  if (val && typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed !== '') {
      if (
        trimmed.includes('?') ||
        trimmed.includes('#') ||
        /token|otp|verif|session/i.test(trimmed)
      ) {
        reportIssue(true, `${varName} contains disallowed query parameters or sensitive segments.`);
      }
    }
  }
}

const isVercelProdBuild = process.env.VERCEL_ENV === 'production';

const requiredProdVars = [
  'DATABASE_URL',
  'DIRECT_URL',
  'SESSION_SECRET',
  'DERIV_CLIENT_ID',
  'APP_URL',
  'DERIV_REDIRECT_URI',
];

const missingProdVars = [];
for (const name of requiredProdVars) {
  const val = (process.env[name] || '').trim();
  if (!val) {
    missingProdVars.push(name);
  }
}

if (missingProdVars.length > 0) {
  if (isVercelProdBuild) {
    reportIssue(
      true,
      `Missing required Vercel production environment variable(s): ${missingProdVars.join(', ')}`
    );
  } else if (process.env.VERCEL_ENV === 'preview') {
    reportIssue(
      false,
      `Preview build missing production environment variable(s): ${missingProdVars.join(', ')}`
    );
  }
}

const sessionSecret = (process.env.SESSION_SECRET || '').trim();
if (sessionSecret && sessionSecret.length < 32) {
  reportIssue(isVercelProdBuild, 'SESSION_SECRET must be at least 32 characters.');
}

function validateDbVar(varName) {
  const raw = (process.env[varName] || '').trim();
  if (!raw) return;

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    reportIssue(isVercelProdBuild, `${varName} is not a valid PostgreSQL connection URL.`);
    return;
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    reportIssue(isVercelProdBuild, `${varName} must use postgres:// or postgresql:// scheme.`);
  }

  const host = parsed.hostname.toLowerCase();
  if (/^db\.[a-z0-9-]+\.supabase\.co$/i.test(host)) {
    const expectedPort = varName === 'DATABASE_URL' ? '6543' : '5432';
    reportIssue(
      isVercelProdBuild,
      `${varName} uses direct Supabase host (${host}), which is IPv6-only and unreachable from Vercel. Use the Supabase IPv4 pooler host (*.pooler.supabase.com) on port ${expectedPort}.`
    );
    return;
  }

  const isSupabasePooler = host.includes('pooler.supabase.com');
  if (host.includes('supabase.') && !isSupabasePooler) {
    reportIssue(
      isVercelProdBuild,
      `${varName} must target the Supabase IPv4 pooler host (*.pooler.supabase.com).`
    );
  }

  if (varName === 'DATABASE_URL') {
    if (parsed.port !== '6543') {
      reportIssue(isVercelProdBuild, 'DATABASE_URL must use Transaction Pooler port 6543.');
    }
    if (parsed.searchParams.get('pgbouncer') !== 'true') {
      reportIssue(isVercelProdBuild, 'DATABASE_URL must include query parameter pgbouncer=true.');
    }
    if (parsed.searchParams.get('connection_limit') !== '1') {
      reportIssue(isVercelProdBuild, 'DATABASE_URL must include query parameter connection_limit=1.');
    }
  } else if (varName === 'DIRECT_URL') {
    if (parsed.port && parsed.port !== '5432') {
      reportIssue(isVercelProdBuild, 'DIRECT_URL must use Session Pooler port 5432.');
    }
  }
}

validateDbVar('DATABASE_URL');
validateDbVar('DIRECT_URL');

const rawAppUrl = (process.env.APP_URL || '').trim();
const rawRedirectUri = (process.env.DERIV_REDIRECT_URI || '').trim();

let parsedAppUrl = null;
if (rawAppUrl) {
  try {
    parsedAppUrl = new URL(rawAppUrl);
    if (parsedAppUrl.protocol !== 'https:') {
      reportIssue(isVercelProdBuild, 'APP_URL must use https:// in production.');
    }
  } catch {
    reportIssue(isVercelProdBuild, 'APP_URL is not a valid URL.');
  }
}

let parsedRedirectUri = null;
if (rawRedirectUri) {
  try {
    parsedRedirectUri = new URL(rawRedirectUri);
    if (parsedRedirectUri.protocol !== 'https:') {
      reportIssue(isVercelProdBuild, 'DERIV_REDIRECT_URI must use https:// in production.');
    }
    if (parsedRedirectUri.pathname !== '/api/auth/deriv/callback') {
      reportIssue(
        isVercelProdBuild,
        'DERIV_REDIRECT_URI pathname must end with /api/auth/deriv/callback.'
      );
    }
  } catch {
    reportIssue(isVercelProdBuild, 'DERIV_REDIRECT_URI is not a valid URL.');
  }
}

if (parsedAppUrl && parsedRedirectUri && parsedAppUrl.origin !== parsedRedirectUri.origin) {
  reportIssue(
    isVercelProdBuild,
    'APP_URL origin does not match DERIV_REDIRECT_URI origin.'
  );
}

if (hasError) {
  process.exit(1);
}

console.log('[QUANTIS BuildGuard] Environment validation passed.');
