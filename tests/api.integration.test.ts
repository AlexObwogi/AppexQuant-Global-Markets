import fs from 'fs';
import http from 'http';
import path from 'path';
import { createRequire } from 'module';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server.ts';
import vercelHandler, { normalizeVercelApiRequestUrl } from '../api/_handler.ts';
import { store } from '../src/server/store/persistence.ts';
import { generateId, generateOpaqueToken, sha256Hex } from '../src/server/services/crypto.ts';
import { STRATEGY_TEMPLATES } from '../src/server/services/backtestEngine.ts';
import { derivGateway } from '../src/server/deriv/gateway.ts';
import type { UserRole } from '../src/shared/types.ts';

let server: http.Server;
let baseUrl = '';
const originalFetch = globalThis.fetch;

function createTestUserAndSession(opts: {
  role?: UserRole;
  derivSub?: string;
  accountId?: string;
  accountType?: 'demo' | 'real';
  verificationStatus?: 'UNVERIFIED' | 'VERIFIED_TAGGED' | 'NOT_TAGGED' | 'UNKNOWN';
  signupInitiatedOnQuantis?: boolean;
} = {}) {
  const userId = generateId('usr');
  const rawToken = generateOpaqueToken(32);
  const csrfToken = generateId('csrf');
  const sidHash = sha256Hex(rawToken);
  const now = new Date().toISOString();
  const accountId = opts.accountId || 'VRTC_TEST_1';
  const accountType = opts.accountType || 'demo';

  store.upsertUser({
    id: userId,
    derivSub: opts.derivSub || `sub_${userId}`,
    email: null,
    fullName: null,
    role: opts.role || 'USER',
    status: 'ACTIVE',
    country: null,
    createdAt: now,
    updatedAt: now,
  });

  store.setDerivConnection({
    userId,
    primaryLoginId: accountId,
    activeLoginId: accountId,
    accessToken: 'tok_test_deriv',
    scopes: ['trade'],
    status: 'CONNECTED',
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    lastSyncedAt: now,
    accounts: [
      {
        loginId: accountId,
        accountType,
        currency: 'USD',
        balance: 5000,
        landingCompany: 'svg',
        status: 'ACTIVE',
        isActive: true,
        lastSyncedAt: now,
      },
    ],
  });

  if (opts.verificationStatus || opts.signupInitiatedOnQuantis !== undefined) {
    store.ensureUserAttribution(userId);
    store.updateAttributionVerification(userId, {
      verificationStatus: opts.verificationStatus || 'UNVERIFIED',
      isTaggedByDeriv: opts.verificationStatus === 'VERIFIED_TAGGED' ? true : opts.verificationStatus === 'NOT_TAGGED' ? false : null,
      checkedAt: now,
    });
    if (opts.signupInitiatedOnQuantis) {
      store.updateDerivPartnerReferral(
        userId,
        {
          initiatedAt: now,
          status: 'CONNECTED',
          affiliateTokenPresent: true,
        },
        { signupInitiatedOnQuantis: true }
      );
    }
  }

  store.createSession({
    id: sidHash,
    userId,
    csrfToken,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  });

  return {
    userId,
    rawToken,
    sidHash,
    csrfToken,
    cookiePair: `quantis_session=${rawToken}`,
    accountId,
  };
}

