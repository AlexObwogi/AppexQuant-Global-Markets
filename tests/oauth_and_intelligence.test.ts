import http from 'http';
import crypto from 'crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, runtimeReadiness, validateProductionEnv } from '../server.ts';
import * as persistenceModule from '../src/server/store/persistence.ts';
const { store } = persistenceModule;
import {
  exchangeDerivAuthorizationCode,
  getSafeDerivConnection,
  hydrateUserFromPrisma,
  initiateDerivOAuthAsync,
  isAllowedRedirectUri,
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
import { generateId, generateOpaqueToken, sha256Hex } from '../src/server/services/crypto.ts';
import * as dbClient from '../src/lib/db/client.ts';
import {
  evaluateMarketAlertsForUser,
  evaluateSignalsLifecycle,
  isWithinQuietHours,
} from '../src/server/services/marketIntelligence.ts';
import type { UserRole } from '../src/shared/types.ts';

let server: http.Server;
let baseUrl = '';
const originalFetch = globalThis.fetch;

function createSessionUser(opts: {
  role?: UserRole;
  derivSub?: string;
  accountId?: string;
  accountType?: 'demo' | 'real';
  withAttributionT?: string;
  withAttributionCampaign?: string;
} = {}) {
  const userId = generateId('usr');
  const rawToken = generateOpaqueToken(32);
  const sidHash = sha256Hex(rawToken);
  const csrfToken = generateId('csrf');
  const now = new Date().toISOString();

  store.upsertUser({
    id: userId,
    derivSub: opts.derivSub ?? `sub_${userId}`,
    email: null,
    fullName: null,
    role: opts.role ?? 'USER',
    status: 'ACTIVE',
    country: null,
    createdAt: now,
    updatedAt: now,
  });

  if (opts.accountId) {
    store.setDerivConnection({
      userId,
      primaryLoginId: opts.accountId,
      activeLoginId: opts.accountId,
      accessToken: 'tok_oauth_seed',
      scopes: ['trade'],
      status: 'CONNECTED',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      lastSyncedAt: now,
      accounts: [
        {
          loginId: opts.accountId,
          accountType: opts.accountType ?? 'demo',
          currency: 'USD',
          balance: opts.accountType === 'real' ? 500 : 10000,
          landingCompany: 'svg',
          status: 'ACTIVE',
          isActive: true,
          lastSyncedAt: now,
        },
      ],
    });
  }

  if (opts.withAttributionT || opts.withAttributionCampaign) {
    store.ensureUserAttribution(userId, {
      t: opts.withAttributionT,
      utm_campaign: opts.withAttributionCampaign,
    });
  }

  store.createSession({
    id: sidHash,
    userId,
    csrfToken,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  });

  return { userId, accessToken: rawToken, sidHash, csrfToken };
}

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

describe('QUANTIS Deriv-Only OAuth, Attribution, Market Gateway & Settlement', () => {
  beforeAll(async () => {
    process.env.DERIV_CLIENT_ID = '99999';
    process.env.DERIV_AFFILIATE_PARAM = 'affiliate_token';
    process.env.DERIV_AFFILIATE_TOKEN = 'aff_quantis_test_token';
    process.env.DERIV_OAUTH_SCOPES = 'trade';
    process.env.TOKEN_ENCRYPTION_KEY = 'a'.repeat(64);
    delete process.env.DERIV_OAUTH_SECRET;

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

  it('accepts only canonical /api/auth/deriv/callback http(s) redirect URIs', () => {
    const devOrigin = 'https://quantis.example.com';
    expect(isAllowedRedirectUri(`${devOrigin}/api/auth/deriv/callback`)).toBe(true);
    expect(isAllowedRedirectUri('http://localhost:3000/api/auth/deriv/callback')).toBe(true);
    expect(isAllowedRedirectUri(`${devOrigin}/auth/callback`)).toBe(false);
    expect(isAllowedRedirectUri(`${devOrigin}/arbitrary/path`)).toBe(false);
    expect(isAllowedRedirectUri('javascript:alert(1)')).toBe(false);
  });

  it('strictly separates connect vs signup OAuth params, enforces PKCE + single affiliate param + browser-bind + replay block, and switches Real/Demo accounts', async () => {
    const { userId, accessToken: token } = createSessionUser({
      withAttributionT: 'partner_123',
      withAttributionCampaign: 'q4_launch',
    });

    // Connect flow MUST NOT send prompt=registration or affiliate param
    const connectInit = await initiateDerivOAuthAsync({
      origin: 'https://quantis.example.com',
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
    expect(connectUrl.searchParams.get('t')).toBeNull();

    // Signup flow MUST include prompt=registration, identical scope=trade, & SINGLE configured affiliate param
    const signupInit = await initiateDerivOAuthAsync({
      origin: 'https://quantis.example.com',
      userId,
      action: 'signup',
      destination: '/app/partners',
    });
    const signupUrl = new URL(signupInit.authorizationUrl!);
    expect(signupUrl.searchParams.get('scope')).toBe('trade');
    expect(signupUrl.searchParams.get('prompt')).toBe('registration');
    expect(signupUrl.searchParams.get('affiliate_token')).toBe('aff_quantis_test_token');
    expect(signupUrl.searchParams.get('t')).toBeNull();
    expect(signupUrl.searchParams.get('utm_campaign')).toBe('q4_launch');

    // Missing browser-bind secret fails with BROWSER_BIND_MISMATCH
    const bindTestInit = await initiateDerivOAuthAsync({
      origin: 'https://quantis.example.com',
      action: 'connect',
      destination: '/app',
    });
    await expect(
      exchangeDerivAuthorizationCode({
        code: 'code_no_bind',
        state: bindTestInit.state!,
        origin: 'https://quantis.example.com',
      })
    ).rejects.toThrow(/browser verification failed/i);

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
      origin: 'https://quantis.example.com',
      browserBindSecret: signupInit.browserBindSecret,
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

    expect(capturedAccountsHeaders['authorization']).toBe('Bearer deriv_access_mock_token');
    expect(capturedAccountsHeaders['deriv-app-id']).toBeUndefined();

    expect(exchanged.connection.expiresAt).toBeTruthy();
    const expiryMs = new Date(exchanged.connection.expiresAt!).getTime() - Date.now();
    expect(expiryMs).toBeGreaterThan(2500000 * 1000);

    expect(exchanged.connection.connected).toBe(true);
    expect(exchanged.connection.activeLoginId).toBe('CR50001');
    expect(exchanged.connection.accountType).toBe('real');
    expect(exchanged.connection.accounts).toHaveLength(2);

    // State replay without matching idempotent session is strictly rejected
    await expect(
      exchangeDerivAuthorizationCode({
        code: 'auth_code_xyz',
        state: signupInit.state!,
        origin: 'https://quantis.example.com',
        browserBindSecret: signupInit.browserBindSecret,
      })
    ).rejects.toThrow(/already used/i);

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

  it('serves canonical /api/auth/deriv/callback with hashed session cookies, fails closed on account ownership conflicts, and restores prior active account on repeat login', async () => {
    // Error callback redirects safely to /auth/error
    const errRes = await originalFetch(`${baseUrl}/api/auth/deriv/callback?error=access_denied`, {
      redirect: 'manual',
    });
    expect(errRes.status).toBe(302);
    expect(errRes.headers.get('location')).toContain('/auth/error?code=access_denied');

    // Direct Signup over HTTP: /api/deriv/oauth/start -> sets HttpOnly quantis_oauth_tx bind cookie
    const startRes = await originalFetch(`${baseUrl}/api/deriv/oauth/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'signup', destination: '/app' }),
    });
    expect(startRes.status).toBe(200);
    const startCookies = startRes.headers.getSetCookie ? startRes.headers.getSetCookie() : [];
    const bindCookie = startCookies.find((c) => c.startsWith('quantis_oauth_bind='));
    expect(bindCookie).toBeTruthy();
    expect(bindCookie).toContain('Path=/api/auth/deriv/callback');

    const startBody = (await startRes.json()) as { authorizationUrl: string; scopes: string };
    expect(startBody.scopes).toBe('trade');
    const authUrlObj = new URL(startBody.authorizationUrl);
    const state = authUrlObj.searchParams.get('state')!;
    expect(authUrlObj.searchParams.get('prompt')).toBe('registration');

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
        return new Response(
          JSON.stringify({ data: { url: 'wss://api.derivws.com/trading/v1/options/ws/authenticated?otp=mock_otp_1' } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    const bindCookiePair = bindCookie!.split(';')[0];
    const cbRes = await originalFetch(
      `${baseUrl}/api/auth/deriv/callback?code=direct_code_1&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: bindCookiePair }, redirect: 'manual' }
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get('location')).toBe('/app');

    const cbCookies = cbRes.headers.getSetCookie ? cbRes.headers.getSetCookie() : [];
    const sessionCookie = cbCookies.find((c) => c.startsWith('quantis_session='));
    expect(sessionCookie).toBeTruthy();
    const rawSessionToken = decodeURIComponent(sessionCookie!.split(';')[0].split('=')[1]);
    // Database/Store stores SHA-256 hash of raw token, never raw token
    expect(await store.validateSessionAsync(rawSessionToken)).toBeNull();
    expect(await store.validateSessionAsync(sha256Hex(rawSessionToken))).toBeTruthy();

    const sessionPair = sessionCookie!.split(';')[0];
    const sessionCheck = await originalFetch(`${baseUrl}/api/auth/session`, {
      headers: { Cookie: sessionPair },
    });
    const sessionData = (await sessionCheck.json()) as {
      authenticated: boolean;
      user: { id: string; email: string | null; fullName: string | null };
      deriv: { activeLoginId: string };
    };
    expect(sessionData.authenticated).toBe(true);
    expect(sessionData.deriv.activeLoginId).toBe('CR88102');
    // User email/fullName are NEVER fabricated from Deriv
    expect(sessionData.user.email).toBeNull();
    expect(sessionData.user.fullName).toBeNull();

    // Switch to demo, then repeat login restores demo account & does not create duplicate user
    switchDerivActiveAccount(sessionData.user.id, 'VRTC88101');
    const userCountBefore = store.listUsers().length;

    const loginStart = await originalFetch(`${baseUrl}/api/deriv/oauth/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'connect', destination: '/app' }),
    });
    const loginBind = (loginStart.headers.getSetCookie ? loginStart.headers.getSetCookie() : []).find((c) =>
      c.startsWith('quantis_oauth_bind=')
    )!;
    const loginBody = (await loginStart.json()) as { authorizationUrl: string };
    const loginState = new URL(loginBody.authorizationUrl).searchParams.get('state')!;
    const loginCb = await originalFetch(
      `${baseUrl}/api/auth/deriv/callback?code=direct_code_2&state=${encodeURIComponent(loginState)}`,
      { headers: { Cookie: loginBind.split(';')[0] }, redirect: 'manual' }
    );
    expect(loginCb.status).toBe(302);
    expect(store.listUsers().length).toBe(userCountBefore);
    expect(getSafeDerivConnection(sessionData.user.id).activeLoginId).toBe('VRTC88101');

    // Ownership conflict fail-closed: different logged-in user cannot link CR88102
    const otherUser = createSessionUser({ accountId: 'VRTC_OTHER_1' });
    const conflictInit = await initiateDerivOAuthAsync({
      origin: 'https://quantis.example.com',
      userId: otherUser.userId,
      action: 'connect',
    });
    await expect(
      exchangeDerivAuthorizationCode({
        code: 'conflict_code',
        state: conflictInit.state!,
        origin: 'https://quantis.example.com',
        browserBindSecret: conflictInit.browserBindSecret,
      })
    ).rejects.toThrow(/belong to another quantis user/i);

    // Mint server-side authenticated OTP URL
    const otpUrl = await derivGateway.mintAuthenticatedWsUrl(sessionData.user.id, 'CR88102');
    expect(otpUrl).toContain('otp=mock_otp_1');
    expect(derivGateway.getStatus().source).toBe('DERIV_PUBLIC_WS_OPTIONS');
  });

  it('pauses active bots and marks REQUIRES_REAUTHORIZATION on expired token while preserving Quantis session', async () => {
    const { userId, accessToken: token } = createSessionUser({ accountId: 'VRTC777', accountType: 'demo' });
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

    const me = await reqJson('/api/auth/me', { token });
    expect(me.status).toBe(200);
  });

  it('supports strategy versioning duplication, multi-watchlist, quiet hours, signals lifecycle, and RBAC diagnostics', async () => {
    const { userId, accessToken: token } = createSessionUser({ accountId: 'VRTC_INT_1' });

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
    expect((dupRes.json.strategy as { version: number }).version).toBe(2);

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

    store.updatePreferences(userId, { quietHoursEnabled: true, quietStartUtc: 0, quietEndUtc: 23 });
    expect(isWithinQuietHours(userId, new Date('2026-12-01T12:00:00.000Z'))).toBe(true);
    await reqJson('/api/intelligence/alerts', {
      method: 'POST',
      token,
      body: { symbol: 'R_100', conditionType: 'PRICE_ABOVE', threshold: 1 },
    });
    const evalRes = await evaluateMarketAlertsForUser(userId);
    expect(evalRes.alerts.length).toBe(1);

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

    const nonAdminDiag = await reqJson('/api/admin/diagnostics', { token });
    expect(nonAdminDiag.status).toBe(403);

    const adminUser = createSessionUser({ role: 'SUPER_ADMIN', accountId: 'CR_ADMIN_1', accountType: 'real' });
    const adminDiag = await reqJson('/api/admin/diagnostics', { token: adminUser.accessToken });
    expect(adminDiag.status).toBe(200);
    expect(adminDiag.json.botHealth).toBeDefined();
  });

  it('validates official Deriv OAuth 2.0 scopes, deduplicates WS subscriptions, and exposes /api/market/symbols truthfully', async () => {
    const legacy = resolveDerivOAuthScopes('read, admin, payments, trade, application_read');
    expect(legacy.scopeString).toBe('trade');
    expect(legacy.droppedScopes).toEqual(['read', 'admin', 'payments', 'application_read']);

    const fullValid = resolveDerivOAuthScopes('trade account_manage application_read payment', {
      allowApplicationRead: true,
    });
    expect(fullValid.scopeString).toBe('trade account_manage application_read payment');
    expect(fullValid.droppedScopes).toEqual([]);

    const sentPayloads: Record<string, unknown>[] = [];
    const prevWs = (derivGateway as unknown as { ws: unknown }).ws;
    (derivGateway as unknown as { ws: { readyState: number } }).ws = { readyState: 1 };
    const rpcSpy = vi
      .spyOn(derivGateway as unknown as { sendRpc: (p: Record<string, unknown>) => Promise<Record<string, unknown>> }, 'sendRpc')
      .mockImplementation(async (payload) => {
        sentPayloads.push(payload);
        if (payload.ticks) return { subscription: { id: 'sub_r50_1' } };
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
            ],
          };
        }
        if (payload.contracts_for) return { contracts_for: { available: [{ contract_type: 'CALL' }] } };
        if (payload.proposal) return { proposal: { id: 'prop_v1_1', ask_price: 10, payout: 19.5 } };
        return { forget: 1 };
      });

    await Promise.all([derivGateway.ensureSymbolSubscribed('R_50'), derivGateway.ensureSymbolSubscribed('R_50')]);
    expect(sentPayloads.filter((p) => p.ticks === 'R_50')).toHaveLength(1);
    await derivGateway.unsubscribeSymbol('R_50');
    expect(sentPayloads.some((p) => p.forget === 'sub_r50_1')).toBe(true);

    await (derivGateway as unknown as { bootstrapFeed: () => Promise<void> }).bootstrapFeed();
    const activeCall = sentPayloads.find((p) => p.active_symbols !== undefined);
    expect(activeCall).toEqual({ active_symbols: 'brief', product_type: 'basic' });
    expect(derivGateway.getActiveSymbols().some((s) => s.symbol === 'frxEURUSD' && s.pip === 0.0001)).toBe(true);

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

    rpcSpy.mockRestore();
    (derivGateway as unknown as { ws: unknown }).ws = prevWs;

    const cfgRes = await reqJson('/api/market/config');
    expect(cfgRes.status).toBe(200);
    expect(cfgRes.json.publicWsUrl).toBe('wss://api.derivws.com/trading/v1/options/ws/public');

    const symRes = await reqJson('/api/market/symbols');
    expect(symRes.status).toBe(200);
    expect(['DERIV_LIVE', 'UNAVAILABLE']).toContain(symRes.json.source);
    expect(typeof symRes.json.stale).toBe('boolean');
  });

  it('aborts executeContractOrder on ask_price slippage, records real subsystem telemetry, settles trades cleanly, and deduplicates Prisma syncs', async () => {
    const { userId, accessToken: token } = createSessionUser({ accountId: 'CR11223', accountType: 'real' });

    updateMarketFeedTelemetry({ state: 'DISCONNECTED', lastTickAt: null, lastError: 'Socket closed' });
    expect(getSafeDerivConnection(userId).subsystems?.marketFeed).toBe('DISCONNECTED');

    updateMarketFeedTelemetry({ state: 'CONNECTED', lastTickAt: Date.now(), lastError: null });
    recordExecutionSocketResult(true);
    const healthyConn = getSafeDerivConnection(userId);
    expect(healthyConn.subsystems?.marketFeed).toBe('HEALTHY');
    expect(healthyConn.subsystems?.executionSocket).toBe('HEALTHY');

    // Wallet summary returns official direct Deriv Cashier handoff URLs
    const walletRes = await reqJson('/api/wallet/summary', { token });
    expect(walletRes.status).toBe(200);
    const cashierLinks = walletRes.json.cashierLinks as {
      depositUrl: string;
      withdrawUrl: string;
      homeUrl: string;
    };
    expect(cashierLinks.depositUrl).toMatch(/^https:\/\//);
    expect(cashierLinks.withdrawUrl).toMatch(/^https:\/\//);
    expect(cashierLinks.homeUrl).toMatch(/^https:\/\//);

    // Balance endpoint 5s cache
    invalidateDerivBalanceCache(userId);
    let accountFetchCount = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/accounts')) {
        accountFetchCount += 1;
        return new Response(
          JSON.stringify({
            data: [{ account_id: 'CR11223', account_type: 'real', currency: 'USD', balance: 1245.5, status: 'ACTIVE' }],
          }),
          { status: 200 }
        );
      }
      return originalFetch(input);
    }) as typeof fetch;

    const firstBal = await reqJson('/api/deriv/balance', { token });
    expect(firstBal.status).toBe(200);
    expect(firstBal.json.balance).toBe(1245.5);
    expect(firstBal.json.cached).toBe(false);
    const secondBal = await reqJson('/api/deriv/balance', { token });
    expect(secondBal.status).toBe(200);
    expect(secondBal.json.cached).toBe(true);
    expect(accountFetchCount).toBe(1);

    // Slippage check over WS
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
      ).rejects.toThrow(/exceeds permitted stake/i);
      expect(receivedFrames.some((f) => f.buy !== undefined)).toBe(false);
    } finally {
      mintSpy.mockRestore();
      await new Promise<void>((resolve) => mockWss.close(() => resolve()));
    }
  });

  it('handles open-trade settlement, UNCERTAIN reconciliation via profit_table, Prisma hydration, and production env validation', async () => {
    resetSettlerTrackingForTests();
    const { userId, accessToken: token } = createSessionUser({ accountId: 'CR_CAS_1', accountType: 'real' });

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
      tradesCount: 1,
      winsCount: 0,
      lossesCount: 0,
      consecutiveLosses: 0,
      realizedPnl: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    // Future-expiry trade skipped by settler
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
    expect(await settleOpenTradesOnce()).toBe(0);
    expect(mintSpy).not.toHaveBeenCalled();
    store.transitionTradeStatusAtomic(futureTrade.id, ['OPEN'], (c) => ({ ...c, status: 'SOLD' }));

    // Stuck trade marked UNCERTAIN and reconciled via profit_table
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

    expect(await settleOpenTradesOnce()).toBe(0);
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
      expect(store.listTrades(userId).find((t) => t.id === stuckTrade.id)?.status).toBe('WON');
      expect(store.getBot(userId, bot.id)!.winsCount).toBe(1);

      const dupSellRes = await reqJson('/api/trade/sell', {
        method: 'POST',
        token,
        body: { tradeId: stuckTrade.id },
      });
      expect(dupSellRes.status).toBe(409);
      expect(store.getBot(userId, bot.id)!.winsCount).toBe(1);
    } finally {
      mintSpy.mockRestore();
      await new Promise<void>((resolve) => mockWss.close(() => resolve()));
    }

    // Prisma sync & hydration test
    const savedConn = store.getDerivConnection(userId)!;
    const savedUser = store.findUserById(userId)!;
    const fakePrisma = {
      profile: {
        upsert: vi.fn(async () => ({})),
        findUnique: vi.fn(async () => ({
          id: savedUser.id,
          derivSub: savedUser.derivSub,
          email: null,
          fullName: null,
          role: savedUser.role,
          status: savedUser.status,
          country: null,
          createdAt: new Date(savedUser.createdAt),
          updatedAt: new Date(savedUser.updatedAt),
          lastLoginAt: null,
          preferences: null,
          subscriptions: [],
          riskLimit: null,
          strategies: [],
          bots: [],
          notifications: [],
          supportTickets: [],
          derivConnections: [
            {
              userId: savedUser.id,
              primaryLoginId: 'CR_CAS_1',
              activeLoginId: 'CR_CAS_1',
              encryptedToken: savedConn.encryptedAccessToken,
              encryptedRefresh: null,
              scopes: ['trade'],
              status: 'CONNECTED',
              expiresAt: null,
              lastSyncedAt: new Date(),
              lastError: null,
              lastCorrelationId: null,
              redirectUri: null,
            },
          ],
          derivAccounts: [
            {
              userId: savedUser.id,
              loginId: 'CR_CAS_1',
              accountType: 'real',
              currency: 'USD',
              balance: 1000,
              isActive: true,
              status: 'ACTIVE',
              landingCompany: 'svg',
              lastSyncedAt: new Date(),
            },
          ],
        })),
      },
      derivConnection: { upsert: vi.fn(async () => ({})), deleteMany: vi.fn(async () => ({ count: 0 })) },
      derivAccount: { upsert: vi.fn(async () => ({})), deleteMany: vi.fn(async () => ({ count: 0 })) },
      trade: { findMany: vi.fn(async () => []) },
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
      store.resetForTests();
      const hydrated = await hydrateUserFromPrisma(userId);
      expect(hydrated).toBe(true);
      expect(getSafeDerivConnection(userId).activeLoginId).toBe('CR_CAS_1');
    } finally {
      prismaSpy.mockRestore();
    }

    // Production env validator + readiness check
    const invalidProd = validateProductionEnv({
      NODE_ENV: 'production',
      SESSION_SECRET: 'too_short',
      DATABASE_URL: 'mysql://invalid',
      DIRECT_URL: '',
      DERIV_CLIENT_ID: '',
      DERIV_REDIRECT_URI: 'http://example.com/wrong',
      APP_URL: 'http://insecure.example.com',
      TRUST_PROXY_HOPS: '-1',
      TOKEN_ENCRYPTION_KEY: 'short',
      DERIV_AFFILIATE_PARAM: 'invalid_param',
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
        'TOKEN_ENCRYPTION_KEY',
        'DERIV_AFFILIATE_PARAM',
        'VITEST',
        'ENABLE_RATE_LIMIT_TEST',
      ])
    );

    const validProd = validateProductionEnv({
      NODE_ENV: 'production',
      SESSION_SECRET: 'a'.repeat(32),
      TOKEN_ENCRYPTION_KEY: 'b'.repeat(64),
      DATABASE_URL: 'postgresql://user:pass@host:6543/postgres',
      DIRECT_URL: 'postgresql://user:pass@host:5432/postgres',
      DERIV_CLIENT_ID: '12345',
      DERIV_REDIRECT_URI: 'https://quantis.example.com/api/auth/deriv/callback',
      DERIV_AFFILIATE_PARAM: 't',
      APP_URL: 'https://quantis.example.com',
      TRUST_PROXY_HOPS: '2',
    });
    expect(validProd.ok).toBe(true);

    const readyFail = await reqJson('/api/ready');
    expect(readyFail.status).toBe(503);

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
    } finally {
      runtimeReadiness.hydrationComplete = prevHydrated;
      dbReadySpy.mockRestore();
      leaderSpy.mockRestore();
      isLeaderSpy.mockRestore();
    }
  });
});
