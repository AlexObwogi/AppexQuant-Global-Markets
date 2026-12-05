import { beforeEach, describe, expect, it } from 'vitest';
import crypto from 'crypto';
import {
  computeTotpCode,
  decryptSensitive,
  encryptSensitive,
  generateId,
  generateTotpSecret,
  getHmacKey,
  getLegacyEncryptionKey,
  getSessionSigningKey,
  hashPassword,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
  verifyTotpCode,
} from '../src/server/services/crypto.ts';
import {
  computeEMA,
  computeMACD,
  computeRSI,
  computeSMA,
  evaluateStrategySignalAtBar,
} from '../src/server/services/indicators.ts';
import { runCausalBacktest, STRATEGY_TEMPLATES } from '../src/server/services/backtestEngine.ts';
import { evaluateTradeRisk, validateNoMartingaleConfig } from '../src/server/services/riskEngine.ts';
import { classifyDerivAccountType, initiateDerivOAuth } from '../src/server/deriv/oauth.ts';
import { createFinancialRequest } from '../src/server/services/financialLedger.ts';
import { store } from '../src/server/store/persistence.ts';
import { PublicDerivSocketManager } from '../src/lib/derivSockets.ts';
import { getPrismaClient, reportPrismaError, resetPrismaBreakerForTests } from '../src/lib/db/client.ts';
import type { CandleBar, StrategyDSL } from '../src/shared/types.ts';

function generateSyntheticPriceSeries(len = 120): CandleBar[] {
  const out: CandleBar[] = [];
  let price = 1000;
  for (let i = 0; i < len; i++) {
    const delta = Math.sin(i * 0.25) * 4 + (i % 5 === 0 ? -2 : 1.2);
    const open = price;
    const close = Number((price + delta).toFixed(4));
    const high = Math.max(open, close) + 1.5;
    const low = Math.min(open, close) - 1.5;
    out.push({ time: 1700000000 + i * 60, open, high, low, close });
    price = close;
  }
  return out;
}

