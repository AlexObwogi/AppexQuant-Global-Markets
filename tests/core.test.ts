import { beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'crypto';
import {
  decryptSensitive,
  encryptSensitive,
  generateId,
  generateOpaqueToken,
  getEncryptionKey,
  getHmacKey,
  getLegacyEncryptionKey,
  sha256Hex,
} from '../src/server/services/crypto.ts';
import {
  computeEMA,
  computeMACD,
  computeRSI,
  computeSMA,
  evaluateStrategySignalAtBar,
} from '../src/server/services/indicators.ts';
import { runCausalBacktest, STRATEGY_TEMPLATES } from '../src/server/services/backtestEngine.ts';
import {
  computeMartingaleProgression,
  evaluateTradeRisk,
  validateBotMartingaleConfig,
  validateBotRiskBounds,
  validateNoMartingaleConfig,
} from '../src/server/services/riskEngine.ts';
import {
  DerivOptionsAccountsEnvelopeSchema,
  parseDerivOptionsAccountsPayload,
  parsePartnerClientTagsPayload,
} from '../src/server/deriv/schemas.ts';
import {
  computeAdvancedDigitAnalytics,
  computeBreakevenWinRatePct,
  computeDigitAnalytics,
  evaluateDigitSequencePattern,
  extractLastDigit,
  formatQuoteWithPip,
} from '../src/shared/digitAnalytics.ts';
import { parseDerivXmlBot } from '../src/shared/xmlBotParser.ts';
import { store } from '../src/server/store/persistence.ts';
import { AccountBalanceSocketManager, PublicDerivSocketManager } from '../src/lib/derivSockets.ts';
import { getPrismaClient, reportPrismaError, resetPrismaBreakerForTests } from '../src/lib/db/client.ts';
import type { BotConfig, CandleBar, StrategyDSL } from '../src/shared/types.ts';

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

describe('QUANTIS Core Security, Quantitative, Digit Analytics & Risk Modules', () => {
  beforeEach(() => {
    store.resetForTests();
  });

  it('verifies HKDF key separation, TOKEN_ENCRYPTION_KEY precedence, and legacy key decryption fallback', () => {
    const prevTokenKey = process.env.TOKEN_ENCRYPTION_KEY;
    const prevSession = process.env.SESSION_SECRET;
    try {
      process.env.SESSION_SECRET = 's'.repeat(40);
      process.env.TOKEN_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

      const encKey = getEncryptionKey();
      const hmacKey = getHmacKey();
      expect(encKey.length).toBe(32);
      expect(hmacKey.length).toBe(32);
      expect(encKey.equals(hmacKey)).toBe(false);

      const enc = encryptSensitive('deriv-token-secret-123');
      expect(enc).toMatch(/^q2:/);
      expect(decryptSensitive(enc)).toBe('deriv-token-secret-123');

      // Legacy SHA-256 fallback decryption still works for pre-migration ciphertexts
      const legacyPlaintext = 'legacy-deriv-token-999';
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', getLegacyEncryptionKey(), iv);
      const encrypted = Buffer.concat([cipher.update(legacyPlaintext, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      const legacyCiphertext = `q2:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
      expect(decryptSensitive(legacyCiphertext)).toBe(legacyPlaintext);

      // Opaque token hashing
      const rawTok = generateOpaqueToken(32);
      expect(sha256Hex(rawTok)).toHaveLength(64);
    } finally {
      if (prevTokenKey === undefined) delete process.env.TOKEN_ENCRYPTION_KEY;
      else process.env.TOKEN_ENCRYPTION_KEY = prevTokenKey;
      if (prevSession === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSession;
    }
  });

  it('throws on missing or short SESSION_SECRET in production or Vercel environments', () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevVercel = process.env.VERCEL;
    const prevSecret = process.env.SESSION_SECRET;

    try {
      process.env.NODE_ENV = 'production';
      delete process.env.SESSION_SECRET;
      expect(() => getHmacKey()).toThrow(/Fatal configuration error/i);

      process.env.SESSION_SECRET = 'too-short-secret';
      expect(() => getHmacKey()).toThrow(/at least 32 characters/i);

      delete process.env.NODE_ENV;
      process.env.VERCEL = '1';
      process.env.SESSION_SECRET = 'short';
      expect(() => getHmacKey()).toThrow(/at least 32 characters/i);

      process.env.SESSION_SECRET = 'a'.repeat(32);
      expect(getHmacKey().length).toBe(32);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
    }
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

  it('enforces Strategy DSL no-martingale, bounded opt-in bot Martingale, and fail-closed RiskEngine gates', () => {
    expect(validateNoMartingaleConfig({ stake: 10, martingaleMultiplier: 2.1 }).valid).toBe(false);

    const user = store.upsertUser({
      id: 'usr_risk',
      derivSub: 'sub_risk',
      email: null,
      fullName: null,
      role: 'USER',
      status: 'ACTIVE',
      country: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    // Bounded Martingale requires acknowledgement checkbox and enforces multiplier/step caps
    const baseCfg: BotConfig = {
      name: 'Digit Bot',
      description: 'Test',
      symbol: 'R_100',
      accountLoginId: 'VRTC1',
      accountMode: 'demo',
      contractType: 'DIGITUNDER',
      barrier: '8',
      templateKey: 'MA_CROSSOVER',
      dsl: STRATEGY_TEMPLATES[0].dsl,
      stake: 5,
      maxTradesPerSession: 20,
      maxDailyLoss: 100,
      maxDrawdownPct: 10,
      maxConsecutiveLosses: 4,
      cooldownSeconds: 10,
      scheduleStartUtc: 0,
      scheduleEndUtc: 23,
      notifyOnTrade: true,
      useMartingale: true,
      martingaleMultiplier: 2,
      maxMartingaleSteps: 3,
      martingaleAcknowledged: false,
    };

    expect(validateBotMartingaleConfig(baseCfg).valid).toBe(false);
    expect(
      validateBotMartingaleConfig({ ...baseCfg, martingaleAcknowledged: true, maxMartingaleSteps: 6 }).valid
    ).toBe(false);
    expect(
      validateBotMartingaleConfig({ ...baseCfg, martingaleAcknowledged: true, martingaleMultiplier: 4 }).valid
    ).toBe(false);
    // stake=5 * 2^3 = 40 > default maxStakePerTrade (25) fails, while stake=2 * 2^3 = 16 <= 25 passes
    expect(validateBotRiskBounds(user.id, { ...baseCfg, martingaleAcknowledged: true }).valid).toBe(false);
    expect(validateBotRiskBounds(user.id, { ...baseCfg, stake: 2, martingaleAcknowledged: true }).valid).toBe(true);

    const prog = computeMartingaleProgression(2, 2, 3);
    expect(prog.map((p) => p.stake)).toEqual([2, 4, 8, 16]);
    expect(prog[3].cumulativeExposure).toBe(30);

    // RiskEngine checks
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

    expect(
      evaluateTradeRisk({
        userId: user.id,
        symbol: 'R_100',
        stake: 10,
        accountMode: 'demo',
        executionSource: 'MANUAL',
        accountBalance: 500,
        connectionConnected: true,
      }).allowed
    ).toBe(true);
  });

  it('computes DBTraders digit analytics with exact pip trailing-zero formatting, Over/Under, streaks, and tie handling', () => {
    // Trailing zero MUST be preserved per pip_size=0.01 (1234.50 -> last digit 0, not 5)
    expect(formatQuoteWithPip(1234.5, 0.01)).toBe('1234.50');
    expect(extractLastDigit(1234.5, 0.01)).toBe(0);
    expect(extractLastDigit(1.2345, 0.0001)).toBe(5);

    // Construct uniform 10-tick stream (digits 0..9 once each) to test tie handling
    const uniformTicks = Array.from({ length: 10 }, (_, d) => ({
      quote: Number(`100.${d}0`) + d * 0.01,
      epoch: 1700000000 + d,
    }));
    const uniform = computeDigitAnalytics({
      symbol: 'R_100',
      pip: 0.01,
      ticks: uniformTicks,
      sampleWindow: 100,
    });
    expect(uniform.bins.every((b) => !b.isHighest && !b.isLowest)).toBe(true);
    expect(uniform.highestDigits).toHaveLength(10);
    expect(uniform.evenPct).toBe(50);
    expect(uniform.oddPct).toBe(50);

    // Over/Under/Equal around barrier 5
    const b5 = uniform.overUnderByBarrier.find((x) => x.barrier === 5)!;
    expect(b5.underCount).toBe(5); // 0,1,2,3,4
    expect(b5.equalCount).toBe(1); // 5
    expect(b5.overCount).toBe(4); // 6,7,8,9

    // Even/Rise streaks
    const streakTicks = [
      { quote: 100.12, epoch: 1 },
      { quote: 100.14, epoch: 2 },
      { quote: 100.16, epoch: 3 },
      { quote: 100.18, epoch: 4 },
    ];
    const streak = computeDigitAnalytics({
      symbol: 'R_100',
      pip: 0.01,
      ticks: streakTicks,
      sampleWindow: 100,
    });
    expect(streak.parityStreak).toEqual({ current: 'EVEN', length: 4, longestEven: 4, longestOdd: 0 });
    expect(streak.directionStreak).toEqual({ current: 'RISE', length: 3, longestRise: 3, longestFall: 0 });
  });

  it('computes advanced digit analytics (chi-square, entropy, droughts, z-score, Markov matrix, pattern matcher, breakeven)', () => {
    // 1. Exact uniform 100-tick stream (0..9 repeated 10 times) -> chiSquare === 0, UNIFORM, max entropy ~3.322 bits
    const uniform100 = Array.from({ length: 100 }, (_, i) => {
      const d = i % 10;
      return {
        quote: Number(`100.${d}0`) + d * 0.01,
        epoch: 1700001000 + i,
      };
    });
    const uniformSummary = computeDigitAnalytics({
      symbol: 'R_100',
      pip: 0.01,
      ticks: uniform100,
      sampleWindow: 100,
    });
    const uniformAdv = computeAdvancedDigitAnalytics(uniformSummary, 5);
    expect(uniformAdv.uniformity.chiSquare).toBe(0);
    expect(uniformAdv.uniformity.uniformityState).toBe('UNIFORM');
    expect(uniformAdv.uniformity.shannonEntropyBits).toBeGreaterThan(3.3);
    expect(uniformAdv.uniformity.repeatCount).toBe(0);
    expect(uniformAdv.uniformity.longestRepeatRun).toBe(1);

    // Every digit 0..9 in cycle 0,1,...,9 always transitions cleanly to (d+1)%10
    const row2 = uniformAdv.transitionMatrix[2];
    expect(row2.totalFrom).toBe(10);
    expect(row2.topNextDigits[0]).toBe(3);
    expect(row2.cells[3].pct).toBe(100);
    expect(row2.nextOddPct).toBe(100);
    expect(row2.nextEvenPct).toBe(0);

    // Pattern matcher on "12" should match 10 times and always be followed by digit 3
    const patDigits = evaluateDigitSequencePattern(uniformSummary.points, '12', 5);
    expect(patDigits.valid).toBe(true);
    expect(patDigits.mode).toBe('DIGITS');
    expect(patDigits.occurrences).toBe(10);
    expect(patDigits.nextDigitBins[3].count).toBe(10);
    expect(patDigits.nextOddPct).toBe(100);

    // 2. Heavily skewed + repeated stream -> SIGNIFICANT_SKEW, positive z-score for digit 8, droughts for missing digits
    const skewed40 = Array.from({ length: 40 }, (_, i) => ({
      quote: i % 2 === 0 ? 100.08 : 100.18,
      epoch: 1700002000 + i,
    }));
    const skewedSummary = computeDigitAnalytics({
      symbol: 'R_100',
      pip: 0.01,
      ticks: skewed40,
      sampleWindow: 100,
    });
    const skewedAdv = computeAdvancedDigitAnalytics(skewedSummary, 5);
    expect(skewedAdv.uniformity.uniformityState).toBe('SIGNIFICANT_SKEW');
    expect(skewedAdv.uniformity.chiSquare).toBeGreaterThan(21.666);
    expect(skewedAdv.uniformity.repeatCount).toBe(39);
    expect(skewedAdv.uniformity.longestRepeatRun).toBe(40);
    expect(skewedAdv.deepStats[8].status).toBe('HOT');
    expect(skewedAdv.deepStats[8].ticksSinceLastSeen).toBe(0);
    expect(skewedAdv.deepStats[8].zScore).toBeGreaterThan(2);
    expect(skewedAdv.deepStats[0].ticksSinceLastSeen).toBeNull();
    expect(skewedAdv.deepStats[0].maxGap).toBe(40);

    // Pattern matcher rejects mixed tokens and handles parity mode
    expect(evaluateDigitSequencePattern(uniformSummary.points, 'E2', 5).valid).toBe(false);
    const patParity = evaluateDigitSequencePattern(uniformSummary.points, 'EO', 5);
    expect(patParity.valid).toBe(true);
    expect(patParity.mode).toBe('PARITY');
    expect(patParity.occurrences).toBeGreaterThan(0);

    // Breakeven win rate helper
    expect(computeBreakevenWinRatePct(10, 19.5)).toBeCloseTo(51.28, 2);
    expect(computeBreakevenWinRatePct(10, 0)).toBeNull();
  });

  it('parses safe Deriv Blockly XML bots and strictly rejects XXE DOCTYPE/ENTITY payloads and oversized XML', () => {
    const xxeDoctype = `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><xml><field name="SYMBOL_LIST">R_100</field></xml>`;
    const blocked = parseDerivXmlBot(xxeDoctype, 'evil.xml');
    expect(blocked.valid).toBe(false);
    expect(blocked.error).toMatch(/DOCTYPE|ENTITY|prohibited/i);

    const oversized = `<xml>${'a'.repeat(260 * 1024)}</xml>`;
    expect(parseDerivXmlBot(oversized, 'huge.xml').valid).toBe(false);

    const safeXml = `
      <xml>
        <block type="trade_definition">
          <field name="SYMBOL_LIST">1HZ100V</field>
          <field name="TYPE_LIST">DIGITUNDER</field>
          <field name="PREDICTION">8</field>
          <field name="DURATIONTYPE_LIST">t</field>
          <value name="DURATION"><shadow type="math_number"><field name="NUM">1</field></shadow></value>
          <value name="AMOUNT"><shadow type="math_number"><field name="NUM">2.5</field></shadow></value>
        </block>
        <block type="variables_get"><field name="VAR">martingale</field></block>
      </xml>
    `;
    const parsed = parseDerivXmlBot(safeXml, 'under_8_safe.xml');
    expect(parsed.valid).toBe(true);
    expect(parsed.symbol).toBe('1HZ100V');
    expect(parsed.contractType).toBe('DIGITUNDER');
    expect(parsed.barrier).toBe('8');
    expect(parsed.stake).toBe(2.5);
    expect(parsed.duration).toBe(1);
    expect(parsed.durationUnit).toBe('t');
    expect(parsed.martingaleDetected).toBe(true);
    expect(parsed.warnings.length).toBeGreaterThan(0);
  });

  it('validates single-object & array /accounts schemas cleanly and rejects invalid account_type values', () => {
    const single = DerivOptionsAccountsEnvelopeSchema.safeParse({
      data: { account_id: 'CR9911', account_type: 'real', balance: '250.5', currency: 'USD' },
    });
    expect(single.success).toBe(true);

    const array = DerivOptionsAccountsEnvelopeSchema.safeParse({
      data: [
        { account_id: 'VRTC1', account_type: 'demo', balance: 10000, currency: 'USD' },
        { account_id: 'CR2', account_type: 'real', balance: 400, currency: 'USD' },
      ],
    });
    expect(array.success).toBe(true);

    expect(() =>
      parseDerivOptionsAccountsPayload({
        data: { account_id: 'XX123', account_type: 'invalid_type', balance: 0, currency: 'USD' },
      })
    ).toThrow(/invalid account_type/i);

    const tags = parsePartnerClientTagsPayload({
      data: [
        { account_id: 'CR1', is_tagged: true },
        { account_id: 'VRTC2', tagged: false },
      ],
    });
    expect(tags).toEqual([
      { accountId: 'CR1', isTagged: true, rawStatus: null },
      { accountId: 'VRTC2', isTagged: false, rawStatus: null },
    ]);
  });

  it('handles rapid account-switch race cancellation cleanly in AccountBalanceSocketManager and close-race in PublicDerivSocketManager', async () => {
    // 1. AccountBalanceSocketManager rapid switch cancellation
    const createdUrls: string[] = [];
    const openedSockets: Array<{
      url: string;
      readyState: number;
      closed: boolean;
      sent: string[];
      onopen: (() => void) | null;
      onclose: (() => void) | null;
      onerror: (() => void) | null;
      onmessage: ((e: { data: string }) => void) | null;
      close: () => void;
      send: (d: string) => void;
    }> = [];

    let resolveAcc1!: (res: { wsUrl: string }) => void;
    const fetchOtpUrl = vi.fn((accountId: string) => {
      if (accountId === 'ACC_OLD') {
        return new Promise<{ wsUrl: string }>((r) => {
          resolveAcc1 = r;
        });
      }
      return Promise.resolve({ wsUrl: `wss://mock.derivws.test/ws?acc=${accountId}` });
    });

    const mgr = new AccountBalanceSocketManager({
      fetchOtpUrl,
      createWebSocket: (url) => {
        createdUrls.push(url);
        const sock = {
          url,
          readyState: 0,
          closed: false,
          sent: [] as string[],
          onopen: null as (() => void) | null,
          onclose: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onmessage: null as ((e: { data: string }) => void) | null,
          close() {
            sock.closed = true;
            sock.readyState = 3;
          },
          send(d: string) {
            sock.sent.push(d);
          },
        };
        openedSockets.push(sock);
        return sock as unknown as WebSocket;
      },
    });

    const snapshots: Array<{ accountId: string | null; balance: number | null; status: string }> = [];
    mgr.subscribe((s) => snapshots.push({ accountId: s.accountId, balance: s.balance, status: s.status }));

    // Start slow ACC_OLD, immediately switch to fast ACC_NEW
    const pOld = mgr.connectAccount('ACC_OLD');
    const pNew = mgr.connectAccount('ACC_NEW');
    await pNew;
    resolveAcc1({ wsUrl: 'wss://mock.derivws.test/ws?acc=ACC_OLD' });
    await pOld;

    // Only ACC_NEW socket should have been created; stale ACC_OLD OTP URL must be ignored
    expect(createdUrls).toEqual(['wss://mock.derivws.test/ws?acc=ACC_NEW']);
    const newSock = openedSockets[0];
    newSock.readyState = 1;
    newSock.onopen?.();
    expect(newSock.sent.some((m) => JSON.parse(m).balance === 1 && JSON.parse(m).subscribe === 1)).toBe(true);

    newSock.onmessage?.({
      data: JSON.stringify({ msg_type: 'balance', balance: { balance: 888.42, currency: 'USD' } }),
    });
    const lastSnap = snapshots[snapshots.length - 1];
    expect(lastSnap.accountId).toBe('ACC_NEW');
    expect(lastSnap.balance).toBe(888.42);
    expect(lastSnap.status).toBe('Live');
    mgr.disconnect();

    // 2. PublicDerivSocketManager close() -> connect() race handling
    const prevWs = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
    const instances: Array<{
      readyState: number;
      closeCalled: boolean;
      onopen: (() => void) | null;
      onclose: (() => void) | null;
      close: () => void;
    }> = [];
    class MockWebSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      readyState = 0;
      closeCalled = false;
      onopen: (() => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onmessage: (() => void) | null = null;
      constructor(_u: string) {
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
      manager.close();
      const second = manager.connect() as unknown as typeof instances[0];
      first.readyState = 1;
      first.onopen?.();
      expect(first.closeCalled).toBe(true);
      expect(second.closeCalled).toBe(false);
      second.readyState = 1;
      second.onopen?.();
      expect(manager.getState()).toBe('CONNECTED');
    } finally {
      if (prevWs === undefined) delete (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
      else (globalThis as { WebSocket?: typeof WebSocket }).WebSocket = prevWs;
    }
  });

  it('persists default watchlist groups on read and cleans up all user-scoped records on deleteUserData', () => {
    const user = store.upsertUser({
      id: 'usr_cleanup_1',
      derivSub: 'sub_cleanup',
      email: null,
      fullName: null,
      role: 'USER',
      status: 'ACTIVE',
      country: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const initialGroups = store.getWatchlistGroups(user.id);
    expect(initialGroups.length).toBeGreaterThan(0);
    expect(store.getWatchlistGroups(user.id)[0].id).toBe(initialGroups[0].id);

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
