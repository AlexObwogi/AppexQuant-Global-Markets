/**
 * QUANTIS - Environment Build Guard
 * - Validates VITE_DERIV_*_URL contain no query params, hashes, or sensitive tokens.
 * - When VERCEL_ENV === 'production' or 'preview': logs clear warnings (variable NAMES and reasons only, never values)
 *   if required production env vars are missing/invalid so deployment can still succeed and expose /api/health diagnostics:
 *     - DATABASE_URL: pooler host, port 6543, pgbouncer=true, connection_limit=1 (rejects db.*.supabase.co)
 *     - DIRECT_URL: pooler host, port 5432 (rejects db.*.supabase.co)
 *     - SESSION_SECRET: >= 32 chars
 *     - DERIV_CLIENT_ID: non-empty
 *     - APP_URL: valid https URL
 *     - DERIV_REDIRECT_URI: valid https URL ending with /api/auth/deriv/callback with origin === APP_URL origin
 */

const cashierVarsToCheck = [
  'VITE_DERIV_DEPOSIT_URL',
  'VITE_DERIV_WITHDRAW_URL',
  'VITE_DERIV_TRANSFER_URL',
  'VITE_DERIV_P2P_URL',
];

let hasBlockingError = false;
let warningCount = 0;

function reportIssue(isBlockingError, message) {
  if (isBlockingError) {
    console.error(`[QUANTIS BuildGuard] ${message}`);
    hasBlockingError = true;
  } else {
    warningCount += 1;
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

const isVercelBuild = process.env.VERCEL_ENV === 'production' || process.env.VERCEL_ENV === 'preview' || Boolean(process.env.VERCEL);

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

if (missingProdVars.length > 0 && isVercelBuild) {
  reportIssue(
    false,
    `Vercel build (${process.env.VERCEL_ENV || 'vercel'}) missing runtime environment variable(s): ${missingProdVars.join(', ')}. Deploy will proceed so /api/health can report live diagnostics.`
  );
}

const sessionSecret = (process.env.SESSION_SECRET || '').trim();
if (sessionSecret && sessionSecret.length < 32) {
  reportIssue(false, 'SESSION_SECRET must be at least 32 characters.');
}

function validateDbVar(varName) {
  const raw = (process.env[varName] || '').trim();
  if (!raw) return;

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    reportIssue(false, `${varName} is not a valid PostgreSQL connection URL.`);
    return;
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    reportIssue(false, `${varName} must use postgres:// or postgresql:// scheme.`);
  }

  const host = parsed.hostname.toLowerCase();
  if (/^db\.[a-z0-9-]+\.supabase\.co$/i.test(host)) {
    const expectedPort = varName === 'DATABASE_URL' ? '6543' : '5432';
    reportIssue(
      false,
      `${varName} uses direct Supabase host (${host}), which is IPv6-only and unreachable from Vercel. Use the Supabase IPv4 pooler host (*.pooler.supabase.com) on port ${expectedPort}.`
    );
    return;
  }

  const isSupabasePooler = host.includes('pooler.supabase.com');
  if (host.includes('supabase.') && !isSupabasePooler) {
    reportIssue(
      false,
      `${varName} must target the Supabase IPv4 pooler host (*.pooler.supabase.com).`
    );
  }

  if (varName === 'DATABASE_URL') {
    if (parsed.port !== '6543') {
      reportIssue(false, 'DATABASE_URL must use Transaction Pooler port 6543.');
    }
    if (parsed.searchParams.get('pgbouncer') !== 'true') {
      reportIssue(false, 'DATABASE_URL must include query parameter pgbouncer=true.');
    }
    if (parsed.searchParams.get('connection_limit') !== '1') {
      reportIssue(false, 'DATABASE_URL must include query parameter connection_limit=1.');
    }
  } else if (varName === 'DIRECT_URL') {
    if (parsed.port && parsed.port !== '5432') {
      reportIssue(false, 'DIRECT_URL must use Session Pooler port 5432.');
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
      reportIssue(false, 'APP_URL must use https:// in production.');
    }
  } catch {
    reportIssue(false, 'APP_URL is not a valid URL.');
  }
}

let parsedRedirectUri = null;
if (rawRedirectUri) {
  try {
    parsedRedirectUri = new URL(rawRedirectUri);
    if (parsedRedirectUri.protocol !== 'https:') {
      reportIssue(false, 'DERIV_REDIRECT_URI must use https:// in production.');
    }
    if (parsedRedirectUri.pathname !== '/api/auth/deriv/callback') {
      reportIssue(
        false,
        'DERIV_REDIRECT_URI pathname must end with /api/auth/deriv/callback.'
      );
    }
  } catch {
    reportIssue(false, 'DERIV_REDIRECT_URI is not a valid URL.');
  }
}

if (parsedAppUrl && parsedRedirectUri && parsedAppUrl.origin !== parsedRedirectUri.origin) {
  reportIssue(
    false,
    'APP_URL origin does not match DERIV_REDIRECT_URI origin.'
  );
}

if (hasBlockingError) {
  process.exit(1);
}

console.log(
  warningCount > 0
    ? `[QUANTIS BuildGuard] Completed with ${warningCount} runtime env warning(s).`
    : '[QUANTIS BuildGuard] Environment validation passed.'
);
