import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as dbClient from '../src/lib/db/client.ts';
import { claimSale, confirmTrade, reserveTrade, settleTrade, tradeReservationId } from '../src/server/services/tradeSafety.ts';
import { store } from '../src/server/store/persistence.ts';
import type { RiskLimitConfig, TradeRecord } from '../src/shared/types.ts';

// Opt in with a dedicated, pre-initialized PostgreSQL database whose name ends in _test.
const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim();
const describePostgres = testDatabaseUrl ? describe : describe.skip;
const concurrency = 6;

const limits: RiskLimitConfig = {
  userId: 'test', maxStakePerTrade: 25, maxDailyLoss: 100, maxDrawdownPct: 10,
  maxOpenExposure: 150, maxConcurrentTrades: 3, maxConsecutiveLosses: 4,
  cooldownSeconds: 60, scheduleStartUtc: 0, scheduleEndUtc: 23,
  realAutomationEnabled: false, emergencyStopActive: false, updatedAt: new Date().toISOString(),
};

function pendingTrade(userId: string, key: string, botId?: string): TradeRecord {
  return {
    id: tradeReservationId(userId, key), userId, botId, accountLoginId: 'demo', accountMode: 'demo',
    symbol: 'R_100', contractType: 'CALL', stake: 10, payout: 0, profit: 0,
    status: 'UNCERTAIN', executionSource: 'MANUAL', openedAt: new Date().toISOString(),
  };
}

function expectSingleSuccess(results: PromiseSettledResult<unknown>[], errorCode: string) {
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
  expect(failures).toHaveLength(concurrency - 1);
  for (const failure of failures) expect(failure.reason).toMatchObject({ code: errorCode });
}

