import http from 'http';
import crypto from 'crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, runtimeReadiness, validateProductionEnv } from '../server.ts';
import * as persistenceModule from '../src/server/store/persistence.ts';
const { store } = persistenceModule;
import {
  ensureValidDerivAccessToken,
  exchangeDerivAuthorizationCode,
  getSafeDerivConnection,
  hydrateUserFromPrisma,
  initiateDerivOAuth,
  isAllowedRedirectUri,
  renderOAuthPopupHtml,
  switchDerivActiveAccount,
  syncDerivConnectionAccounts,
  syncDerivToPrisma,
} from '../src/server/deriv/oauth.ts';
import { derivGateway } from '../src/server/deriv/gateway.ts';
import { invalidateDerivBalanceCache } from '../src/server/deriv/balanceCache.ts';
import {
  reconcileUncertainTradesOnce,
  resetSettlerTrackingForTests,
  settleOpenTradesOnce,
} from '../src/server/workers/tradeSettler.ts';
import { leaderLock } from '../src/server/services/leaderLock.ts';
import { recordExecutionSocketResult, updateMarketFeedTelemetry } from '../src/server/deriv/statusRegistry.ts';
import { resolveDerivOAuthScopes } from '../src/server/deriv/scopes.ts';
import { generateId, signSessionToken } from '../src/server/services/crypto.ts';
import * as dbClient from '../src/lib/db/client.ts';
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

  it('strictly separates connect vs signup flows, enforces token_endpoint_auth_method=none & PKCE verifier, omits Deriv-App-ID on OAuth Bearer calls, prevents replay, and switches Real/Demo accounts', async () => {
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

    // Connect Existing flow MUST NOT send prompt=registration or affiliate_token, and MUST strip legacy 'read'/'admin'/'payments'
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
    expect(connectUrl.searchParams.get('scope')).toBe('trade');
    expect(connectUrl.searchParams.get('prompt')).toBeNull();
    expect(connectUrl.searchParams.get('affiliate_token')).toBeNull();

    // Signup flow MUST include prompt=registration, identical sanitized scope, & affiliate attribution params
    const signupInit = initiateDerivOAuth({
      origin: 'https://ais-pre-example.run.app',
      userId,
      action: 'signup',
      destination: '/app/partners',
    });
    const signupUrl = new URL(signupInit.authorizationUrl!);
    expect(signupUrl.searchParams.get('scope')).toBe('trade');
    expect(signupUrl.searchParams.get('prompt')).toBe('registration');
    expect(signupUrl.searchParams.get('affiliate_token')).toBe('aff_quantis_test_token');
    expect(signupUrl.searchParams.get('t')).toBe('partner_123');
    expect(signupUrl.searchParams.get('utm_campaign')).toBe('q4_launch');

    // Mock Deriv OAuth token + account discovery endpoints
    let capturedTokenBody = '';
    let capturedTokenHeaders: Record<string, string> = {};
    let capturedAccountsHeaders: Record<string, string> = {};
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headersObj = new Headers(init?.headers || {});
      if (url.includes('/oauth2/token')) {
        capturedTokenBody = String(init?.body || '');
        capturedTokenHeaders = Object.fromEntries(headersObj.entries());
        return new Response(
          JSON.stringify({
            access_token: 'deriv_access_mock_token',
            expires_in: 2592000,
            token_type: 'Bearer',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/accounts')) {
        capturedAccountsHeaders = Object.fromEntries(headersObj.entries());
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
    expect(parsedBody.get('client_secret')).toBeNull();
    expect(capturedTokenHeaders['authorization']).toBeUndefined();
    expect(capturedTokenHeaders['content-type']).toBe('application/x-www-form-urlencoded');
    expect(parsedBody.get('client_id')).toBe('99999');
    expect(parsedBody.get('code')).toBe('auth_code_xyz');
    expect(parsedBody.get('grant_type')).toBe('authorization_code');
    expect(parsedBody.get('redirect_uri')).toBe(signupInit.redirectUri);
    const verifier = parsedBody.get('code_verifier')!;
    const derivedChallenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    expect(derivedChallenge).toBe(signupUrl.searchParams.get('code_challenge'));

    // OAuth Bearer requests must NOT require PAT-only Deriv-App-ID header
    expect(capturedAccountsHeaders['authorization']).toBe('Bearer deriv_access_mock_token');
    expect(capturedAccountsHeaders['deriv-app-id']).toBeUndefined();

    // Stores real expiry from expires_in (2592000s = 30d) without expecting refresh_token
    expect(exchanged.connection.expiresAt).toBeTruthy();
    const expiryMs = new Date(exchanged.connection.expiresAt!).getTime() - Date.now();
    expect(expiryMs).toBeGreaterThan(2500000 * 1000);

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

  it('pauses active bots and marks REQUIRES_REAUTHORIZATION when token expires without logging out QUANTIS user or calling refresh_token', async () => {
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
      scopes: ['trade'],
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

    await expect(syncDerivConnectionAccounts(userId)).rejects.toThrow(/expired/i);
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

  it('validates official Deriv OAuth 2.0 scopes, direct login/signup stateless cookie recovery, and stream handler execution', async () => {
    // Scope sanitization tests
    const legacy = resolveDerivOAuthScopes('read, admin, payments, trade');
    expect(legacy.scopeString).toBe('trade');
    expect(legacy.droppedLegacyScopes).toEqual(['read', 'admin', 'payments']);

    const readOnly = resolveDerivOAuthScopes('read');
    expect(readOnly.scopeString).toBe('trade');
    expect(readOnly.droppedLegacyScopes).toEqual(['read']);

    const fullValid = resolveDerivOAuthScopes('trade account_manage application_read payment');
    expect(fullValid.scopeString).toBe('trade account_manage application_read payment');
    expect(fullValid.droppedLegacyScopes).toEqual([]);

    const plusEncodedLegacy = resolveDerivOAuthScopes('read+trade+payments+admin');
    expect(plusEncodedLegacy.scopeString).toBe('trade');
    expect(plusEncodedLegacy.droppedLegacyScopes).toEqual(['read', 'payments', 'admin']);

    // Direct Signup with Deriv over HTTP (unauthenticated start -> stateless cookie callback -> session creation)
    const startRes = await originalFetch(`${baseUrl}/api/deriv/oauth/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'signup', destination: '/app' }),
    });
    expect(startRes.status).toBe(200);
    const setCookies = startRes.headers.getSetCookie ? startRes.headers.getSetCookie() : [];
    const txCookie = setCookies.find((c) => c.startsWith('quantis_oauth_tx='));
    expect(txCookie).toBeTruthy();
    const startBody = (await startRes.json()) as { authorizationUrl: string; scopes: string };
    expect(startBody.scopes).toBe('trade');
    const authUrlObj = new URL(startBody.authorizationUrl);
    const state = authUrlObj.searchParams.get('state')!;
    expect(authUrlObj.searchParams.get('prompt')).toBe('registration');

    // Simulate cold Vercel serverless lambda: wipe in-memory transaction so only HTTP-only cookie verifies callback!
    store.consumeOAuthTransaction(state);

    let otpHeaders: Record<string, string> = {};
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/oauth2/token')) {
        return new Response(
          JSON.stringify({
            access_token: 'direct_deriv_access',
            expires_in: 2592000,
            token_type: 'Bearer',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/accounts') && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({
            data: [
              { account_id: 'VRTC88101', account_type: 'demo', currency: 'USD', balance: 10000, status: 'ACTIVE' },
              { account_id: 'CR88102', account_type: 'real', currency: 'USD', balance: 500, status: 'ACTIVE' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/otp')) {
        otpHeaders = Object.fromEntries(new Headers(init?.headers || {}).entries());
        return new Response(
          JSON.stringify({ data: { url: 'wss://api.derivws.com/trading/v1/options/ws/authenticated?otp=mock_otp_1' } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    const cookiePair = txCookie!.split(';')[0];
    const cbRes = await originalFetch(`${baseUrl}/api/auth/deriv/callback?code=direct_code_1&state=${encodeURIComponent(state)}`, {
      headers: { Cookie: cookiePair },
    });
    expect(cbRes.status).toBe(200);
    const cbHtml = await cbRes.text();
    expect(cbHtml).toContain('OAUTH_AUTH_SUCCESS');
    const cbCookies = cbRes.headers.getSetCookie ? cbRes.headers.getSetCookie() : [];
    const sessionCookie = cbCookies.find((c) => c.startsWith('quantis_session='));
    expect(sessionCookie).toBeTruthy();
    const clearedTxCookie = cbCookies.find((c) => c.startsWith('quantis_oauth_tx='));
    expect(clearedTxCookie).toContain('Max-Age=0');

    // Session works seamlessly
    const sessionPair = sessionCookie!.split(';')[0];
    const sessionCheck = await originalFetch(`${baseUrl}/api/auth/session`, {
      headers: { Cookie: sessionPair },
    });
    const sessionData = (await sessionCheck.json()) as { authenticated: boolean; user: { id: string }; deriv: { activeLoginId: string } };
    expect(sessionData.authenticated).toBe(true);
    expect(sessionData.deriv.activeLoginId).toBe('CR88102');

    // Repeat Login with Deriv matches existing user without creating a duplicate user
    const userCountBefore = store.listUsers().length;
    const loginStart = await originalFetch(`${baseUrl}/api/deriv/oauth/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'connect', destination: '/app' }),
    });
    const loginBody = (await loginStart.json()) as { authorizationUrl: string };
    const loginState = new URL(loginBody.authorizationUrl).searchParams.get('state')!;
    const loginCb = await originalFetch(`${baseUrl}/api/auth/deriv/callback?code=direct_code_2&state=${encodeURIComponent(loginState)}`);
    expect(await loginCb.text()).toContain('OAUTH_AUTH_SUCCESS');
    expect(store.listUsers().length).toBe(userCountBefore);

    // Mint authenticated OTP WebSocket URL cleanly without Deriv-App-ID header
    const otpUrl = await derivGateway.mintAuthenticatedWsUrl(sessionData.user.id, 'CR88102');
    expect(otpUrl).toContain('otp=mock_otp_1');
    expect(otpHeaders['authorization']).toBe('Bearer direct_deriv_access');
    expect(otpHeaders['deriv-app-id']).toBeUndefined();

    // Public gateway status points to documented options public endpoint
    expect(derivGateway.getStatus().source).toBe('DERIV_PUBLIC_WS_OPTIONS');
  });

  it('deduplicates concurrent upstream symbol subscriptions and sends forget on unsubscribe', async () => {
    const sentPayloads: Record<string, unknown>[] = [];
    const prevWs = (derivGateway as unknown as { ws: unknown }).ws;
    (derivGateway as unknown as { ws: { readyState: number } }).ws = { readyState: 1 };
    const rpcSpy = vi
      .spyOn(derivGateway as unknown as { sendRpc: (p: Record<string, unknown>) => Promise<Record<string, unknown>> }, 'sendRpc')
      .mockImplementation(async (payload) => {
        sentPayloads.push(payload);
        if (payload.ticks) {
          return { subscription: { id: 'sub_r50_1' } };
        }
        return { forget: 1 };
      });

    await Promise.all([
      derivGateway.ensureSymbolSubscribed('R_50'),
      derivGateway.ensureSymbolSubscribed('R_50'),
    ]);
    await derivGateway.ensureSymbolSubscribed('R_50');

    expect(sentPayloads.filter((p) => p.ticks === 'R_50')).toHaveLength(1);

    await derivGateway.unsubscribeSymbol('R_50');
    expect(sentPayloads.some((p) => p.forget === 'sub_r50_1')).toBe(true);

    rpcSpy.mockRestore();
    (derivGateway as unknown as { ws: unknown }).ws = prevWs;
  });

  it('uses Deriv Options WS v1 schemas (underlying_symbol, no product_type=basic), exposes /api/market/config, and strictly bounds serverless SSE streams', async () => {
    const sentPayloads: Record<string, unknown>[] = [];
    const prevWs = (derivGateway as unknown as { ws: unknown }).ws;
    (derivGateway as unknown as { ws: { readyState: number } }).ws = { readyState: 1 };
    const rpcSpy = vi
      .spyOn(derivGateway as unknown as { sendRpc: (p: Record<string, unknown>) => Promise<Record<string, unknown>> }, 'sendRpc')
      .mockImplementation(async (payload) => {
        sentPayloads.push(payload);
        if (payload.active_symbols) {
          return {
            active_symbols: [
              {
                underlying_symbol: 'frxEURUSD',
                underlying_symbol_name: 'EUR/USD',
                market: 'forex',
                submarket: 'major_pairs',
                pip_size: 0.0001,
                exchange_is_open: 1,
              },
              {
                underlying_symbol: 'cryBTCUSD',
                underlying_symbol_name: 'BTC/USD',
                market: 'cryptocurrency',
                submarket: 'non_stable_coin',
                pip_size: 0.01,
                exchange_is_open: 1,
              },
            ],
          };
        }
        if (payload.contracts_for) {
          return { contracts_for: { available: [{ contract_type: 'CALL' }] } };
        }
        if (payload.proposal) {
          return { proposal: { id: 'prop_v1_1', ask_price: 10, payout: 19.5 } };
        }
        return { subscription: { id: 'sub_mock' } };
      });

    await (derivGateway as unknown as { bootstrapFeed: () => Promise<void> }).bootstrapFeed();
    const activeCall = sentPayloads.find((p) => p.active_symbols !== undefined);
    expect(activeCall).toEqual({ active_symbols: 'brief' });
    expect(activeCall?.product_type).toBeUndefined();

    const parsedSymbols = derivGateway.getActiveSymbols();
    expect(parsedSymbols.some((s) => s.symbol === 'frxEURUSD' && s.displayName === 'EUR/USD' && s.pip === 0.0001)).toBe(true);
    expect(parsedSymbols.some((s) => s.symbol === 'cryBTCUSD' && s.marketDisplayName === 'Cryptocurrencies')).toBe(true);

    const contracts = await derivGateway.getContractsFor('R_100', 'USD');
    expect(contracts).toHaveLength(1);
    const cfCall = sentPayloads.find((p) => p.contracts_for !== undefined);
    expect(cfCall).toEqual({ contracts_for: 'R_100' });

    const proposal = await derivGateway.getPriceProposal({
      symbol: 'R_100',
      contractType: 'CALL',
      stake: 10,
      duration: 5,
      durationUnit: 't',
      currency: 'USD',
    });
    expect(proposal.id).toBe('prop_v1_1');
    const propCall = sentPayloads.find((p) => p.proposal === 1);
    expect(propCall?.underlying_symbol).toBe('R_100');
    expect(propCall?.symbol).toBeUndefined();

    rpcSpy.mockRestore();
    (derivGateway as unknown as { ws: unknown }).ws = prevWs;

    // Market config endpoint provides public browser WS URL
    const cfgRes = await reqJson('/api/market/config');
    expect(cfgRes.status).toBe(200);
    expect(cfgRes.json.publicWsUrl).toBe('wss://api.derivws.com/trading/v1/options/ws/public');

    // Unauthenticated /api/deriv/stream relay removed (returns 404)
    const removedStreamRes = await originalFetch(`${baseUrl}/api/deriv/stream?format=sse&symbol=R_100`);
    expect(removedStreamRes.status).toBe(404);

    // /api/market/symbols explicitly marks source ('FALLBACK' | 'DERIV_LIVE') and stale
    const symRes = await reqJson('/api/market/symbols');
    expect(symRes.status).toBe(200);
    expect(Array.isArray(symRes.json.symbols)).toBe(true);
    expect(['FALLBACK', 'DERIV_LIVE']).toContain(symRes.json.source);
    expect(typeof symRes.json.stale).toBe('boolean');
  });

  it('allows public unauthenticated access to intelligence scanner & daily briefing, extracts real Deriv identity without placeholder names, and provides direct Deriv Cashier links', async () => {
    // Public intelligence endpoints succeed with 200 without auth headers/cookies
    const scannerRes = await reqJson('/api/intelligence/scanner?timeframe=60&limit=5');
    expect(scannerRes.status).toBe(200);
    expect(Array.isArray(scannerRes.json.results)).toBe(true);

    const smartScanRes = await reqJson('/api/intelligence/smart-scan', {
      method: 'POST',
      body: { symbols: ['R_100'], granularity: 60 },
    });
    expect(smartScanRes.status).toBe(200);
    expect(Array.isArray(smartScanRes.json.results)).toBe(true);

    const briefingRes = await reqJson('/api/intelligence/briefing');
    expect(briefingRes.status).toBe(200);
    expect(briefingRes.json.briefing).toBeTruthy();

    // Real identity extraction from Deriv JWT / accounts payload (no fabricated "Deriv Trader (CR...)")
    const jwtPayload = Buffer.from(
      JSON.stringify({
        sub: 'deriv_user_99',
        email: 'amara.osei@example.com',
        name: 'Amara Osei',
        country: 'GH',
      })
    ).toString('base64url');
    const mockJwt = `eyJhbGciOiJub25lIn0.${jwtPayload}.sig`;

    const initNamed = initiateDerivOAuth({
      origin: 'https://ais-pre-example.run.app',
      action: 'connect',
      destination: '/app',
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/oauth2/token')) {
        return new Response(
          JSON.stringify({
            access_token: mockJwt,
            expires_in: 3600,
            token_type: 'Bearer',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/accounts')) {
        return new Response(
          JSON.stringify({
            data: [{ account_id: 'CR99881', account_type: 'real', currency: 'USD', balance: 250, status: 'ACTIVE' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return originalFetch(input);
    }) as typeof fetch;

    const namedExchange = await exchangeDerivAuthorizationCode({
      code: 'named_code',
      state: initNamed.state!,
      origin: 'https://ais-pre-example.run.app',
    });
    expect(namedExchange.user.fullName).toBe('Amara Osei');
    expect(namedExchange.user.email).toBe('amara.osei@example.com');
    expect(namedExchange.user.country).toBe('GH');
    expect(namedExchange.user.fullName).not.toContain('Deriv Trader');

    // Without identity claims, fallback stays neutral 'Trader' (never 'Deriv Trader (CR...)')
    const initAnon = initiateDerivOAuth({
      origin: 'https://ais-pre-example.run.app',
      action: 'connect',
      destination: '/app',
    });
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/oauth2/token')) {
        return new Response(
          JSON.stringify({
            access_token: 'opaque_deriv_token_no_claims',
            expires_in: 3600,
            token_type: 'Bearer',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/accounts')) {
        return new Response(
          JSON.stringify({
            data: [{ account_id: 'CR77661', account_type: 'real', currency: 'USD', balance: 100, status: 'ACTIVE' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return originalFetch(input);
    }) as typeof fetch;

    const anonExchange = await exchangeDerivAuthorizationCode({
      code: 'anon_code',
      state: initAnon.state!,
      origin: 'https://ais-pre-example.run.app',
    });
    expect(anonExchange.user.fullName).toBe('CR77661');
    expect(anonExchange.user.email).toBeNull();
    expect(anonExchange.user.fullName).not.toContain('Deriv Trader');

    // Wallet summary returns official direct Deriv Cashier handoff URLs
    const walletSessionToken = signSessionToken({
      sid: generateId('sid'),
      userId: namedExchange.userId,
      email: namedExchange.user.email,
      role: namedExchange.user.role,
      mfaVerified: true,
      csrfToken: generateId('csrf'),
      iat: Date.now(),
      exp: Date.now() + 60_000,
    });
    const walletRes = await reqJson('/api/wallet/summary', { token: walletSessionToken });
    expect(walletRes.status).toBe(200);
    const cashierMap = walletRes.json.cashierUrls as Record<string, { deposit: string; withdrawal: string; transfer: string }>;
    const cashierUrls = cashierMap['CR99881'];
    expect(cashierUrls.deposit).toContain('https://app.deriv.com/cashier/deposit?account=CR99881');
    expect(cashierUrls.withdrawal).toContain('https://app.deriv.com/cashier/withdrawal?account=CR99881');
    expect(cashierUrls.transfer).toContain('https://app.deriv.com/cashier/account-transfer?account=CR99881');
  });

  it('prioritizes REAL account as default upon connection even when DEMO is listed first by API', async () => {
    const reg = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'default.real@quantis.test', password: 'Password123', fullName: 'Real Default' },
    });
    const userId = String((reg.json.user as { id: string }).id);
    const init = initiateDerivOAuth({ origin: 'https://ais-pre-example.run.app', userId, action: 'connect' });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: 'tok_real_default', expires_in: 3600 }), { status: 200 });
      }
      if (url.includes('/accounts')) {
        return new Response(
          JSON.stringify({
            data: [
              { account_id: 'VRTC_DEMO_FIRST', account_type: 'demo', currency: 'USD', balance: 5000, status: 'ACTIVE' },
              { account_id: 'CR_REAL_SECOND', account_type: 'real', currency: 'USD', balance: 1200, status: 'ACTIVE' },
            ],
          }),
          { status: 200 }
        );
      }
      return originalFetch(input);
    }) as typeof fetch;

    const exchanged = await exchangeDerivAuthorizationCode({
      code: 'code_real_default',
      state: init.state!,
      origin: 'https://ais-pre-example.run.app',
    });

    expect(exchanged.connection.activeLoginId).toBe('CR_REAL_SECOND');
    expect(exchanged.connection.accountType).toBe('real');

    // Regression: renderOAuthPopupHtml must never duplicate oauth=success query parameters
    const popupHtml = renderOAuthPopupHtml({
      success: true,
      message: 'Connected',
      destination: '/app/trade?oauth=success',
      activeLoginId: 'CR_REAL_SECOND',
    });
    expect(popupHtml).toContain('"/app/trade?oauth=success"');
    expect(popupHtml).not.toContain('oauth=success&oauth=success');

    // /api/deriv/otp route MUST NOT exist (browser-side auth socket removed)
    const deletedOtpRes = await reqJson('/api/deriv/otp', {
      method: 'POST',
      token: String(reg.json.accessToken),
      body: { loginId: 'CR_REAL_SECOND' },
    });
    expect(deletedOtpRes.status).toBe(404);

    // GET /api/deriv/balance returns active balance and uses 5s server cache
    invalidateDerivBalanceCache(userId);
    let accountFetchCount = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/accounts')) {
        accountFetchCount += 1;
        return new Response(
          JSON.stringify({
            data: [
              { account_id: 'VRTC_DEMO_FIRST', account_type: 'demo', currency: 'USD', balance: 5000, status: 'ACTIVE' },
              { account_id: 'CR_REAL_SECOND', account_type: 'real', currency: 'USD', balance: 1245.5, status: 'ACTIVE' },
            ],
          }),
          { status: 200 }
        );
      }
      return originalFetch(input);
    }) as typeof fetch;

    const firstBalanceRes = await reqJson('/api/deriv/balance', { token: String(reg.json.accessToken) });
    expect(firstBalanceRes.status).toBe(200);
    expect(firstBalanceRes.json.balance).toBe(1245.5);
    expect(firstBalanceRes.json.activeLoginId).toBe('CR_REAL_SECOND');
    expect(firstBalanceRes.json.cached).toBe(false);

    const secondBalanceRes = await reqJson('/api/deriv/balance', { token: String(reg.json.accessToken) });
    expect(secondBalanceRes.status).toBe(200);
    expect(secondBalanceRes.json.cached).toBe(true);
    expect(accountFetchCount).toBe(1);
  });

  it('aborts executeContractOrder when proposal ask_price exceeds stake tolerance, computes real telemetry health, and proactively refreshes expiring OAuth tokens', async () => {
    const reg = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'refresh.slip@quantis.test', password: 'Password123', fullName: 'Slippage Guard' },
    });
    const userId = String((reg.json.user as { id: string }).id);

    // Real telemetry reports DISCONNECTED/DEGRADED/HEALTHY instead of hardcoded HEALTHY
    updateMarketFeedTelemetry({ state: 'DISCONNECTED', lastTickAt: null, lastError: 'Socket closed' });
    store.setDerivConnection({
      userId,
      primaryLoginId: 'CR11223',
      activeLoginId: 'CR11223',
      accessToken: 'initial_access_tok',
      refreshToken: 'valid_refresh_tok_1',
      scopes: ['trade'],
      status: 'CONNECTED',
      expiresAt: new Date(Date.now() + 60_000).toISOString(), // within 5-minute refresh window
      lastSyncedAt: new Date().toISOString(),
      accounts: [
        {
          loginId: 'CR11223',
          accountType: 'real',
          currency: 'USD',
          balance: 300,
          landingCompany: 'svg',
          status: 'ACTIVE',
          isActive: true,
          lastSyncedAt: new Date().toISOString(),
        },
      ],
    });

    const disconnectedConn = getSafeDerivConnection(userId);
    expect(disconnectedConn.subsystems?.marketFeed).toBe('DISCONNECTED');

    updateMarketFeedTelemetry({ state: 'CONNECTED', lastTickAt: Date.now(), lastError: null });
    recordExecutionSocketResult(true);
    const healthyConn = getSafeDerivConnection(userId);
    expect(healthyConn.subsystems?.marketFeed).toBe('HEALTHY');
    expect(healthyConn.subsystems?.executionSocket).toBe('HEALTHY');

    // Proactive refresh_token renewal when token is within 5 minutes of expiry
    let refreshCalled = false;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/oauth2/token')) {
        const bodyParams = new URLSearchParams(String(init?.body || ''));
        if (bodyParams.get('grant_type') === 'refresh_token') {
          refreshCalled = true;
          expect(bodyParams.get('refresh_token')).toBe('valid_refresh_tok_1');
          return new Response(
            JSON.stringify({
              access_token: 'refreshed_access_tok_2',
              refresh_token: 'rotated_refresh_tok_2',
              expires_in: 7200,
            }),
            { status: 200 }
          );
        }
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    const refreshedAccess = await ensureValidDerivAccessToken(userId);
    expect(refreshCalled).toBe(true);
    expect(refreshedAccess).toBe('refreshed_access_tok_2');
    const updatedConn = store.getDerivConnection(userId)!;
    expect(updatedConn.accessToken).toBe('refreshed_access_tok_2');
    expect(updatedConn.refreshToken).toBe('rotated_refresh_tok_2');

    // Slippage check: abort over WebSocket and never transmit `buy` when proposal.ask_price > stake * 1.01
    const { WebSocketServer } = await import('ws');
    const mockWss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => mockWss.once('listening', () => resolve()));
    const receivedFrames: Array<Record<string, unknown>> = [];
    mockWss.on('connection', (ws) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as Record<string, unknown>;
        receivedFrames.push(msg);
        if (msg.proposal === 1) {
          ws.send(JSON.stringify({ proposal: { id: 'prop_slip_1', ask_price: 12.5, payout: 19.5 } }));
        }
      });
    });
    const wssAddr = mockWss.address() as { port: number };
    const mintSpy = vi
      .spyOn(derivGateway, 'mintAuthenticatedWsUrl')
      .mockResolvedValue(`ws://127.0.0.1:${wssAddr.port}`);

    try {
      await expect(
        derivGateway.executeContractOrder({
          userId,
          accountLoginId: 'CR11223',
          symbol: 'R_100',
          contractType: 'CALL',
          stake: 10,
          duration: 5,
          durationUnit: 't',
          currency: 'USD',
        })
      ).rejects.toThrow(/exceeds permitted stake limit/i);

      expect(receivedFrames.some((f) => f.proposal === 1)).toBe(true);
      expect(receivedFrames.some((f) => f.buy !== undefined)).toBe(false);
    } finally {
      mintSpy.mockRestore();
      await new Promise<void>((resolve) => mockWss.close(() => resolve()));
    }
  });

  it('settles OPEN manual trades via server-only proposal_open_contract OTP socket', async () => {
    const reg = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'settler@quantis.test', password: 'Password123', fullName: 'Trade Settler' },
    });
    const userId = String((reg.json.user as { id: string }).id);
    store.setDerivConnection({
      userId,
      primaryLoginId: 'CR_SETTLE_1',
      activeLoginId: 'CR_SETTLE_1',
      accessToken: 'tok_settle',
      scopes: ['trade'],
      status: 'CONNECTED',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      lastSyncedAt: new Date().toISOString(),
      accounts: [
        {
          loginId: 'CR_SETTLE_1',
          accountType: 'real',
          currency: 'USD',
          balance: 500,
          landingCompany: 'svg',
          status: 'ACTIVE',
          isActive: true,
          lastSyncedAt: new Date().toISOString(),
        },
      ],
    });

    const openTrade = store.saveTrade({
      id: generateId('trd'),
      userId,
      accountLoginId: 'CR_SETTLE_1',
      accountMode: 'real',
      symbol: 'R_100',
      contractType: 'CALL',
      contractId: '9001001',
      transactionRef: 'txn_9001',
      stake: 10,
      payout: 19.5,
      profit: 0,
      status: 'OPEN',
      executionSource: 'MANUAL',
      openedAt: new Date().toISOString(),
    });

    const { WebSocketServer } = await import('ws');
    const mockWss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => mockWss.once('listening', () => resolve()));
    mockWss.on('connection', (ws) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as { req_id?: number; proposal_open_contract?: number; contract_id?: number };
        if (msg.proposal_open_contract === 1) {
          ws.send(
            JSON.stringify({
              req_id: msg.req_id,
              proposal_open_contract: {
                contract_id: 9001001,
                is_sold: 1,
                status: 'won',
                sell_price: 19.5,
                payout: 19.5,
                profit: 9.5,
                exit_tick: 1045.25,
              },
            })
          );
        }
      });
    });

    const wssAddr = mockWss.address() as { port: number };
    const mintSpy = vi
      .spyOn(derivGateway, 'mintAuthenticatedWsUrl')
      .mockResolvedValue(`ws://127.0.0.1:${wssAddr.port}`);

    try {
      const settled = await settleOpenTradesOnce();
      expect(settled).toBe(1);
      const updated = store.listTrades(userId).find((t) => t.id === openTrade.id)!;
      expect(updated.status).toBe('WON');
      expect(updated.profit).toBe(9.5);
      expect(updated.payout).toBe(19.5);
      expect(updated.exitSpot).toBe(1045.25);
      expect(updated.settledAt).toBeTruthy();
      expect(store.listNotifications(userId).some((n) => n.category === 'TRADE_SETTLEMENT')).toBe(true);
    } finally {
      mintSpy.mockRestore();
      await new Promise<void>((resolve) => mockWss.close(() => resolve()));
    }
  });

  it('cleans up stale Deriv connections/accounts inside Prisma $transaction and hydrates newest connection when primaryLoginId changes', async () => {
    const reg = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'prisma.sync@quantis.test', password: 'Password123', fullName: 'Prisma Sync' },
    });
    const userId = String((reg.json.user as { id: string }).id);
    const user = store.findUserById(userId)!;

    // Seed updated connection with NEW primaryLoginId CR_NEW_REAL and single NEW account list
    const now = new Date().toISOString();
    store.setDerivConnection({
      userId,
      primaryLoginId: 'CR_NEW_REAL',
      activeLoginId: 'CR_NEW_REAL',
      accessToken: 'tok_new_primary',
      scopes: ['trade'],
      status: 'CONNECTED',
      lastSyncedAt: now,
      accounts: [
        {
          loginId: 'CR_NEW_REAL',
          accountType: 'real',
          currency: 'USD',
          balance: 777,
          landingCompany: 'svg',
          status: 'ACTIVE',
          isActive: true,
          lastSyncedAt: now,
        },
      ],
    });

    const savedEncryptedToken = store.getDerivConnection(userId)!.encryptedAccessToken;
    const deletedConnections: Array<Record<string, unknown>> = [];
    const deletedAccounts: Array<Record<string, unknown>> = [];
    const upsertedConnections: Array<Record<string, unknown>> = [];
    const upsertedAccounts: Array<Record<string, unknown>> = [];
    let findUniqueInclude: Record<string, unknown> | undefined;

    const fakePrisma = {
      profile: {
        upsert: vi.fn(async () => ({})),
        findUnique: vi.fn(async (args: { include?: Record<string, unknown> }) => {
          findUniqueInclude = args.include;
          return {
            id: user.id,
            email: user.email,
            fullName: user.fullName,
            role: user.role,
            status: user.status,
            emailVerified: user.emailVerified,
            mfaEnabled: user.mfaEnabled,
            mfaSecretEncrypted: null,
            emailVerificationTokenHash: null,
            country: user.country,
            passwordHash: user.passwordHash,
            createdAt: new Date(user.createdAt),
            updatedAt: new Date(user.updatedAt),
            lastLoginAt: null,
            preferences: null,
            subscriptions: [],
            riskLimit: null,
            strategies: [],
            bots: [],
            notifications: [],
            supportTickets: [],
            // Simulate Prisma returning newest connection per orderBy: { lastSyncedAt: 'desc' }, take: 1
            derivConnections: [
              {
                userId: user.id,
                primaryLoginId: 'CR_NEW_REAL',
                activeLoginId: 'CR_NEW_REAL',
                encryptedToken: savedEncryptedToken,
                encryptedRefresh: null,
                scopes: ['trade'],
                status: 'CONNECTED',
                expiresAt: null,
                lastSyncedAt: new Date(now),
                lastError: null,
                lastCorrelationId: null,
                redirectUri: null,
              },
            ],
            derivAccounts: [
              {
                userId: user.id,
                loginId: 'CR_NEW_REAL',
                accountType: 'real',
                currency: 'USD',
                balance: 777,
                isActive: true,
                status: 'ACTIVE',
                landingCompany: 'svg',
                lastSyncedAt: new Date(now),
              },
            ],
          };
        }),
      },
      derivConnection: {
        upsert: vi.fn(async (args: Record<string, unknown>) => {
          upsertedConnections.push(args);
          return {};
        }),
        deleteMany: vi.fn(async (args: Record<string, unknown>) => {
          deletedConnections.push(args);
          return { count: 1 };
        }),
      },
      derivAccount: {
        upsert: vi.fn(async (args: Record<string, unknown>) => {
          upsertedAccounts.push(args);
          return {};
        }),
        deleteMany: vi.fn(async (args: Record<string, unknown>) => {
          deletedAccounts.push(args);
          return { count: 1 };
        }),
      },
      trade: { findMany: vi.fn(async () => []) },
      financialTransaction: { findMany: vi.fn(async () => []) },
      journalEntry: { findMany: vi.fn(async () => []) },
      riskEvent: { findMany: vi.fn(async () => []) },
      marketAlertRule: { findMany: vi.fn(async () => []) },
      watchlist: { findUnique: vi.fn(async () => null) },
      userAttribution: { findUnique: vi.fn(async () => null), upsert: vi.fn(async () => ({})) },
      $transaction: vi.fn(async (cb: (trx: unknown) => Promise<unknown>) => cb(fakePrisma)),
    };

    const prismaSpy = vi.spyOn(dbClient, 'getPrismaClient').mockReturnValue(fakePrisma as never);
    try {
      await syncDerivToPrisma(userId);
      expect(fakePrisma.$transaction).toHaveBeenCalledTimes(1);
      expect(upsertedConnections).toHaveLength(1);
      expect(deletedConnections[0]).toEqual({
        where: { userId, primaryLoginId: { not: 'CR_NEW_REAL' } },
      });
      expect(deletedAccounts[0]).toEqual({
        where: { userId, loginId: { notIn: ['CR_NEW_REAL'] } },
      });
      expect(upsertedAccounts).toHaveLength(1);

      // Wipe in-memory store and re-hydrate from Prisma; assert ordering & clean new primaryLoginId/accounts
      store.resetForTests();
      const ok = await hydrateUserFromPrisma(userId);
      expect(ok).toBe(true);
      expect(findUniqueInclude?.derivConnections).toEqual({
        orderBy: { lastSyncedAt: 'desc' },
        take: 1,
      });
      const hydratedConn = getSafeDerivConnection(userId);
      expect(hydratedConn.primaryLoginId).toBe('CR_NEW_REAL');
      expect(hydratedConn.activeLoginId).toBe('CR_NEW_REAL');
      expect(hydratedConn.accounts.map((a) => a.loginId)).toEqual(['CR_NEW_REAL']);
    } finally {
      prismaSpy.mockRestore();
    }
  });

  it('validates production env fail-fast rules, readiness probe (/api/ready), and health hydration metrics', async () => {
    const invalidProd = validateProductionEnv({
      NODE_ENV: 'production',
      SESSION_SECRET: 'too_short',
      DATABASE_URL: 'mysql://invalid',
      DIRECT_URL: '',
      DERIV_CLIENT_ID: '',
      DERIV_REDIRECT_URI: 'http://example.com/wrong',
      APP_URL: 'http://insecure.example.com',
      TRUST_PROXY_HOPS: '-1',
      VITEST: 'true',
      ENABLE_RATE_LIMIT_TEST: 'true',
    });
    expect(invalidProd.ok).toBe(false);
    expect(invalidProd.invalidVars).toEqual(
      expect.arrayContaining([
        'SESSION_SECRET',
        'DATABASE_URL',
        'DIRECT_URL',
        'DERIV_CLIENT_ID',
        'DERIV_REDIRECT_URI',
        'APP_URL',
        'TRUST_PROXY_HOPS',
        'VITEST',
        'ENABLE_RATE_LIMIT_TEST',
      ])
    );

    const validProd = validateProductionEnv({
      NODE_ENV: 'production',
      SESSION_SECRET: 'a'.repeat(32),
      DATABASE_URL: 'postgresql://user:pass@host:6543/postgres',
      DIRECT_URL: 'postgresql://user:pass@host:5432/postgres',
      DERIV_CLIENT_ID: '12345',
      DERIV_REDIRECT_URI: 'https://quantis.example.com/api/auth/deriv/callback',
      APP_URL: 'https://quantis.example.com',
      TRUST_PROXY_HOPS: '2',
    });
    expect(validProd.ok).toBe(true);
    expect(validProd.invalidVars).toEqual([]);

    // /api/health reports live counts & hydration status; /api/ready returns 503 when DB is unavailable
    const healthRes = await reqJson('/api/health');
    expect(healthRes.status).toBe(200);
    expect(typeof healthRes.json.hydratedUsers).toBe('number');
    expect(typeof healthRes.json.openTrades).toBe('number');
    expect(typeof healthRes.json.runningBots).toBe('number');

    const readyFail = await reqJson('/api/ready');
    expect(readyFail.status).toBe(503);
    expect(readyFail.json.ready).toBe(false);

    // Simulate connected DB + hydrated + leader
    const dbReadySpy = vi.spyOn(persistenceModule, 'checkDatabaseReadiness').mockResolvedValue({
      mode: 'POSTGRES',
      connected: true,
      supabaseConfigured: false,
      detail: 'Connected to PostgreSQL.',
    });
    const leaderSpy = vi.spyOn(leaderLock, 'hasConnectionUrl').mockReturnValue(true);
    const isLeaderSpy = vi.spyOn(leaderLock, 'isLeader').mockReturnValue(true);
    const prevHydrated = runtimeReadiness.hydrationComplete;
    runtimeReadiness.hydrationComplete = true;

    try {
      const readyOk = await reqJson('/api/ready');
      expect(readyOk.status).toBe(200);
      expect(readyOk.json.ready).toBe(true);

      isLeaderSpy.mockReturnValue(false);
      const readyStandby = await reqJson('/api/ready');
      expect(readyStandby.status).toBe(503);
      expect(readyStandby.json.leader).toBe(false);
    } finally {
      runtimeReadiness.hydrationComplete = prevHydrated;
      dbReadySpy.mockRestore();
      leaderSpy.mockRestore();
      isLeaderSpy.mockRestore();
    }
  });

  it('skips polling trades before expiresAt, marks stuck trades UNCERTAIN (>5m past expiresAt), reconciles via profit_table, and avoids double-counting bot stats', async () => {
    resetSettlerTrackingForTests();
    const reg = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'settler.cas@quantis.test', password: 'Password123', fullName: 'Settler CAS' },
    });
    const token = String(reg.json.accessToken);
    const userId = String((reg.json.user as { id: string }).id);

    store.setDerivConnection({
      userId,
      primaryLoginId: 'CR_CAS_1',
      activeLoginId: 'CR_CAS_1',
      accessToken: 'tok_cas_1',
      scopes: ['trade'],
      status: 'CONNECTED',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      lastSyncedAt: new Date().toISOString(),
      accounts: [
        {
          loginId: 'CR_CAS_1',
          accountType: 'real',
          currency: 'USD',
          balance: 1000,
          landingCompany: 'svg',
          status: 'ACTIVE',
          isActive: true,
          lastSyncedAt: new Date().toISOString(),
        },
      ],
    });

    const bot = store.saveBot({
      id: generateId('bot'),
      userId,
      state: 'RUNNING',
      config: {
        name: 'CAS Test Bot',
        description: 'Test bot stats atomicity',
        symbol: 'R_100',
        accountLoginId: 'CR_CAS_1',
        accountMode: 'real',
        contractType: 'CALL',
        templateKey: 'MA_CROSSOVER',
        dsl: {
          combinator: 'AND',
          timeframe: '60',
          entryConditions: [],
          exitConditions: [],
          contractDirection: 'CALL',
          duration: 5,
          durationUnit: 't',
        },
        stake: 10,
        maxTradesPerSession: 10,
        maxDailyLoss: 100,
        maxDrawdownPct: 10,
        maxConsecutiveLosses: 3,
        cooldownSeconds: 10,
        scheduleStartUtc: 0,
        scheduleEndUtc: 23,
        notifyOnTrade: false,
        paperMode: false,
      },
      tradesCount: 2,
      winsCount: 0,
      lossesCount: 0,
      consecutiveLosses: 0,
      realizedPnl: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    // 1. Pre-expiry trade (expires 30s in future): settler must NOT open OTP WS yet
    const futureTrade = store.saveTrade({
      id: generateId('trd'),
      userId,
      botId: bot.id,
      accountLoginId: 'CR_CAS_1',
      accountMode: 'real',
      symbol: 'R_100',
      contractType: 'CALL',
      contractId: '88001',
      transactionRef: 'txn_88001',
      stake: 10,
      payout: 19.5,
      profit: 0,
      status: 'OPEN',
      executionSource: 'AUTOMATED',
      openedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 30_000).toISOString(),
    });

    const mintSpy = vi.spyOn(derivGateway, 'mintAuthenticatedWsUrl');
    const preExpiryCount = await settleOpenTradesOnce();
    expect(preExpiryCount).toBe(0);
    expect(mintSpy).not.toHaveBeenCalled();

    // Remove future trade from OPEN so it doesn't interfere with remaining checks
    store.transitionTradeStatusAtomic(futureTrade.id, ['OPEN'], (c) => ({ ...c, status: 'SOLD' }));

    // 2. Stuck trade (>5m past expiresAt): marked UNCERTAIN and reconciled via profit_table
    const stuckTrade = store.saveTrade({
      id: generateId('trd'),
      userId,
      botId: bot.id,
      accountLoginId: 'CR_CAS_1',
      accountMode: 'real',
      symbol: 'R_100',
      contractType: 'CALL',
      contractId: '88002',
      transactionRef: 'txn_88002',
      stake: 10,
      payout: 19.5,
      profit: 0,
      status: 'OPEN',
      executionSource: 'AUTOMATED',
      openedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
      expiresAt: new Date(Date.now() - 6 * 60_000).toISOString(),
    });

    const uncertainCount = await settleOpenTradesOnce();
    expect(uncertainCount).toBe(0);
    expect(mintSpy).not.toHaveBeenCalled();
    expect(store.listTrades(userId).find((t) => t.id === stuckTrade.id)?.status).toBe('UNCERTAIN');

    const { WebSocketServer } = await import('ws');
    const mockWss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => mockWss.once('listening', () => resolve()));
    mockWss.on('connection', (ws) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as { req_id?: number; profit_table?: number };
        if (msg.profit_table === 1) {
          ws.send(
            JSON.stringify({
              req_id: msg.req_id,
              profit_table: {
                transactions: [{ contract_id: 88002, buy_price: 10, sell_price: 19.5, payout: 19.5 }],
              },
            })
          );
        }
      });
    });

    const addr = mockWss.address() as { port: number };
    mintSpy.mockResolvedValue(`ws://127.0.0.1:${addr.port}`);
    try {
      const reconciled = await reconcileUncertainTradesOnce({ force: true });
      expect(reconciled).toBe(1);
      const finalStuck = store.listTrades(userId).find((t) => t.id === stuckTrade.id)!;
      expect(finalStuck.status).toBe('WON');
      expect(finalStuck.profit).toBe(9.5);

      const updatedBot = store.getBot(userId, bot.id)!;
      expect(updatedBot.winsCount).toBe(1);
      expect(updatedBot.realizedPnl).toBe(9.5);

      // Subsequent /api/trade/sell on already settled trade returns 409 and does NOT double-count bot stats
      const sellSpy = vi.spyOn(derivGateway, 'sellOpenContract');
      const dupSellRes = await reqJson('/api/trade/sell', {
        method: 'POST',
        token,
        body: { tradeId: stuckTrade.id },
      });
      expect(dupSellRes.status).toBe(409);
      expect(sellSpy).not.toHaveBeenCalled();
      expect(store.getBot(userId, bot.id)!.winsCount).toBe(1);
      expect(store.getBot(userId, bot.id)!.realizedPnl).toBe(9.5);
      sellSpy.mockRestore();
    } finally {
      mintSpy.mockRestore();
      await new Promise<void>((resolve) => mockWss.close(() => resolve()));
    }
  });

  it('deduplicates concurrent syncDerivConnectionAccounts calls and throttles unchanged Prisma syncs', async () => {
    const reg = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'sync.dedupe@quantis.test', password: 'Password123', fullName: 'Sync Dedupe' },
    });
    const userId = String((reg.json.user as { id: string }).id);

    store.setDerivConnection({
      userId,
      primaryLoginId: 'CR_DEDUPE_1',
      activeLoginId: 'CR_DEDUPE_1',
      accessToken: 'tok_dedupe_1',
      scopes: ['trade'],
      status: 'CONNECTED',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      lastSyncedAt: new Date().toISOString(),
      accounts: [
        {
          loginId: 'CR_DEDUPE_1',
          accountType: 'real',
          currency: 'USD',
          balance: 400,
          landingCompany: 'svg',
          status: 'ACTIVE',
          isActive: true,
          lastSyncedAt: new Date().toISOString(),
        },
      ],
    });

    let accountsCalls = 0;
    let txCalls = 0;
    const fakePrisma = {
      profile: { upsert: vi.fn(async () => ({})) },
      derivConnection: { upsert: vi.fn(async () => ({})), deleteMany: vi.fn(async () => ({ count: 0 })) },
      derivAccount: { upsert: vi.fn(async () => ({})), deleteMany: vi.fn(async () => ({ count: 0 })) },
      $transaction: vi.fn(async (cb: (trx: unknown) => Promise<unknown>) => {
        txCalls += 1;
        return cb(fakePrisma);
      }),
    };

    const prismaSpy = vi.spyOn(dbClient, 'getPrismaClient').mockReturnValue(fakePrisma as never);
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/accounts')) {
        accountsCalls += 1;
        await new Promise((r) => setTimeout(r, 30));
        return new Response(
          JSON.stringify({
            data: [{ account_id: 'CR_DEDUPE_1', account_type: 'real', currency: 'USD', balance: 400, status: 'ACTIVE' }],
          }),
          { status: 200 }
        );
      }
      return originalFetch(input);
    }) as typeof fetch;

    try {
      // Concurrent calls deduplicate into 1 /accounts HTTP fetch and run initial Prisma sync once
      await Promise.all([syncDerivConnectionAccounts(userId), syncDerivConnectionAccounts(userId)]);
      expect(accountsCalls).toBe(1);
      expect(txCalls).toBe(1);

      // Second sequential call within 60s with identical snapshot skips Prisma write
      await syncDerivConnectionAccounts(userId);
      expect(accountsCalls).toBe(2);
      expect(txCalls).toBe(1);
    } finally {
      prismaSpy.mockRestore();
    }
  });
});