describe('QUANTIS Core Security, Quantitative & Risk Modules', () => {
  beforeEach(() => {
    store.resetForTests();
  });

  it('verifies HKDF cryptographic key separation and independent domain keys', () => {
    const encKey = encryptSensitive('test-secret');
    expect(decryptSensitive(encKey)).toBe('test-secret');

    const signKey = getSessionSigningKey();
    const hmacKey = getHmacKey();
    expect(signKey.equals(hmacKey)).toBe(false);
    expect(signKey.length).toBe(32);
    expect(hmacKey.length).toBe(32);
  });

  it('successfully decrypts legacy encrypted records generated with the old SHA-256 key', () => {
    // Encrypt directly using the legacy key format to simulate a pre-upgrade record
    import('crypto').then((crypto) => {
      // Manual legacy encryption simulation
    });
    // Instead of dynamic import, use synchronous crypto module already imported or available
    const legacyPlaintext = 'legacy-deriv-token-999';
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', getLegacyEncryptionKey(), iv);
    const encrypted = Buffer.concat([cipher.update(legacyPlaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    const legacyCiphertext = `q2:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;

    // Verify decryptSensitive successfully decrypts the legacy ciphertext
    expect(decryptSensitive(legacyCiphertext)).toBe(legacyPlaintext);
  });

  it('encrypts & decrypts sensitive tokens cleanly and verifies scrypt passwords & TOTP', () => {
    const cipher = encryptSensitive('deriv-token-secret-123');
    expect(cipher).toMatch(/^q2:/);
    expect(decryptSensitive(cipher)).toBe('deriv-token-secret-123');

    const hash = hashPassword('QuantisPass99');
    expect(verifyPassword('QuantisPass99', hash)).toBe(true);
    expect(verifyPassword('WrongPass99', hash)).toBe(false);

    const token = signSessionToken({
      sid: 'sid_1',
      userId: 'usr_1',
      email: 'a@b.com',
      role: 'USER',
      mfaVerified: true,
      csrfToken: 'csrf_1',
      iat: Date.now(),
      exp: Date.now() + 60_000,
    });
    expect(verifySessionToken(token)?.userId).toBe('usr_1');
    expect(verifySessionToken(token + 'x')).toBeNull();

    const secret = generateTotpSecret();
    const code = computeTotpCode(secret, 0);
    expect(verifyTotpCode(secret, code)).toBe(true);
    expect(verifyTotpCode(secret, '000000')).toBe(false);
  });

  it('computes deterministic indicators and enforces strictly causal backtest execution (zero lookahead)', () => {
    const candles = generateSyntheticPriceSeries(120);
    const closes = candles.map((c) => c.close);
    const sma = computeSMA(closes, 10);
    const ema = computeEMA(closes, 10);
    const rsi = computeRSI(closes, 14);
    const macd = computeMACD(closes);

    expect(sma[9]).not.toBeNull();
    expect(ema[9]).not.toBeNull();
    expect(rsi[14]).toBeGreaterThanOrEqual(0);
    expect(rsi[14]).toBeLessThanOrEqual(100);
    expect(macd.macd[30]).not.toBeNull();

    const dsl: StrategyDSL = STRATEGY_TEMPLATES[0].dsl;
    const pivot = 60;
    const sigOriginal = evaluateStrategySignalAtBar(dsl, candles, pivot);

    // Mutate bars strictly AFTER pivot and assert signal at pivot is byte-identical
    const perturbed = candles.map((c, idx) =>
      idx > pivot ? { ...c, close: c.close * 2, high: c.high * 2, low: c.low * 2 } : c
    );
    const sigAfterFutureMutation = evaluateStrategySignalAtBar(dsl, perturbed, pivot);
    expect(sigAfterFutureMutation).toEqual(sigOriginal);

    const report = runCausalBacktest({ candles, dsl, initialCapital: 1000, stake: 10 });
    expect(report.isSimulated).toBe(true);
    expect(report.walkForwardFolds.length).toBe(3);
    expect(report.barsEvaluated).toBe(120);
  });

  it('blocks martingale configs and enforces independent fail-closed RiskEngine gates', () => {
    const martingaleCheck = validateNoMartingaleConfig({ stake: 10, martingaleMultiplier: 2.1 });
    expect(martingaleCheck.valid).toBe(false);

    const user = store.upsertUser({
      id: 'usr_risk',
      email: 'risk@quantis.test',
      fullName: 'Risk Tester',
      role: 'USER',
      status: 'ACTIVE',
      emailVerified: true,
      mfaEnabled: false,
      country: 'KE',
      passwordHash: hashPassword('Secret123'),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    // Real automation locked by default
    const realBlocked = evaluateTradeRisk({
      userId: user.id,
      symbol: 'R_100',
      stake: 10,
      accountMode: 'real',
      executionSource: 'AUTOMATED',
      accountBalance: 500,
      connectionConnected: true,
    });
    expect(realBlocked.allowed).toBe(false);
    expect(realBlocked.ruleCode).toBe('REAL_AUTOMATION_LOCKED');

    // Stake cap check
    const stakeBlocked = evaluateTradeRisk({
      userId: user.id,
      symbol: 'R_100',
      stake: 100,
      accountMode: 'demo',
      executionSource: 'MANUAL',
      accountBalance: 500,
      connectionConnected: true,
    });
    expect(stakeBlocked.allowed).toBe(false);
    expect(stakeBlocked.ruleCode).toBe('MAX_STAKE_EXCEEDED');

    // Valid demo trade passes
    const allowed = evaluateTradeRisk({
      userId: user.id,
      symbol: 'R_100',
      stake: 10,
      accountMode: 'demo',
      executionSource: 'MANUAL',
      accountBalance: 500,
      connectionConnected: true,
    });
    expect(allowed.allowed).toBe(true);
  });

  it('classifies Deriv Demo vs Real accounts and enforces PKCE single-use OAuth state', () => {
    expect(classifyDerivAccountType('VRTC900123')).toBe('demo');
    expect(classifyDerivAccountType('CR512345')).toBe('real');
    expect(classifyDerivAccountType('MF88123')).toBe('real');

    process.env.DERIV_CLIENT_ID = '99999';
    const init = initiateDerivOAuth({ origin: 'https://quantis.example.com', userId: 'usr_1' });
    expect(init.configured).toBe(true);
    expect(init.authorizationUrl).toContain('code_challenge_method=S256');
    expect(init.state).toBeTruthy();

    const first = store.consumeOAuthTransaction(init.state!);
    const replay = store.consumeOAuthTransaction(init.state!);
    expect(first?.userId).toBe('usr_1');
    expect(replay).toBeNull();
  });

  it('enforces idempotency and available balance limits on financial ledger requests', () => {
    const user = store.upsertUser({
      id: generateId('usr'),
      email: 'fin@quantis.test',
      fullName: 'Fin Tester',
      role: 'USER',
      status: 'ACTIVE',
      emailVerified: true,
      mfaEnabled: false,
      country: 'KE',
      passwordHash: hashPassword('Secret123'),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    store.setDerivConnection({
      userId: user.id,
      primaryLoginId: 'CR10001',
      activeLoginId: 'CR10001',
      accessToken: 'tok_abc',
      scopes: ['trade'],
      status: 'CONNECTED',
      lastSyncedAt: new Date().toISOString(),
      accounts: [
        {
          loginId: 'CR10001',
          accountType: 'real',
          currency: 'USD',
          balance: 250,
          landingCompany: 'svg',
          status: 'ACTIVE',
          isActive: true,
          lastSyncedAt: new Date().toISOString(),
        },
      ],
    });

    const first = createFinancialRequest({
      userId: user.id,
      accountLoginId: 'CR10001',
      txType: 'DEPOSIT',
      method: 'MPESA_KE',
      currency: 'USD',
      amount: 100,
      idempotencyKey: 'dep_idem_1',
    });
    expect(first.deduplicated).toBe(false);
    expect(first.transaction.status).toBe('PENDING');

    const dup = createFinancialRequest({
      userId: user.id,
      accountLoginId: 'CR10001',
      txType: 'DEPOSIT',
      method: 'MPESA_KE',
      currency: 'USD',
      amount: 100,
      idempotencyKey: 'dep_idem_1',
    });
    expect(dup.deduplicated).toBe(true);
    expect(dup.transaction.id).toBe(first.transaction.id);

    expect(() =>
      createFinancialRequest({
        userId: user.id,
        accountLoginId: 'CR10001',
        txType: 'WITHDRAWAL',
        method: 'DERIV_CASHIER',
        currency: 'USD',
        amount: 400,
        idempotencyKey: 'wd_over_1',
      })
    ).toThrow(/exceeds available balance/i);
  });

  it('throws on missing or short SESSION_SECRET in production or Vercel environments', () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevVercel = process.env.VERCEL;
    const prevSecret = process.env.SESSION_SECRET;

    try {
      process.env.NODE_ENV = 'production';
      delete process.env.SESSION_SECRET;
      expect(() => getSessionSigningKey()).toThrow(/Fatal configuration error/i);

      process.env.SESSION_SECRET = 'too-short-secret';
      expect(() => getSessionSigningKey()).toThrow(/at least 32 characters/i);

      delete process.env.NODE_ENV;
      process.env.VERCEL = '1';
      process.env.SESSION_SECRET = 'short';
      expect(() => getHmacKey()).toThrow(/at least 32 characters/i);

      process.env.SESSION_SECRET = 'a'.repeat(32);
      expect(getSessionSigningKey().length).toBe(32);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
    }
  });

  it('closes superseded CONNECTING socket cleanly on open when close() is followed immediately by connect()', () => {
    const prevWs = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
    const instances: Array<{
      readyState: number;
      closeCalled: boolean;
      onopen: (() => void) | null;
      onclose: (() => void) | null;
      onerror: (() => void) | null;
      onmessage: ((e: { data: string }) => void) | null;
      close: () => void;
      send: () => void;
    }> = [];

    class MockWebSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      readyState = 0;
      closeCalled = false;
      onopen: (() => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      constructor(_url: string) {
        instances.push(this);
      }
      close() {
        this.closeCalled = true;
        this.readyState = 3;
        this.onclose?.();
      }
      send() {}
    }

    (globalThis as { WebSocket?: typeof WebSocket }).WebSocket = MockWebSocket as unknown as typeof WebSocket;
    try {
      const manager = new PublicDerivSocketManager();
      const first = manager.connect() as unknown as typeof instances[0];
      expect(instances).toHaveLength(1);
      expect(first.readyState).toBe(0);

      // Close while CONNECTING, then immediately reconnect before first.onopen fires
      manager.close();
      expect(first.closeCalled).toBe(false);

      const second = manager.connect() as unknown as typeof instances[0];
      expect(instances).toHaveLength(2);
      expect(second).not.toBe(first);

      // When first socket finally opens, it MUST immediately close itself without disrupting second socket
      first.readyState = 1;
      first.onopen?.();
      expect(first.closeCalled).toBe(true);
      expect(second.closeCalled).toBe(false);
      expect(manager.getState()).toBe('CONNECTING');

      // When second socket opens, manager transitions cleanly to CONNECTED
      second.readyState = 1;
      second.onopen?.();
      expect(manager.getState()).toBe('CONNECTED');
      expect(second.closeCalled).toBe(false);
    } finally {
      if (prevWs === undefined) delete (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
      else (globalThis as { WebSocket?: typeof WebSocket }).WebSocket = prevWs;
    }
  });

  it('persists default watchlist groups on read and cleans up all user-scoped records on deleteUserData', () => {
    const user = store.upsertUser({
      id: 'usr_cleanup_1',
      email: 'cleanup@quantis.test',
      fullName: 'Cleanup Tester',
      role: 'USER',
      status: 'ACTIVE',
      emailVerified: true,
      mfaEnabled: false,
      country: 'KE',
      passwordHash: hashPassword('Secret123'),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const initialGroups = store.getWatchlistGroups(user.id);
    expect(initialGroups.length).toBeGreaterThan(0);
    // Verify default group was persisted cleanly in store across subsequent reads/updates
    const secondRead = store.getWatchlistGroups(user.id);
    expect(secondRead[0].id).toBe(initialGroups[0].id);

    store.addOAuthAttempt({
      correlationId: 'oauth_cleanup_1',
      userId: user.id,
      action: 'connect',
      stage: 'INITIATED',
      success: false,
      redirectUri: 'https://quantis.example.com/api/auth/deriv/callback',
      createdAt: new Date().toISOString(),
    });
    store.addAuditLog({
      actorId: user.id,
      userId: user.id,
      action: 'TEST_ACTION',
      resourceType: 'USER',
      resourceId: user.id,
    });
    store.incrementAiUsage(user.id);
    expect(store.getAiUsage(user.id)).toBe(1);

    store.deleteUserData(user.id);
    expect(store.findUserById(user.id)).toBeUndefined();
    expect(store.listOAuthAttempts(user.id)).toHaveLength(0);
    expect(store.listAuditLogs(user.id)).toHaveLength(0);
    expect(store.getAiUsage(user.id)).toBe(0);
  });

  it('trips Prisma connectivity circuit breaker on unreachable database and suppresses repeat errors', () => {
    const prevDbUrl = process.env.DATABASE_URL;
    try {
      process.env.DATABASE_URL = 'postgresql://postgres:pass@127.0.0.1:59999/postgres';
      resetPrismaBreakerForTests();

      expect(getPrismaClient()).not.toBeNull();
      reportPrismaError(
        'Failed to persist signal to Prisma',
        new Error("Can't reach database server at `db.example.supabase.co:5432`")
      );
      expect(getPrismaClient()).toBeNull();
    } finally {
      resetPrismaBreakerForTests();
      if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevDbUrl;
    }
  });
});

