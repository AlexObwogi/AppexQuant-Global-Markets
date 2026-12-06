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

function extractCookies(res) {
  if (typeof res.headers.getSetCookie === 'function') {
    return res.headers.getSetCookie();
  }
  const single = res.headers.get('set-cookie');
  return single ? [single] : [];
}

async function run() {
  const email = `smoke.${Date.now()}.${Math.random().toString(36).slice(2, 7)}@quantis-smoke.invalid`;
  const password = `Smk!${Math.random().toString(36).slice(2, 10)}9A`;
  let accessToken = '';
  let csrfToken = '';
  let cookiePair = '';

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
      `status=${res.status}, ready=${Boolean(body?.ready)}, leader=${Boolean(body?.leader)}, migrationsVerified=${Boolean(body?.migrationsVerified)}`
    );
  } catch (err) {
    record('2. GET /api/ready', false, err instanceof Error ? err.message : 'Request failed');
  }

  // 3. GET /api/market/symbols
  try {
    const res = await fetch(`${baseUrl}/api/market/symbols`);
    const body = await res.json();
    const count = Array.isArray(body?.symbols) ? body.symbols.length : 0;
    const validSource = body?.source === 'DERIV_LIVE' || body?.source === 'FALLBACK';
    const ok = res.status === 200 && count > 0 && validSource && typeof body?.stale === 'boolean';
    record(
      '3. GET /api/market/symbols',
      ok,
      `status=${res.status}, count=${count}, source=${String(body?.source)}, stale=${String(body?.stale)}`
    );
  } catch (err) {
    record('3. GET /api/market/symbols', false, err instanceof Error ? err.message : 'Request failed');
  }

  // 4. GET /api/deriv/stream (removed relay MUST return 404)
  try {
    const res = await fetch(`${baseUrl}/api/deriv/stream`);
    record('4. GET /api/deriv/stream removed (404)', res.status === 404, `status=${res.status}`);
  } catch (err) {
    record('4. GET /api/deriv/stream removed (404)', false, err instanceof Error ? err.message : 'Request failed');
  }

  // 5. POST /api/auth/register + CSRF enforcement check
  try {
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, fullName: 'Smoke Verifier', country: 'KE' }),
    });
    const regBody = await regRes.json();
    accessToken = String(regBody?.accessToken || '');
    csrfToken = String(regBody?.csrfToken || '');
    const setCookies = extractCookies(regRes);
    const sessCookie = setCookies.find((c) => c.startsWith('quantis_session=')) || '';
    cookiePair = sessCookie ? sessCookie.split(';')[0] : '';

    let csrfBlockedWithoutHeader = false;
    let csrfAllowedWithHeader = false;
    if (cookiePair && csrfToken) {
      const noCsrf = await fetch(`${baseUrl}/api/auth/preferences`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
        body: JSON.stringify({ defaultSymbol: 'R_100' }),
      });
      csrfBlockedWithoutHeader = noCsrf.status === 403;

      const withCsrf = await fetch(`${baseUrl}/api/auth/preferences`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookiePair, 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({ defaultSymbol: 'R_100' }),
      });
      csrfAllowedWithHeader = withCsrf.status === 200;
    }

    const ok =
      regRes.status === 201 &&
      Boolean(accessToken) &&
      regBody?.verificationToken === undefined &&
      (!cookiePair || (csrfBlockedWithoutHeader && csrfAllowedWithHeader));

    record(
      '5. POST /api/auth/register + CSRF enforcement',
      ok,
      `status=${regRes.status}, hasToken=${Boolean(accessToken)}, hasCookie=${Boolean(cookiePair)}, csrfEnforced=${csrfBlockedWithoutHeader && csrfAllowedWithHeader}`
    );
  } catch (err) {
    record('5. POST /api/auth/register + CSRF enforcement', false, err instanceof Error ? err.message : 'Request failed');
  }

  // 6. POST /api/auth/login (valid + invalid password)
  try {
    const badRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'WrongPassword123!' }),
    });
    const goodRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const goodBody = await goodRes.json();
    if (goodBody?.accessToken) {
      accessToken = String(goodBody.accessToken);
    }
    const ok = badRes.status === 401 && goodRes.status === 200 && Boolean(goodBody?.user?.id);
    record('6. POST /api/auth/login (wrong=401, valid=200)', ok, `badStatus=${badRes.status}, goodStatus=${goodRes.status}`);
  } catch (err) {
    record('6. POST /api/auth/login (wrong=401, valid=200)', false, err instanceof Error ? err.message : 'Request failed');
  }

  // 7. GET /api/auth/session
  try {
    const res = await fetch(`${baseUrl}/api/auth/session`, {
      headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
    });
    const body = await res.json();
    const ok = res.status === 200 && body?.authenticated === true && body?.user?.email === email;
    record('7. GET /api/auth/session', ok, `status=${res.status}, authenticated=${Boolean(body?.authenticated)}`);
  } catch (err) {
    record('7. GET /api/auth/session', false, err instanceof Error ? err.message : 'Request failed');
  }

  // 8. POST /api/deriv/oauth/start (authorizeUrl structure check without exposing state/tokens)
  try {
    const res = await fetch(`${baseUrl}/api/deriv/oauth/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: JSON.stringify({ action: 'connect', destination: '/app/connections' }),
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
    record('8. POST /api/deriv/oauth/start (PKCE authorizeUrl)', res.status === 200 && validAuthorizeUrl, `status=${res.status}, validUrl=${validAuthorizeUrl}`);
  } catch (err) {
    record('8. POST /api/deriv/oauth/start (PKCE authorizeUrl)', false, err instanceof Error ? err.message : 'Request failed');
  }

  // 9. DELETE /api/auth/account (cleanup smoke user)
  try {
    const res = await fetch(`${baseUrl}/api/auth/account`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: JSON.stringify({ password }),
    });
    const ok = res.status === 200;
    record('9. DELETE /api/auth/account (cleanup)', ok, `status=${res.status}`);
  } catch (err) {
    record('9. DELETE /api/auth/account (cleanup)', false, err instanceof Error ? err.message : 'Request failed');
  }

  const passedCount = results.filter((r) => r.passed).length;
  console.log(`\nSummary: ${passedCount}/${results.length} automated checks passed.`);
  console.log('\nManual Post-Deploy Deriv Live Checklist (cannot be automated safely without a real user session):');
  console.log('  [ ] 1. Open /app/connections and click "Connect Existing Deriv Account" -> verify redirect to Deriv OAuth and clean return to ?oauth=success (no duplicate query param).');
  console.log('  [ ] 2. Confirm REAL account (CR...) is selected as active when present alongside Demo (VRTC...).');
  console.log('  [ ] 3. Place one minimum-stake real or demo trade on /app/trade -> verify open trade appears and settles automatically via worker (~2.5s after expiry).');
  console.log('  [ ] 4. Verify live balance & trade history persist across a hard browser reload and container restart.');

  if (passedCount !== results.length) {
    process.exit(1);
  }
}

run().catch((err) => {
  console.error('Smoke script error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