describePostgres('trade safety with PostgreSQL concurrency', () => {
  let prisma: PrismaClient;
  let userId: string;

  beforeAll(async () => {
    const testUrl = new URL(testDatabaseUrl!);
    if (!['postgres:', 'postgresql:'].includes(testUrl.protocol) || !decodeURIComponent(testUrl.pathname.slice(1)).endsWith('_test')) {
      throw new Error('TEST_DATABASE_URL must point to a dedicated PostgreSQL database whose name ends in _test.');
    }
    if (process.env.DATABASE_URL) {
      const appUrl = new URL(process.env.DATABASE_URL);
      if (testUrl.hostname === appUrl.hostname && (testUrl.port || '5432') === (appUrl.port || '5432') && testUrl.pathname === appUrl.pathname) {
        throw new Error('TEST_DATABASE_URL must not point to the application database.');
      }
    }
    prisma = new PrismaClient({ datasources: { db: { url: testDatabaseUrl } } });
    await prisma.$connect();
    vi.spyOn(dbClient, 'getPrismaClient').mockReturnValue(prisma);
    vi.spyOn(store, 'cacheTrade').mockImplementation((trade) => trade);
    vi.spyOn(store, 'cacheBotStats').mockImplementation(() => {});
  });

  beforeEach(async () => {
    userId = `test_${randomUUID()}`;
    await prisma.profile.create({ data: { id: userId, status: 'ACTIVE' } });
  });

  afterEach(async () => {
    if (!prisma || !userId) return;
    await prisma.trade.deleteMany({ where: { userId } });
    await prisma.profile.deleteMany({ where: { id: userId } });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await prisma?.$disconnect();
  });

  it('reserves a duplicate order only once', async () => {
    const trade = pendingTrade(userId, 'same-key');
    const results = await Promise.allSettled(Array.from({ length: concurrency }, () => reserveTrade(trade, limits, 500)));
    expectSingleSuccess(results, 'DUPLICATE_ORDER');
    expect(await prisma.trade.count({ where: { userId } })).toBe(1);
  });

  it('serializes different orders and blocks them behind an unresolved order', async () => {
    const trades = Array.from({ length: concurrency }, (_, index) => pendingTrade(userId, `key-${index}`));
    const results = await Promise.allSettled(trades.map((trade) => reserveTrade(trade, limits, 500)));
    expectSingleSuccess(results, 'TRADE_UNRESOLVED');
    expect(await prisma.trade.count({ where: { userId, status: 'UNCERTAIN' } })).toBe(1);
  });

  it('confirms and claims a sale only once under concurrency', async () => {
    const botId = `bot_${randomUUID()}`;
    await prisma.bot.create({ data: { id: botId, userId, name: 'Test bot', symbol: 'R_100', accountLoginId: 'demo', stake: 10, state: 'RUNNING', config: {} } });
    const pending = pendingTrade(userId, 'order', botId);
    await reserveTrade(pending, limits, 500);
    const open: TradeRecord = { ...pending, contractId: 'contract-1', status: 'OPEN', payout: 19 };
    expectSingleSuccess(await Promise.allSettled(Array.from({ length: concurrency }, () => confirmTrade(open))), 'TRADE_UNRESOLVED');
    expect((await prisma.bot.findUniqueOrThrow({ where: { id: botId } })).tradesCount).toBe(1);
    expectSingleSuccess(await Promise.allSettled(Array.from({ length: concurrency }, () => claimSale(open))), 'TRADE_UNRESOLVED');
    expect((await prisma.trade.findUniqueOrThrow({ where: { id: open.id } })).status).toBe('UNCERTAIN');
  });

  it('settles concurrent duplicate results and updates bot statistics only once', async () => {
    const botId = `bot_${randomUUID()}`;
    await prisma.bot.create({ data: { id: botId, userId, name: 'Test bot', symbol: 'R_100', accountLoginId: 'demo', stake: 10, state: 'RUNNING', config: {} } });
    const pending = pendingTrade(userId, 'order', botId);
    await reserveTrade(pending, limits, 500);
    const open: TradeRecord = { ...pending, contractId: 'contract-1', status: 'OPEN', payout: 19 };
    await confirmTrade(open);
    const settled: TradeRecord = { ...open, status: 'WON', profit: 9, settledAt: new Date().toISOString() };
    const results = await Promise.all(Array.from({ length: concurrency }, () => settleTrade(settled)));
    expect(results.filter(Boolean)).toHaveLength(1);
    const bot = await prisma.bot.findUniqueOrThrow({ where: { id: botId } });
    expect(bot.winsCount).toBe(1);
    expect(bot.lossesCount).toBe(0);
    expect(Number(bot.realizedPnl)).toBe(9);
    expect((await prisma.trade.findUniqueOrThrow({ where: { id: open.id } })).status).toBe('WON');
  });

  it('rolls back settlement if the bot statistics update fails', async () => {
    const trade = pendingTrade(userId, 'order', `missing_${randomUUID()}`);
    await prisma.trade.create({ data: {
      id: trade.id, userId, botId: trade.botId, accountLoginId: trade.accountLoginId, accountMode: trade.accountMode,
      symbol: trade.symbol, contractType: trade.contractType, contractId: 'contract-2', stake: 10,
      payout: 19, profit: 0, status: 'OPEN', executionSource: 'MANUAL', openedAt: new Date(trade.openedAt),
    } });
    await expect(settleTrade({ ...trade, contractId: 'contract-2', status: 'WON', payout: 19, profit: 9, settledAt: new Date().toISOString() })).rejects.toThrow();
    const persisted = await prisma.trade.findUniqueOrThrow({ where: { id: trade.id } });
    expect(persisted.status).toBe('OPEN');
    expect(Number(persisted.profit)).toBe(0);
  });

  it('enforces durable risk limits before creating an order', async () => {
    await prisma.riskLimit.create({ data: { userId, maxStakePerTrade: 5 } });
    await expect(reserveTrade(pendingTrade(userId, 'order'), limits, 500)).rejects.toMatchObject({ code: 'TRADE_RISK_BLOCKED' });
    expect(await prisma.trade.count({ where: { userId } })).toBe(0);
  });
});
