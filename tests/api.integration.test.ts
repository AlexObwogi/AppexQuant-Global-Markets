import http from 'http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server.ts';
import { store } from '../src/server/store/persistence.ts';

let server: http.Server;
let baseUrl = '';

async function reqJson(
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {}
) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, text };
}

describe('QUANTIS API Integration & Security Boundaries', () => {
  beforeAll(async () => {
    const app = await createApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    store.resetForTests();
  });

  it('registers, authenticates, isolates user data, enforces RBAC, and revokes sessions on logout', async () => {
    const regA = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'usera@quantis.test', password: 'Password123', fullName: 'Trader A', country: 'KE' },
    });
    expect(regA.status).toBe(201);
    const tokenA = String(regA.json.accessToken);

    const regB = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'userb@quantis.test', password: 'Password123', fullName: 'Trader B', country: 'ZA' },
    });
    expect(regB.status).toBe(201);
    const tokenB = String(regB.json.accessToken);

    // User A creates a strategy
    const createdStr = await reqJson('/api/strategies', {
      method: 'POST',
      token: tokenA,
      body: {
        name: 'Alpha Private Strategy',
        templateKey: 'RSI_REVERSAL',
        description: 'Private',
        dsl: {
          combinator: 'AND',
          timeframe: '60',
          contractDirection: 'CALL',
          duration: 5,
          durationUnit: 't',
          entryConditions: [
            { id: '1', leftIndicator: 'RSI', leftPeriod: 14, operator: 'LT', rightType: 'VALUE', rightValue: 30 },
          ],
          exitConditions: [],
        },
      },
    });
    expect(createdStr.status).toBe(201);
    const strategyId = String((createdStr.json.strategy as { id: string }).id);

    // User B cannot delete User A's strategy
    const crossDelete = await reqJson(`/api/strategies/${strategyId}`, {
      method: 'DELETE',
      token: tokenB,
    });
    expect(crossDelete.status).toBe(404);

    // Non-admin user cannot access admin endpoints
    const forbiddenAdmin = await reqJson('/api/admin/overview', { token: tokenA });
    expect(forbiddenAdmin.status).toBe(403);

    // Logout revokes session token immediately
    const out = await reqJson('/api/auth/logout', { method: 'POST', token: tokenA });
    expect(out.status).toBe(200);

    const afterLogout = await reqJson('/api/auth/me', { token: tokenA });
    expect(afterLogout.status).toBe(401);
  });

  it('handles Deriv OAuth callback edge cases cleanly without raw HTTP 400/500 failures', async () => {
    const missingParams = await reqJson('/api/deriv/callback');
    expect(missingParams.status).toBe(200);
    expect(missingParams.text).toContain('OAUTH_AUTH_ERROR');

    const cancelled = await reqJson('/api/deriv/callback?error=access_denied&error_description=User+cancelled');
    expect(cancelled.status).toBe(200);
    expect(cancelled.text).toContain('User cancelled');
  });

  it('rejects martingale bots and executes simulated lab backtest cleanly', async () => {
    const reg = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'quant@quantis.test', password: 'Password123', fullName: 'Quant Ops' },
    });
    const token = String(reg.json.accessToken);

    const badBot = await reqJson('/api/bots', {
      method: 'POST',
      token,
      body: {
        name: 'Unsafe Bot',
        symbol: 'R_100',
        accountLoginId: 'VRTC100',
        accountMode: 'demo',
        contractType: 'CALL',
        templateKey: 'RSI_REVERSAL',
        stake: 10,
        martingaleMultiplier: 2,
      },
    });
    expect(badBot.status).toBe(400);

    const candles = Array.from({ length: 60 }, (_, i) => ({
      time: 1700000000 + i * 60,
      open: 100 + Math.sin(i * 0.4),
      high: 102 + Math.sin(i * 0.4),
      low: 98 + Math.sin(i * 0.4),
      close: 100.5 + Math.cos(i * 0.4),
    }));

    const backtest = await reqJson('/api/lab/backtest', {
      method: 'POST',
      token,
      body: {
        symbol: 'R_100',
        stake: 10,
        candles,
        dsl: {
          combinator: 'AND',
          timeframe: '60',
          contractDirection: 'CALL',
          duration: 5,
          durationUnit: 't',
          entryConditions: [
            { id: 'r1', leftIndicator: 'RSI', leftPeriod: 14, operator: 'LT', rightType: 'VALUE', rightValue: 55 },
          ],
          exitConditions: [],
        },
      },
    });
    expect(backtest.status).toBe(200);
    expect((backtest.json.report as { isSimulated: boolean }).isSimulated).toBe(true);
  });

  it('sets SameSite=Lax cookies by default, enforces CSRF on cookie mutations, omits verificationToken in production, encrypts MFA secrets, and rejects mismatched trade accountLoginId', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevSecret = process.env.SESSION_SECRET;
    const prevIframe = process.env.ENABLE_IFRAME_COOKIES;

    try {
      process.env.SESSION_SECRET = 'z'.repeat(40);
      process.env.NODE_ENV = 'production';
      delete process.env.ENABLE_IFRAME_COOKIES;

      const regProdRes = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-Proto': 'https',
        },
        body: JSON.stringify({
          email: 'sec.csrf@quantis.test',
          password: 'Password123',
          fullName: 'Security Auditor',
          country: 'KE',
        }),
      });
      expect(regProdRes.status).toBe(201);
      const regProdJson = (await regProdRes.json()) as Record<string, unknown>;
      // P1 #9: Never leak email verification token in NODE_ENV=production
      expect(regProdJson.verificationToken).toBeUndefined();

      // P1 #7: Cookie uses SameSite=Lax; Secure (no SameSite=None unless ENABLE_IFRAME_COOKIES=true)
      const setCookies = regProdRes.headers.getSetCookie ? regProdRes.headers.getSetCookie() : [];
      const sessionCookie = setCookies.find((c) => c.startsWith('quantis_session=')) || '';
      expect(sessionCookie).toContain('HttpOnly');
      expect(sessionCookie).toContain('SameSite=Lax');
      expect(sessionCookie).not.toContain('SameSite=None');
      const cookiePair = sessionCookie.split(';')[0];

      // P1 #8: Fetch CSRF token via /api/auth/session and verify cookie mutations require X-CSRF-Token
      const sessRes = await fetch(`${baseUrl}/api/auth/session`, {
        headers: { Cookie: cookiePair },
      });
      const sessJson = (await sessRes.json()) as { csrfToken?: string; user?: { id: string } };
      expect(sessJson.csrfToken).toBeTruthy();
      const userId = sessJson.user!.id;

      const blockedMutation = await fetch(`${baseUrl}/api/auth/preferences`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookiePair,
        },
        body: JSON.stringify({ defaultSymbol: 'R_75' }),
      });
      expect(blockedMutation.status).toBe(403);
      const blockedJson = (await blockedMutation.json()) as { code?: string };
      expect(blockedJson.code).toBe('CSRF_INVALID');

      const allowedMutation = await fetch(`${baseUrl}/api/auth/preferences`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookiePair,
          'X-CSRF-Token': sessJson.csrfToken!,
        },
        body: JSON.stringify({ defaultSymbol: 'R_75' }),
      });
      expect(allowedMutation.status).toBe(200);

      // P1 #7 opt-in iframe cookie test
      process.env.ENABLE_IFRAME_COOKIES = 'true';
      const loginIframeRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-Proto': 'https',
        },
        body: JSON.stringify({ email: 'sec.csrf@quantis.test', password: 'Password123' }),
      });
      expect(loginIframeRes.status).toBe(200);
      const iframeCookie = (loginIframeRes.headers.getSetCookie?.() || []).find((c) => c.startsWith('quantis_session=')) || '';
      expect(iframeCookie).toContain('SameSite=None');
      expect(iframeCookie).toContain('Partitioned');

      // P1 #10: MFA setup stores encrypted secret (`q2:...`), verifies enabling, and demands password on re-setup
      const bearerToken = String(((await loginIframeRes.json()) as { accessToken: string }).accessToken);
      const mfaSetup = await reqJson('/api/auth/mfa/setup', { method: 'POST', token: bearerToken });
      expect(mfaSetup.status).toBe(200);
      const secretPlain = String(mfaSetup.json.secret);
      const storedUser = store.findUserById(userId)!;
      expect(storedUser.mfaSecretEncrypted).toMatch(/^q2:/);
      expect(storedUser.mfaSecretEncrypted).not.toBe(secretPlain);

      const { computeTotpCode } = await import('../src/server/services/crypto.ts');
      const totpCode = computeTotpCode(secretPlain, 0);
      const mfaEnable = await reqJson('/api/auth/mfa/enable', {
        method: 'POST',
        token: bearerToken,
        body: { code: totpCode },
      });
      expect(mfaEnable.status).toBe(200);

      // Re-running MFA setup while already enabled without current password fails 401
      const mfaResetNoPass = await reqJson('/api/auth/mfa/setup', {
        method: 'POST',
        token: bearerToken,
        body: {},
      });
      expect(mfaResetNoPass.status).toBe(401);

      // P0 #5: /api/trade/execute rejects unowned/unknown accountLoginId instead of falling back to accounts[0]
      store.setDerivConnection({
        userId,
        primaryLoginId: 'VRTC_DEMO_ACC',
        activeLoginId: 'VRTC_DEMO_ACC',
        accessToken: 'tok_acc_check',
        scopes: ['trade'],
        status: 'CONNECTED',
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        lastSyncedAt: new Date().toISOString(),
        accounts: [
          {
            loginId: 'VRTC_DEMO_ACC',
            accountType: 'demo',
            currency: 'USD',
            balance: 5000,
            landingCompany: 'svg',
            status: 'ACTIVE',
            isActive: true,
            lastSyncedAt: new Date().toISOString(),
          },
        ],
      });

      const badAccountTrade = await reqJson('/api/trade/execute', {
        method: 'POST',
        token: bearerToken,
        body: {
          symbol: 'R_100',
          accountLoginId: 'CR_WRONG_ACC',
          contractType: 'CALL',
          stake: 5,
          duration: 5,
          durationUnit: 't',
        },
      });
      expect(badAccountTrade.status).toBe(400);
      expect(badAccountTrade.json.code).toBe('INVALID_ACCOUNT');
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
      if (prevIframe === undefined) delete process.env.ENABLE_IFRAME_COOKIES;
      else process.env.ENABLE_IFRAME_COOKIES = prevIframe;
    }
  });

  it('keys authenticated rate limits by userId and anonymous rate limits by client IP behind TRUST_PROXY_HOPS=2', async () => {
    const prevRateTest = process.env.ENABLE_RATE_LIMIT_TEST;
    const prevHops = process.env.TRUST_PROXY_HOPS;
    process.env.ENABLE_RATE_LIMIT_TEST = 'true';
    process.env.TRUST_PROXY_HOPS = '2';

    const proxyApp = await createApp();
    const proxyServer = http.createServer(proxyApp);
    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = proxyServer.address() as { port: number };
    const proxyBase = `http://127.0.0.1:${addr.port}`;

    try {
      const reg1 = await fetch(`${proxyBase}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.11, 10.0.0.1, 10.0.0.2' },
        body: JSON.stringify({ email: 'rl1@quantis.test', password: 'Password123', fullName: 'Rate User 1' }),
      });
      const token1 = String(((await reg1.json()) as { accessToken: string }).accessToken);

      const reg2 = await fetch(`${proxyBase}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.12, 10.0.0.1, 10.0.0.2' },
        body: JSON.stringify({ email: 'rl2@quantis.test', password: 'Password123', fullName: 'Rate User 2' }),
      });
      const token2 = String(((await reg2.json()) as { accessToken: string }).accessToken);

      // Authenticated route (/api/trade/execute, maxHits=30): User 1 hits 30 times behind shared client IP 203.0.113.50
      for (let i = 0; i < 30; i++) {
        const res = await fetch(`${proxyBase}/api/trade/execute`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token1}`,
            'X-Forwarded-For': '203.0.113.50, 10.1.0.1',
          },
          body: JSON.stringify({}),
        });
        expect(res.status).not.toBe(429);
      }

      // 31st request for User 1 MUST rate-limit (429)
      const user1Limited = await fetch(`${proxyBase}/api/trade/execute`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token1}`,
          'X-Forwarded-For': '203.0.113.50, 10.1.0.1',
        },
        body: JSON.stringify({}),
      });
      expect(user1Limited.status).toBe(429);

      // User 2 from the EXACT SAME IP MUST NOT be blocked because authenticated route keys by userId
      const user2Allowed = await fetch(`${proxyBase}/api/trade/execute`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token2}`,
          'X-Forwarded-For': '203.0.113.50, 10.1.0.1',
        },
        body: JSON.stringify({}),
      });
      expect(user2Allowed.status).toBe(400); // payload validation, NOT 429

      // Anonymous route (/api/auth/login, maxHits=20): shares IP 198.51.100.77 even as proxy hops rotate
      for (let i = 0; i < 20; i++) {
        const res = await fetch(`${proxyBase}/api/auth/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': `198.51.100.77, 10.2.0.${i}`,
          },
          body: JSON.stringify({ email: 'nobody@quantis.test', password: 'wrong' }),
        });
        expect(res.status).toBe(401);
      }

      const anonIpBlocked = await fetch(`${proxyBase}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '198.51.100.77, 10.9.9.1',
        },
        body: JSON.stringify({ email: 'nobody@quantis.test', password: 'wrong' }),
      });
      expect(anonIpBlocked.status).toBe(429);

      // Different real client IP behind same 2 proxies is NOT blocked
      const otherClientAllowed = await fetch(`${proxyBase}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '198.51.100.88, 10.9.9.1',
        },
        body: JSON.stringify({ email: 'nobody@quantis.test', password: 'wrong' }),
      });
      expect(otherClientAllowed.status).toBe(401);

      // Secondary email-keyed limiter (25 attempts per 5m) blocks distributed brute-force even across fresh IPs
      const bruteEmail = 'distributed.target@quantis.test';
      for (let i = 0; i < 25; i++) {
        const res = await fetch(`${proxyBase}/api/auth/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': `203.0.114.${i + 10}, 10.9.9.1`,
          },
          body: JSON.stringify({ email: bruteEmail, password: 'wrong' }),
        });
        expect(res.status).toBe(401);
      }

      const emailBlocked = await fetch(`${proxyBase}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '203.0.114.200, 10.9.9.1',
        },
        body: JSON.stringify({ email: bruteEmail, password: 'wrong' }),
      });
      expect(emailBlocked.status).toBe(429);
    } finally {
      if (prevRateTest === undefined) delete process.env.ENABLE_RATE_LIMIT_TEST;
      else process.env.ENABLE_RATE_LIMIT_TEST = prevRateTest;
      if (prevHops === undefined) delete process.env.TRUST_PROXY_HOPS;
      else process.env.TRUST_PROXY_HOPS = prevHops;
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
    }
  });
});