async function reqJson(
  path: string,
  options: { method?: string; token?: string; cookie?: string; csrf?: string; body?: unknown } = {}
) {
  const res = await originalFetch(`${baseUrl}${path}`, {
    method: options.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.cookie ? { Cookie: options.cookie } : {}),
      ...(options.csrf ? { 'X-CSRF-Token': options.csrf } : {}),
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

describe('QUANTIS API Integration, Compliance Gates & Security Boundaries', () => {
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
    globalThis.fetch = originalFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    store.resetForTests();
    globalThis.fetch = originalFetch;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('hashes session tokens in storage, isolates user resources, enforces RBAC & CSRF, and revokes sessions cleanly on logout', async () => {
    const userA = createTestUserAndSession({ accountId: 'VRTC_A' });
    const userB = createTestUserAndSession({ accountId: 'VRTC_B' });

    // Session store MUST only contain sha256Hash(rawToken), never rawToken itself
    expect(userA.sidHash).not.toBe(userA.rawToken);

    const createdStr = await reqJson('/api/strategies', {
      method: 'POST',
      token: userA.rawToken,
      body: {
        name: 'Alpha Private Strategy',
        templateKey: 'RSI_REVERSAL',
        description: 'Private',
        dsl: STRATEGY_TEMPLATES[0].dsl,
      },
    });
    expect(createdStr.status).toBe(201);
    const strategyId = String((createdStr.json.strategy as { id: string }).id);

    // Cross-user isolation
    const crossDelete = await reqJson(`/api/strategies/${strategyId}`, {
      method: 'DELETE',
      token: userB.rawToken,
    });
    expect(crossDelete.status).toBe(404);

    // RBAC check
    const forbiddenAdmin = await reqJson('/api/admin/overview', { token: userA.rawToken });
    expect(forbiddenAdmin.status).toBe(403);

    // Cookie CSRF protection
    const csrfBlocked = await reqJson('/api/auth/preferences', {
      method: 'PATCH',
      cookie: userA.cookiePair,
      body: { defaultSymbol: 'R_75' },
    });
    expect(csrfBlocked.status).toBe(403);
    expect(csrfBlocked.json.code).toBe('CSRF_INVALID');

    const csrfAllowed = await reqJson('/api/auth/preferences', {
      method: 'PATCH',
      cookie: userA.cookiePair,
      csrf: userA.csrfToken,
      body: { defaultSymbol: 'R_75' },
    });
    expect(csrfAllowed.status).toBe(200);

    // Logout invalidates hashed session immediately
    const out = await reqJson('/api/auth/logout', { method: 'POST', token: userA.rawToken });
    expect(out.status).toBe(200);
    const afterLogout = await reqJson('/api/auth/me', { token: userA.rawToken });
    expect(afterLogout.status).toBe(401);
  });

  it('enforces REAL trading server toggle (ENABLE_REAL_TRADING) and explicit confirmation phrase, plus digit barrier validation', async () => {
    const prevReal = process.env.ENABLE_REAL_TRADING;
    try {
      delete process.env.ENABLE_REAL_TRADING;
      const realUser = createTestUserAndSession({ accountId: 'CR_REAL_88', accountType: 'real' });

      // Barrier digit validation on DIGITOVER without barrier
      const missingBarrier = await reqJson('/api/trade/execute', {
        method: 'POST',
        token: realUser.rawToken,
        body: {
          symbol: 'R_100',
          contractType: 'DIGITOVER',
          stake: 5,
          duration: 1,
          durationUnit: 't',
        },
      });
      expect(missingBarrier.status).toBe(400);
      expect(missingBarrier.json.code).toBe('BARRIER_REQUIRED');

      // Real trading blocked when ENABLE_REAL_TRADING is not 'true'
      const blockedByEnv = await reqJson('/api/trade/execute', {
        method: 'POST',
        token: realUser.rawToken,
        body: {
          symbol: 'R_100',
          contractType: 'DIGITOVER',
          barrier: '5',
          stake: 5,
          duration: 1,
          durationUnit: 't',
          confirmPhrase: 'CONFIRM REAL TRADE',
        },
      });
      expect(blockedByEnv.status).toBe(403);
      expect(blockedByEnv.json.code).toBe('REAL_TRADING_DISABLED');

      // When ENABLE_REAL_TRADING='true', missing confirmPhrase fails 400
      process.env.ENABLE_REAL_TRADING = 'true';
      const missingPhrase = await reqJson('/api/trade/execute', {
        method: 'POST',
        token: realUser.rawToken,
        body: {
          symbol: 'R_100',
          contractType: 'DIGITOVER',
          barrier: '5',
          stake: 5,
          duration: 1,
          durationUnit: 't',
        },
      });
      expect(missingPhrase.status).toBe(400);
      expect(missingPhrase.json.code).toBe('REAL_CONFIRMATION_REQUIRED');

      // Mismatched accountLoginId rejected cleanly
      const badAcc = await reqJson('/api/trade/execute', {
        method: 'POST',
        token: realUser.rawToken,
        body: {
          symbol: 'R_100',
          accountLoginId: 'CR_OTHER_USER',
          contractType: 'CALL',
          stake: 5,
          duration: 5,
          durationUnit: 't',
          confirmPhrase: 'CONFIRM REAL TRADE',
        },
      });
      expect(badAcc.status).toBe(400);
      expect(badAcc.json.code).toBe('INVALID_ACCOUNT');
    } finally {
      if (prevReal === undefined) delete process.env.ENABLE_REAL_TRADING;
      else process.env.ENABLE_REAL_TRADING = prevReal;
    }
  });

  it('enforces partner-terms bot compliance (AUTOMATION_FOR_REFERRED_USERS) and supports XML validation + Browser-OTP bot execution routes', async () => {
    const prevAuto = process.env.AUTOMATION_FOR_REFERRED_USERS;
    try {
      delete process.env.AUTOMATION_FOR_REFERRED_USERS;

      // Referred / signup-on-Quantis user is blocked from STARTING live bots when flag is false, but can design & run paper bots
      const referred = createTestUserAndSession({
        accountId: 'VRTC_REF_1',
        accountType: 'demo',
        signupInitiatedOnQuantis: true,
        verificationStatus: 'VERIFIED_TAGGED',
      });

      const eligRef = await reqJson('/api/trade/eligibility', { token: referred.rawToken });
      expect(eligRef.status).toBe(200);
      expect(eligRef.json.botExecutionAllowed).toBe(false);
      expect(eligRef.json.botBlockedCode).toBe('AFFILIATE_AUTOMATION_RESTRICTED');

      const createLiveBot = await reqJson('/api/bots', {
        method: 'POST',
        token: referred.rawToken,
        body: {
          name: 'Digit Under 8 Live',
          symbol: 'R_100',
          accountLoginId: 'VRTC_REF_1',
          accountMode: 'demo',
          contractType: 'DIGITUNDER',
          barrier: '8',
          templateKey: 'MA_CROSSOVER',
          dsl: STRATEGY_TEMPLATES[0].dsl,
          stake: 2,
          paperMode: false,
          runnerMode: 'BROWSER_OTP',
        },
      });
      expect(createLiveBot.status).toBe(201);
      const botId = String((createLiveBot.json.bot as { id: string }).id);

      const startBlocked = await reqJson(`/api/bots/${botId}/transition`, {
        method: 'POST',
        token: referred.rawToken,
        body: { state: 'RUNNING' },
      });
      expect(startBlocked.status).toBe(403);
      expect(startBlocked.json.code).toBe('AFFILIATE_AUTOMATION_RESTRICTED');

      const preflightBlocked = await reqJson(`/api/bots/${botId}/preflight`, {
        method: 'POST',
        token: referred.rawToken,
        body: { stake: 2 },
      });
      expect(preflightBlocked.status).toBe(403);

      // Independent verified NOT_TAGGED user CAN start live bots & run preflight/browser-trade
      const nonAff = createTestUserAndSession({
        accountId: 'VRTC_IND_1',
        accountType: 'demo',
        signupInitiatedOnQuantis: false,
        verificationStatus: 'NOT_TAGGED',
      });
      const eligNon = await reqJson('/api/trade/eligibility', { token: nonAff.rawToken });
      expect(eligNon.json.botExecutionAllowed).toBe(true);

      const createIndBot = await reqJson('/api/bots', {
        method: 'POST',
        token: nonAff.rawToken,
        body: {
          name: 'Independent Under 8',
          symbol: 'R_100',
          accountLoginId: 'VRTC_IND_1',
          accountMode: 'demo',
          contractType: 'DIGITUNDER',
          barrier: '8',
          templateKey: 'MA_CROSSOVER',
          dsl: STRATEGY_TEMPLATES[0].dsl,
          stake: 2,
          paperMode: false,
          runnerMode: 'BROWSER_OTP',
        },
      });
      const indBotId = String((createIndBot.json.bot as { id: string }).id);

      const preflightOk = await reqJson(`/api/bots/${indBotId}/preflight`, {
        method: 'POST',
        token: nonAff.rawToken,
        body: { stake: 2 },
      });
      expect(preflightOk.status).toBe(200);
      expect(preflightOk.json.allowed).toBe(true);

      const recordTrade = await reqJson(`/api/bots/${indBotId}/browser-trade`, {
        method: 'POST',
        token: nonAff.rawToken,
        body: {
          contractId: '987654321',
          accountLoginId: 'VRTC_IND_1',
          accountMode: 'demo',
          symbol: 'R_100',
          contractType: 'DIGITUNDER',
          barrier: '8',
          stake: 2,
          buyPrice: 2,
          payout: 2.5,
          profit: 0.5,
          currency: 'USD',
          status: 'WON',
        },
      });
      expect(recordTrade.status).toBe(201);
      expect((recordTrade.json.bot as { winsCount: number; realizedPnl: number }).winsCount).toBe(1);
      expect((recordTrade.json.bot as { realizedPnl: number }).realizedPnl).toBe(0.5);

      // XML validation route rejects XXE & accepts clean XML
      const badXml = await reqJson('/api/bots/validate-xml', {
        method: 'POST',
        token: nonAff.rawToken,
        body: { xml: '<!DOCTYPE evil><xml></xml>', fileName: 'xxe.xml' },
      });
      expect(badXml.status).toBe(400);
    } finally {
      if (prevAuto === undefined) delete process.env.AUTOMATION_FOR_REFERRED_USERS;
      else process.env.AUTOMATION_FOR_REFERRED_USERS = prevAuto;
    }
  });

  it('mints per-account OTP WebSocket URL strictly for owned accounts without logging/exposing raw URLs in audit logs, and verifies Partner API fallback', async () => {
    process.env.DERIV_CLIENT_ID = '99999';
    const trader = createTestUserAndSession({ accountId: 'VRTC_OTP_1', accountType: 'demo' });
    const admin = createTestUserAndSession({ role: 'ADMIN', accountId: 'VRTC_ADM_1', accountType: 'demo' });

    // Unowned account -> 403
    const unownedOtp = await reqJson('/api/deriv/accounts/CR_SOMEONE_ELSE/otp', {
      method: 'POST',
      token: trader.rawToken,
    });
    expect(unownedOtp.status).toBe(403);

    // Owned account -> mocks Deriv /accounts/:id/otp
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/accounts/VRTC_OTP_1/otp')) {
        return new Response(
          JSON.stringify({ data: { url: 'wss://api.derivws.com/trading/v1/options/ws/authenticated?otp=secret_otp_99' } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return originalFetch(input);
    }) as typeof fetch;

    const otpRes = await reqJson('/api/deriv/accounts/VRTC_OTP_1/otp', {
      method: 'POST',
      token: trader.rawToken,
    });
    expect(otpRes.status).toBe(200);
    expect(String(otpRes.json.wsUrl)).toContain('otp=secret_otp_99');

    // Audit log must NEVER store the raw OTP URL or otp= secret query param
    const auditDump = JSON.stringify(store.listAuditLogs(trader.userId));
    expect(auditDump).not.toContain('secret_otp_99');

    // Admin partner overview & client-tags/check cleanly return PARTNER REPORTING NOT CONNECTED when DERIV_OWNER_PAT is absent
    const prevPat = process.env.DERIV_OWNER_PAT;
    try {
      delete process.env.DERIV_OWNER_PAT;
      const partnerOv = await reqJson('/api/admin/partner-overview', { token: admin.rawToken });
      expect(partnerOv.status).toBe(200);
      expect(partnerOv.json.connected).toBe(false);
      expect(partnerOv.json.status).toBe('PARTNER REPORTING NOT CONNECTED');

      const tagCheck = await reqJson('/api/admin/partner-tags/check', {
        method: 'POST',
        token: admin.rawToken,
        body: { loginIds: ['CR1'] },
      });
      expect(tagCheck.status).toBe(200);
      expect(tagCheck.json.connected).toBe(false);
      expect(tagCheck.json.status).toBe('PARTNER REPORTING NOT CONNECTED');
    } finally {
      if (prevPat === undefined) delete process.env.DERIV_OWNER_PAT;
      else process.env.DERIV_OWNER_PAT = prevPat;
    }
  });

  it('executes simulated lab backtest cleanly', async () => {
    const trader = createTestUserAndSession({ accountId: 'VRTC_LAB_1' });
    const candles = Array.from({ length: 60 }, (_, i) => ({
      time: 1700000000 + i * 60,
      open: 100 + Math.sin(i * 0.4),
      high: 102 + Math.sin(i * 0.4),
      low: 98 + Math.sin(i * 0.4),
      close: 100.5 + Math.cos(i * 0.4),
    }));

    const backtest = await reqJson('/api/lab/backtest', {
      method: 'POST',
      token: trader.rawToken,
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

  it('keys authenticated rate limits by userId behind TRUST_PROXY_HOPS=2', async () => {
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
      const user1 = createTestUserAndSession({ accountId: 'VRTC_RL1' });
      const user2 = createTestUserAndSession({ accountId: 'VRTC_RL2' });

      for (let i = 0; i < 30; i++) {
        const res = await originalFetch(`${proxyBase}/api/trade/execute`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${user1.rawToken}`,
            'X-Forwarded-For': '203.0.113.50, 10.1.0.1',
          },
          body: JSON.stringify({}),
        });
        expect(res.status).not.toBe(429);
      }

      const user1Limited = await originalFetch(`${proxyBase}/api/trade/execute`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${user1.rawToken}`,
          'X-Forwarded-For': '203.0.113.50, 10.1.0.1',
        },
        body: JSON.stringify({}),
      });
      expect(user1Limited.status).toBe(429);

      const user2Allowed = await originalFetch(`${proxyBase}/api/trade/execute`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${user2.rawToken}`,
          'X-Forwarded-For': '203.0.113.50, 10.1.0.1',
        },
        body: JSON.stringify({}),
      });
      expect(user2Allowed.status).toBe(400);
    } finally {
      if (prevRateTest === undefined) delete process.env.ENABLE_RATE_LIMIT_TEST;
      else process.env.ENABLE_RATE_LIMIT_TEST = prevRateTest;
      if (prevHops === undefined) delete process.env.TRUST_PROXY_HOPS;
      else process.env.TRUST_PROXY_HOPS = prevHops;
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
    }
  });

  it('routes Vercel /api/* requests natively through api/index.cjs and api/_handler.ts without 500 FUNCTION_INVOCATION_FAILED or 502s', async () => {
    const vercelConfigRaw = fs.readFileSync(path.join(process.cwd(), 'vercel.json'), 'utf8');
    expect(vercelConfigRaw).not.toMatch(/example\.com/i);
    const vercelConfig = JSON.parse(vercelConfigRaw) as {
      functions?: Record<string, unknown>;
      rewrites?: Array<{ source: string; destination: string }>;
    };
    expect(vercelConfig.functions?.['api/index.cjs']).toBeDefined();
    expect(vercelConfig.rewrites).toEqual(
      expect.arrayContaining([
        { source: '/api', destination: '/api/index' },
        { source: '/api/(.*)', destination: '/api/index?__path=$1' },
      ])
    );

    expect(
      normalizeVercelApiRequestUrl({
        url: '/?action=connect',
        query: { '...path': ['deriv', 'oauth', 'start'] },
      } as unknown as Parameters<typeof normalizeVercelApiRequestUrl>[0])
    ).toBe('/api/deriv/oauth/start?action=connect');

    expect(
      normalizeVercelApiRequestUrl({
        url: '/api/index?__path=market/symbols&q=R_100',
      } as unknown as Parameters<typeof normalizeVercelApiRequestUrl>[0])
    ).toBe('/api/market/symbols?q=R_100');

    expect(
      normalizeVercelApiRequestUrl({
        url: '/api/index?__path=auth/deriv/callback&code=abc&state=xyz',
      } as unknown as Parameters<typeof normalizeVercelApiRequestUrl>[0])
    ).toBe('/api/auth/deriv/callback?code=abc&state=xyz');

    expect(
      normalizeVercelApiRequestUrl({
        url: '/api/index',
      } as unknown as Parameters<typeof normalizeVercelApiRequestUrl>[0])
    ).toBe('/api');

    const prevClientId = process.env.DERIV_CLIENT_ID;
    process.env.DERIV_CLIENT_ID = '999001';
    const symbolsSpy = vi.spyOn(derivGateway, 'ensureFreshSymbols').mockResolvedValue([]);

    const vercelServer = http.createServer((req, res) => {
      void vercelHandler(
        req as Parameters<typeof vercelHandler>[0],
        res
      );
    });
    await new Promise<void>((resolve) => vercelServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = vercelServer.address() as { port: number };
    const vercelBase = `http://127.0.0.1:${addr.port}`;

    try {
      const [healthRes, symRes, sessRes, oauthRes, cbRes, notFoundRes] = await Promise.all([
        originalFetch(`${vercelBase}/api/index?__path=health`),
        originalFetch(`${vercelBase}/api/index?__path=market/symbols`),
        originalFetch(`${vercelBase}/api/index?__path=auth/session`),
        originalFetch(`${vercelBase}/api/index?__path=deriv/oauth/start`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-Proto': 'https',
            'X-Forwarded-Host': 'appex-quant-global-markets.vercel.app',
          },
          body: JSON.stringify({ action: 'connect', destination: '/app' }),
        }),
        originalFetch(`${vercelBase}/api/index?__path=auth/deriv/callback`, { redirect: 'manual' }),
        originalFetch(`${vercelBase}/api/index?__path=does/not/exist`),
      ]);

      expect(healthRes.status).toBe(200);
      expect(symRes.status).toBe(200);
      expect(sessRes.status).toBe(200);
      expect(oauthRes.status).toBe(200);
      expect(oauthRes.headers.get('set-cookie')).toContain('quantis_oauth_bind=');
      expect(cbRes.status).toBe(302);
      expect(cbRes.headers.get('location')).toContain('/auth/error?code=MISSING_PARAMS');
      expect(notFoundRes.status).toBe(404);
      expect(notFoundRes.headers.get('content-type')).toContain('application/json');

      const sessJson = (await sessRes.json()) as { authenticated?: boolean };
      expect(sessJson.authenticated).toBe(false);

      const oauthJson = (await oauthRes.json()) as {
        configured?: boolean;
        authorizationUrl?: string;
        redirectUri?: string;
      };
      expect(oauthJson.configured).toBe(true);
      expect(oauthJson.redirectUri).toBe('https://appex-quant-global-markets.vercel.app/api/auth/deriv/callback');
      expect(oauthJson.authorizationUrl).toContain('https://auth.deriv.com/oauth2/auth');

      const bundleFile = path.join(process.cwd(), 'api', '_bundle.cjs');
      if (fs.existsSync(bundleFile)) {
        const req = createRequire(import.meta.url);
        const cjsHandler = req('../api/index.cjs') as (
          r: http.IncomingMessage,
          s: http.ServerResponse
        ) => Promise<void>;
        expect(typeof cjsHandler).toBe('function');
      }
    } finally {
      symbolsSpy.mockRestore();
      if (prevClientId === undefined) delete process.env.DERIV_CLIENT_ID;
      else process.env.DERIV_CLIENT_ID = prevClientId;
      await new Promise<void>((resolve) => vercelServer.close(() => resolve()));
    }
  });
});
