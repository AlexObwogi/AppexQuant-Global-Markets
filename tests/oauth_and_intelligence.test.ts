import http from 'http';
import crypto from 'crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server.ts';
import { store } from '../src/server/store/persistence.ts';
import {
  exchangeDerivAuthorizationCode,
  getSafeDerivConnection,
  initiateDerivOAuth,
  isAllowedRedirectUri,
  refreshDerivAccessToken,
  switchDerivActiveAccount,
} from '../src/server/deriv/oauth.ts';
import { derivGateway } from '../src/server/deriv/gateway.ts';
import { evaluateMarketAlertsForUser, evaluateSignalsLifecycle, isWithinQuietHours } from '../src/server/services/marketIntelligence.ts';

let server: http.Server;
let baseUrl = '';
const originalFetch = globalThis.fetch;

async function reqJson(
  path: string,
  options: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {}
) {
  const res = await originalFetch(`${baseUrl}${path}`, {
    method: options.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.headers || {}),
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

describe('QUANTIS OAuth Recovery, Attribution, Smart Scan & Retention', () => {
  beforeAll(async () => {
    process.env.DERIV_CLIENT_ID = '99999';
    process.env.DERIV_OAUTH_SECRET = 'test_client_secret_value';
    process.env.DERIV_AFFILIATE_TOKEN = 'aff_quantis_test_token';
    process.env.DERIV_OAUTH_SCOPES = 'read trade admin payments';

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

  it('rejects arbitrary redirect URIs and accepts allowlisted dev/preview/local callback paths', () => {
    const devOrigin = 'https://ais-dev-qpjiklxeyqhkvi5epx2cfg-124419270339.europe-west2.run.app';
    const preOrigin = 'https://ais-pre-qpjiklxeyqhkvi5epx2cfg-124419270339.europe-west2.run.app';

    expect(isAllowedRedirectUri(`${devOrigin}/api/auth/deriv/callback`, devOrigin)).toBe(true);
    expect(isAllowedRedirectUri(`${preOrigin}/auth/callback`, preOrigin)).toBe(true);
    expect(isAllowedRedirectUri(`${preOrigin}/callback`, preOrigin)).toBe(true);
    expect(isAllowedRedirectUri('http://localhost:3000/api/deriv/callback', 'http://localhost:3000')).toBe(true);
    expect(isAllowedRedirectUri('https://evil-phishing.example.com/api/auth/deriv/callback', devOrigin)).toBe(false);
    expect(isAllowedRedirectUri(`${devOrigin}/arbitrary/path`, devOrigin)).toBe(false);
  });

  it('strictly separates connect vs signup flows, sends client_secret & PKCE verifier, prevents replay, and switches Real/Demo accounts', async () => {
    const reg = await reqJson('/api/auth/register', {
      method: 'POST',
      body: {
        email: 'oauth.trader@quantis.test',
        password: 'Password123',
        fullName: 'OAuth Trader',
        attribution: {
          t: 'partner_123',
          utm_source: 'partner_blog',
          utm_campaign: 'q4_launch',
        },
      },
    });
    expect(reg.status).toBe(201);
    const token = String(reg.json.accessToken);
    const userId = String((reg.json.user as { id: string }).id);

    // Connect Existing flow MUST NOT send prompt=registration or affiliate_token
    const connectInit = initiateDerivOAuth({
      origin: 'https://ais-pre-example.run.app',
      userId,
      action: 'connect',
      destination: '/app/connections',
    });
    expect(connectInit.configured).toBe(true);
    const connectUrl = new URL(connectInit.authorizationUrl!);
    expect(connectUrl.searchParams.get('client_id')).toBe('99999');
    expect(connectUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(connectUrl.searchParams.get('scope')).toBe('read trade admin payments');
    expect(connectUrl.searchParams.get('prompt')).toBeNull();
    expect(connectUrl.searchParams.get('affiliate_token')).toBeNull();

    // Signup flow MUST include prompt=registration & affiliate attribution params
    const signupInit = initiateDerivOAuth({
      origin: 'https://ais-pre-example.run.app',
      userId,
      action: 'signup',
      destination: '/app/partners',
    });
    const signupUrl = new URL(signupInit.authorizationUrl!);
    expect(signupUrl.searchParams.get('prompt')).toBe('registration');
    expect(signupUrl.searchParams.get('affiliate_token')).toBe('aff_quantis_test_token');
    expect(signupUrl.searchParams.get('t')).toBe('partner_123');
    expect(signupUrl.searchParams.get('utm_campaign')).toBe('q4_launch');

    // Mock Deriv OAuth token + account discovery endpoints
    let capturedTokenBody = '';
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/oauth2/token')) {
        capturedTokenBody = String(init?.body || '');
        return new Response(
          JSON.stringify({
            access_token: 'deriv_access_mock_token',
            refresh_token: 'deriv_refresh_mock_token',
            expires_in: 3600,
            scope: 'read trade admin payments',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/accounts')) {
        return new Response(
          JSON.stringify({
            data: [
              { account_id: 'VRTC90001', account_type: 'demo', currency: 'USD', balance: 10000, status: 'ACTIVE' },
              { account_id: 'CR50001', account_type: 'real', currency: 'USD', balance: 425.5, status: 'ACTIVE' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    const exchanged = await exchangeDerivAuthorizationCode({
      code: 'auth_code_xyz',
      state: signupInit.state!,
      origin: 'https://ais-pre-example.run.app',
    });

    const parsedBody = new URLSearchParams(capturedTokenBody);
    expect(parsedBody.get('client_secret')).toBe('test_client_secret_value');
    expect(parsedBody.get('code')).toBe('auth_code_xyz');
    expect(parsedBody.get('grant_type')).toBe('authorization_code');
    const verifier = parsedBody.get('code_verifier')!;
    const derivedChallenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    expect(derivedChallenge).toBe(signupUrl.searchParams.get('code_challenge'));

    // Prefers real account when present and preserves both real & demo
    expect(exchanged.connection.connected).toBe(true);
    expect(exchanged.connection.activeLoginId).toBe('CR50001');
    expect(exchanged.connection.accountType).toBe('real');
    expect(exchanged.connection.accounts).toHaveLength(2);

    // State cannot be replayed
    await expect(
      exchangeDerivAuthorizationCode({
        code: 'auth_code_xyz',
        state: signupInit.state!,
        origin: 'https://ais-pre-example.run.app',
      })
    ).rejects.toThrow(/invalid, already used, or expired/i);

    // Switching to demo preserves connection & updates active login
    const switched = switchDerivActiveAccount(userId, 'VRTC90001');
    expect(switched.activeLoginId).toBe('VRTC90001');
    expect(switched.accountType).toBe('demo');

    // First-touch attribution cannot be overwritten once set
    const partnerRes = await reqJson('/api/partners/attribution', {
      method: 'POST',
      token,
      body: { t: 'hijack_attacker_code', affiliate_token: 'other_token' },
    });
    expect(partnerRes.status).toBe(200);
    expect((partnerRes.json.attribution as { firstTouch: { t: string } }).firstTouch.t).toBe('partner_123');
  });

  it('serves all OAuth callback path aliases cleanly and rejects invalid state without crashing', async () => {
    const aliases = ['/api/auth/deriv/callback', '/api/deriv/callback', '/auth/deriv/callback', '/callback', '/auth/callback?error=access_denied'];
    for (const path of aliases) {
      const target = path.includes('?') ? path : `${path}?code=bad&state=invalid_state`;
      const res = await originalFetch(`${baseUrl}${target}`);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('OAUTH_AUTH_ERROR');
    }
  });

  it('pauses active bots and marks REQUIRES_REAUTHORIZATION when refresh token fails without logging out QUANTIS user', async () => {
    const reg = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'expiry@quantis.test', password: 'Password123', fullName: 'Expiry Trader' },
    });
    const token = String(reg.json.accessToken);
    const userId = String((reg.json.user as { id: string }).id);

    store.setDerivConnection({
      userId,
      primaryLoginId: 'VRTC777',
      activeLoginId: 'VRTC777',
      accessToken: 'expired_token',
      refreshToken: 'bad_refresh_token',
      scopes: ['read', 'trade'],
      status: 'CONNECTED',
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      lastSyncedAt: new Date().toISOString(),
      accounts: [
        {
          loginId: 'VRTC777',
          accountType: 'demo',
          currency: 'USD',
          balance: 10000,
          landingCompany: 'svg',
          status: 'ACTIVE',
          isActive: true,
          lastSyncedAt: new Date().toISOString(),
        },
      ],
    });

    const botCreate = await reqJson('/api/bots', {
      method: 'POST',
      token,
      body: {
        name: 'Paper EMA Bot',
        symbol: 'R_100',
        accountLoginId: 'VRTC777',
        accountMode: 'demo',
        contractType: 'CALL',
        templateKey: 'MA_CROSSOVER',
        paperMode: true,
        dsl: {
          combinator: 'AND',
          timeframe: '60',
          contractDirection: 'CALL',
          duration: 5,
          durationUnit: 't',
          entryConditions: [{ id: '1', leftIndicator: 'RSI', leftPeriod: 14, operator: 'LT', rightType: 'VALUE', rightValue: 50 }],
          exitConditions: [],
        },
        stake: 10,
      },
    });
    expect(botCreate.status).toBe(201);
    const botId = String((botCreate.json.bot as { id: string }).id);
    await reqJson(`/api/bots/${botId}/transition`, { method: 'POST', token, body: { state: 'RUNNING' } });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/oauth2/token')) {
        return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    const refreshed = await refreshDerivAccessToken(userId);
    expect(refreshed).toBe(false);
    expect(getSafeDerivConnection(userId).status).toBe('REQUIRES_REAUTHORIZATION');
    expect(store.getBot(userId, botId)?.state).toBe('REQUIRES_REAUTHORIZATION');

    // QUANTIS workspace session MUST remain valid
    const me = await reqJson('/api/auth/me', { token });
    expect(me.status).toBe(200);
  });

  it('supports strategy versioning duplication, multi-watchlist, quiet-hour alerts, signals lifecycle, and admin diagnostics', async () => {
    process.env.ADMIN_EMAILS = 'admin.ops@quantis.test';
    const regUser = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'intel@quantis.test', password: 'Password123', fullName: 'Intel Trader' },
    });
    const token = String(regUser.json.accessToken);
    const userId = String((regUser.json.user as { id: string }).id);

    // Strategy save + duplicate version
    const strRes = await reqJson('/api/strategies', {
      method: 'POST',
      token,
      body: {
        name: 'Momentum Core',
        templateKey: 'RSI_REVERSAL',
        description: 'Base version',
        dsl: {
          combinator: 'AND',
          timeframe: '60',
          contractDirection: 'CALL',
          duration: 5,
          durationUnit: 't',
          entryConditions: [{ id: '1', leftIndicator: 'RSI', leftPeriod: 14, operator: 'LT', rightType: 'VALUE', rightValue: 30 }],
          exitConditions: [],
        },
      },
    });
    expect(strRes.status).toBe(201);
    const strId = String((strRes.json.strategy as { id: string }).id);

    const dupRes = await reqJson(`/api/strategies/${strId}/duplicate`, { method: 'POST', token });
    expect(dupRes.status).toBe(201);
    expect((dupRes.json.strategy as { version: number; parentStrategyId: string }).version).toBe(2);
    expect((dupRes.json.strategy as { parentStrategyId: string }).parentStrategyId).toBe(strId);

    // Multi-watchlist update
    const wlRes = await reqJson('/api/watchlists', {
      method: 'PUT',
      token,
      body: {
        groups: [
          { id: 'wl_1', name: 'Synthetics', symbols: ['R_100', 'R_75'] },
          { id: 'wl_2', name: 'Forex & Metals', symbols: ['frxEURUSD', 'frxXAUUSD'] },
        ],
      },
    });
    expect(wlRes.status).toBe(200);
    expect((wlRes.json.groups as unknown[]).length).toBe(2);

    // Quiet hours suppression test
    store.updatePreferences(userId, { quietHoursEnabled: true, quietStartUtc: 0, quietEndUtc: 23 });
    expect(isWithinQuietHours(userId, new Date('2026-12-01T12:00:00.000Z'))).toBe(true);
    await reqJson('/api/intelligence/alerts', {
      method: 'POST',
      token,
      body: { symbol: 'R_100', conditionType: 'PRICE_ABOVE', threshold: 1 },
    });
    const evalRes = await evaluateMarketAlertsForUser(userId);
    expect(evalRes.alerts.length).toBe(1);

    // Signals lifecycle mock using deterministic uptrend candles
    const trendCandles = Array.from({ length: 60 }, (_, i) => ({
      time: 1700000000 + i * 60,
      open: 100 + i * 0.5,
      high: 100.8 + i * 0.5,
      low: 99.6 + i * 0.5,
      close: 100.4 + i * 0.5,
    }));
    vi.spyOn(derivGateway, 'getCandles').mockResolvedValue({ candles: trendCandles, source: 'DERIV_LIVE' });
    vi.spyOn(derivGateway, 'getTick').mockReturnValue({
      symbol: 'R_100',
      quote: 130,
      epoch: Math.floor(Date.now() / 1000),
      changePct: 0.4,
      receivedAt: Date.now(),
    });
    const firstPass = await evaluateSignalsLifecycle(60);
    expect(firstPass.some((s) => s.state === 'DETECTED')).toBe(true);
    const secondPass = await evaluateSignalsLifecycle(60);
    expect(secondPass.some((s) => s.state === 'CONFIRMED')).toBe(true);

    // Admin diagnostics RBAC enforcement
    const nonAdminDiag = await reqJson('/api/admin/diagnostics', { token });
    expect(nonAdminDiag.status).toBe(403);

    const adminReg = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'admin.ops@quantis.test', password: 'Password123', fullName: 'Platform Admin' },
    });
    const adminToken = String(adminReg.json.accessToken);
    const adminDiag = await reqJson('/api/admin/diagnostics', { token: adminToken });
    expect(adminDiag.status).toBe(200);
    expect(adminDiag.json.botHealth).toBeDefined();
  });
});
