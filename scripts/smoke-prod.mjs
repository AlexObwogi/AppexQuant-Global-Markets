#!/usr/bin/env node
/**
 * QUANTIS Post-Deploy Production Smoke Verification Script
 * Usage:
 *   PROD_URL=https://your-production-domain.com node scripts/smoke-prod.mjs
 */

const baseUrl = (process.env.PROD_URL || process.env.APP_URL || '').trim().replace(/\/+$/, '');

if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) {
  console.error('Usage: PROD_URL=https://your-production-domain.com node scripts/smoke-prod.mjs');
  process.exit(1);
}

const results = [];

function record(name, passed, detail) {
  results.push({ name, passed, detail });
  const tag = passed ? 'PASS' : 'FAIL';
  console.log(`[${tag}] ${name} — ${detail}`);
}

async function run() {
  // 1. GET /api/health
  try {
    const res = await fetch(`${baseUrl}/api/health`);
    const body = await res.json();
    const ok =
      res.status === 200 &&
      body?.status === 'ok' &&
      body?.database?.connected === true &&
      body?.hydrated === true;
    record(
      '1. GET /api/health',
      ok,
      `status=${res.status}, dbConnected=${Boolean(body?.database?.connected)}, hydrated=${Boolean(body?.hydrated)}, hydratedUsers=${body?.hydratedUsers ?? 'n/a'}, openTrades=${body?.openTrades ?? 'n/a'}, runningBots=${body?.runningBots ?? 'n/a'}`
    );
  } catch (err) {
    record('1. GET /api/health', false, err instanceof Error ? err.message : 'Request failed');
  }

  // 2. GET /api/ready
  try {
    const res = await fetch(`${baseUrl}/api/ready`);
    const body = await res.json();
    const ok = res.status === 200 && body?.ready === true && body?.leader === true;
    record(
      '2. GET /api/ready',
      ok,
      `status=${res.status}, ready=${Boolean(body?.ready)}, leader=${Boolean(body?.leader)}`
    );
  } catch (err) {
    record('2. GET /api/ready', false, err instanceof Error ? err.message : 'Request failed');
  }

  // 3. GET /api/market/config & GET /api/market/symbols
  try {
    const cfgRes = await fetch(`${baseUrl}/api/market/config`);
    const cfgBody = await cfgRes.json();
    const symRes = await fetch(`${baseUrl}/api/market/symbols`);
    const symBody = await symRes.json();
    const count = Array.isArray(symBody?.symbols) ? symBody.symbols.length : 0;
    const validSource = symBody?.source === 'DERIV_LIVE' || symBody?.source === 'UNAVAILABLE';
    const ok =
      cfgRes.status === 200 &&
      typeof cfgBody?.publicWsUrl === 'string' &&
      symRes.status === 200 &&
      validSource &&
      typeof symBody?.stale === 'boolean';
    record(
      '3. GET /api/market/config & /api/market/symbols',
      ok,
      `cfgStatus=${cfgRes.status}, symStatus=${symRes.status}, count=${count}, source=${String(symBody?.source)}, stale=${String(symBody?.stale)}`
    );
  } catch (err) {
    record('3. GET /api/market/config & /api/market/symbols', false, err instanceof Error ? err.message : 'Request failed');
  }

  // 4. Removed routes MUST return 404 (legacy password auth, /api/deriv/stream, /api/deriv/otp)
  try {
    const [streamRes, otpRes, loginRes, regRes] = await Promise.all([
      fetch(`${baseUrl}/api/deriv/stream`),
      fetch(`${baseUrl}/api/deriv/otp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }),
      fetch(`${baseUrl}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }),
      fetch(`${baseUrl}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }),
    ]);
    const ok =
      streamRes.status === 404 &&
      otpRes.status === 404 &&
      loginRes.status === 404 &&
      regRes.status === 404;
    record(
      '4. Removed endpoints return 404',
      ok,
      `stream=${streamRes.status}, otp=${otpRes.status}, login=${loginRes.status}, register=${regRes.status}`
    );
  } catch (err) {
    record('4. Removed endpoints return 404', false, err instanceof Error ? err.message : 'Request failed');
  }

  // 5. GET /api/auth/session unauthenticated
  try {
    const res = await fetch(`${baseUrl}/api/auth/session`);
    const body = await res.json();
    const ok = res.status === 200 && body?.authenticated === false;
    record('5. GET /api/auth/session (unauthenticated)', ok, `status=${res.status}, authenticated=${Boolean(body?.authenticated)}`);
  } catch (err) {
    record('5. GET /api/auth/session (unauthenticated)', false, err instanceof Error ? err.message : 'Request failed');
  }

  // 6. POST /api/deriv/oauth/start (PKCE authorizeUrl check without exposing secrets)
  try {
    const res = await fetch(`${baseUrl}/api/deriv/oauth/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'connect', destination: '/app' }),
    });
    const body = await res.json();
    let validAuthorizeUrl = false;
    if (body?.authorizeUrl) {
      const parsed = new URL(String(body.authorizeUrl));
      validAuthorizeUrl =
        parsed.protocol === 'https:' &&
        Boolean(parsed.searchParams.get('client_id')) &&
        Boolean(parsed.searchParams.get('code_challenge')) &&
        Boolean(parsed.searchParams.get('redirect_uri'));
    }
    record(
      '6. POST /api/deriv/oauth/start (PKCE authorizeUrl)',
      res.status === 200 && validAuthorizeUrl,
      `status=${res.status}, validUrl=${validAuthorizeUrl}`
    );
  } catch (err) {
    record('6. POST /api/deriv/oauth/start (PKCE authorizeUrl)', false, err instanceof Error ? err.message : 'Request failed');
  }

  // 7. Protected routes fail closed with 401 when unauthenticated
  try {
    const [balRes, walletRes, adminCommRes] = await Promise.all([
      fetch(`${baseUrl}/api/deriv/balance`),
      fetch(`${baseUrl}/api/wallet/summary`),
      fetch(`${baseUrl}/api/admin/commissions/summary`),
    ]);
    const ok = balRes.status === 401 && walletRes.status === 401 && adminCommRes.status === 401;
    record(
      '7. Protected endpoints require auth (401)',
      ok,
      `balance=${balRes.status}, wallet=${walletRes.status}, commissions=${adminCommRes.status}`
    );
  } catch (err) {
    record('7. Protected endpoints require auth (401)', false, err instanceof Error ? err.message : 'Request failed');
  }

  const passedCount = results.filter((r) => r.passed).length;
  console.log(`\nSummary: ${passedCount}/${results.length} automated checks passed.`);
  console.log('\nManual Post-Deploy Deriv Live Checklist:');
  console.log('  [ ] 1. Open /login and click "Continue with Deriv" -> verify full-page redirect to auth.deriv.com and clean return to /app.');
  console.log('  [ ] 2. Confirm REAL account is selected as active when present alongside Demo, and balance + wallet transactions match Deriv.');
  console.log('  [ ] 3. Place one minimum-stake trade on /app/trade -> verify proposal markup preview, trade execution, and automatic settlement.');
  console.log('  [ ] 4. Verify live balance & trade history persist across a hard browser reload and container restart.');

  if (passedCount !== results.length) {
    process.exit(1);
  }
}

run().catch((err) => {
  console.error('Smoke script error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
