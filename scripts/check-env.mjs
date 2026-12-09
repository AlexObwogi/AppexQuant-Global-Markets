/**
 * QUANTIS - Environment Build Guard
 * - Validates VITE_DERIV_*_URL contain no query params, hashes, or sensitive tokens.
 * - In Vercel production builds (VERCEL_ENV=production or VERCEL=1 & NODE_ENV=production):
 *   fails clearly (variable NAMES only, never values) if required production env vars are missing,
 *   or if DATABASE_URL / DIRECT_URL point to IPv6-only db.*.supabase.co hosts.
 * - Warns if DATABASE_URL lacks port 6543 / pgbouncer=true, or if DERIV_REDIRECT_URI and APP_URL
 *   hosts differ or reference legacy domains.
 */

const cashierVarsToCheck = [
  'VITE_DERIV_DEPOSIT_URL',
  'VITE_DERIV_WITHDRAW_URL',
  'VITE_DERIV_TRANSFER_URL',
  'VITE_DERIV_P2P_URL',
];

let hasError = false;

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
        console.error(`[QUANTIS BuildGuard] ${varName} contains disallowed query parameters or sensitive segments.`);
        hasError = true;
      }
    }
  }
}

const isVercelProdBuild =
  process.env.VERCEL_ENV === 'production' ||
  (process.env.VERCEL === '1' && process.env.NODE_ENV === 'production');

const requiredProdVars = [
  'DATABASE_URL',
  'DIRECT_URL',
  'SESSION_SECRET',
  'DERIV_CLIENT_ID',
  'DERIV_REDIRECT_URI',
  'APP_URL',
];

const missingProdVars = [];
for (const name of requiredProdVars) {
  const val = (process.env[name] || '').trim();
  if (!val) {
    missingProdVars.push(name);
  }
}

if (isVercelProdBuild && missingProdVars.length > 0) {
  console.error(
    `[QUANTIS BuildGuard] Missing required Vercel production environment variable(s): ${missingProdVars.join(', ')}`
  );
  hasError = true;
}

const sessionSecret = (process.env.SESSION_SECRET || '').trim();
if (isVercelProdBuild && sessionSecret && sessionSecret.length < 32) {
  console.error('[QUANTIS BuildGuard] SESSION_SECRET must be at least 32 characters in production.');
  hasError = true;
}

for (const dbVar of ['DATABASE_URL', 'DIRECT_URL']) {
  const raw = (process.env[dbVar] || '').trim();
  if (!raw) continue;
  try {
    const parsed = new URL(raw);
    if (/^db\.[a-z0-9-]+\.supabase\.co$/i.test(parsed.hostname)) {
      const poolerHint =
        dbVar === 'DATABASE_URL'
          ? 'Use Supabase Transaction Pooler (port 6543, pooler.supabase.com with ?pgbouncer=true&connection_limit=1).'
          : 'Use Supabase Session Pooler (port 5432, pooler.supabase.com).';
      if (isVercelProdBuild || process.env.VERCEL === '1') {
        console.error(
          `[QUANTIS BuildGuard] ${dbVar} uses direct Supabase host (${parsed.hostname}), which is IPv6-only and unreachable from Vercel. ${poolerHint}`
        );
        hasError = true;
      } else {
        console.warn(
          `[QUANTIS BuildGuard] Warning: ${dbVar} points to IPv6-only ${parsed.hostname}. ${poolerHint}`
        );
      }
    }
    if (dbVar === 'DATABASE_URL') {
      const has6543 = parsed.port === '6543';
      const hasPgbouncer = parsed.searchParams.get('pgbouncer') === 'true';
      if (!has6543 || !hasPgbouncer) {
        console.warn(
          '[QUANTIS BuildGuard] Warning: DATABASE_URL should use Supabase Transaction Pooler port 6543 with ?pgbouncer=true&connection_limit=1 for serverless deployments.'
        );
      }
    }
  } catch {
    if (isVercelProdBuild) {
      console.error(`[QUANTIS BuildGuard] ${dbVar} is not a valid PostgreSQL connection URL.`);
      hasError = true;
    }
  }
}

const rawRedirectUri = (process.env.DERIV_REDIRECT_URI || '').trim();
const rawAppUrl = (process.env.APP_URL || '').trim();

if (rawRedirectUri.toLowerCase().includes('appex-quant')) {
  console.warn('[QUANTIS BuildGuard] Warning: DERIV_REDIRECT_URI contains legacy "appex-quant" domain. Update it to <QUANTIS_PRODUCTION_DOMAIN>/api/auth/deriv/callback.');
}
if (rawAppUrl.toLowerCase().includes('appex-quant')) {
  console.warn('[QUANTIS BuildGuard] Warning: APP_URL contains legacy "appex-quant" domain. Update it to https://<QUANTIS_PRODUCTION_DOMAIN>.');
}

if (rawRedirectUri && rawAppUrl) {
  try {
    const redirectHost = new URL(rawRedirectUri).host;
    const appHost = new URL(rawAppUrl).host;
    if (redirectHost !== appHost) {
      console.warn(
        `[QUANTIS BuildGuard] Warning: DERIV_REDIRECT_URI host (${redirectHost}) differs from APP_URL host (${appHost}). Ensure both match your production QUANTIS domain.`
      );
    }
  } catch {
    if (isVercelProdBuild) {
      console.error('[QUANTIS BuildGuard] DERIV_REDIRECT_URI or APP_URL is not a valid URL.');
      hasError = true;
    }
  }
}

if (hasError) {
  process.exit(1);
}

console.log('[QUANTIS BuildGuard] Environment validation passed.');
