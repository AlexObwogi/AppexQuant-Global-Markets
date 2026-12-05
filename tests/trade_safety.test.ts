import { afterEach, describe, expect, it, vi } from 'vitest';
import * as dbClient from '../src/lib/db/client.ts';
import { store } from '../src/server/store/persistence.ts';
import { claimSale, confirmTrade, reserveTrade, settleTrade, tradeReservationId } from '../src/server/services/tradeSafety.ts';
import type { TradeRecord, RiskLimitConfig } from '../src/shared/types.ts';

const limits: RiskLimitConfig = {
  userId: 'user', maxStakePerTrade: 25, maxDailyLoss: 100, maxDrawdownPct: 10,
  maxOpenExposure: 150, maxConcurrentTrades: 3, maxConsecutiveLosses: 4,
  cooldownSeconds: 60, scheduleStartUtc: 0, scheduleEndUtc: 23,
  realAutomationEnabled: false, emergencyStopActive: false, updatedAt: new Date().toISOString(),
};
const pending: TradeRecord = {
  id: tradeReservationId('user', 'order-key'), userId: 'user', accountLoginId: 'demo', accountMode: 'demo',
  symbol: 'R_100', contractType: 'CALL', stake: 10, payout: 0, profit: 0,
  status: 'UNCERTAIN', executionSource: 'MANUAL', openedAt: new Date().toISOString(),
};

afterEach(() => vi.restoreAllMocks());

describe('durable trade safety', () => {
  it('fails closed without a database before updating memory', async () => {
    vi.spyOn(dbClient, 'getPrismaClient').mockReturnValue(null);
    const cache = vi.spyOn(store, 'cacheTrade');
    await expect(reserveTrade(pending, limits, 500)).rejects.toMatchObject({ code: 'TRADE_STORAGE_UNAVAILABLE' });
    expect(cache).not.toHaveBeenCalled();
  });

  it('uses stable user-scoped IDs and rejects duplicate and unresolved reservations', async () => {
    expect(tradeReservationId('user', 'order-key')).toBe(pending.id);
    expect(tradeReservationId('other', 'order-key')).not.toBe(pending.id);
    const findUnique = vi.fn().mockResolvedValueOnce({ id: pending.id }).mockResolvedValue(null);
    const findMany = vi.fn().mockResolvedValue([{ status: 'UNCERTAIN', contractId: null, stake: 10 }]);
    const create = vi.fn();
    const tx = { $queryRaw: vi.fn(), trade: { findUnique, findMany, create } };
    vi.spyOn(dbClient, 'getPrismaClient').mockReturnValue({ $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) } as never);
    await expect(reserveTrade(pending, limits, 500)).rejects.toMatchObject({ code: 'DUPLICATE_ORDER' });
    await expect(reserveTrade({ ...pending, id: 'new-order' }, limits, 500)).rejects.toMatchObject({ code: 'TRADE_UNRESOLVED' });
    expect(create).not.toHaveBeenCalled();
  });

  it('reserves durably before populating the runtime cache', async () => {
    const events: string[] = [];
    const tx = {
      $queryRaw: vi.fn(),
      trade: {
        findUnique: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockImplementation(async () => { events.push('persist'); }),
      },
      riskLimit: { findUnique: vi.fn().mockResolvedValue(null) },
    };
    vi.spyOn(dbClient, 'getPrismaClient').mockReturnValue({ $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => { const result = await fn(tx); events.push('commit'); return result; } } as never);
    vi.spyOn(store, 'cacheTrade').mockImplementation((trade) => { events.push('cache'); return trade; });
    await reserveTrade(pending, limits, 500);
    expect(events).toEqual(['persist', 'commit', 'cache']);
    expect(tx.trade.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'UNCERTAIN', id: pending.id }) }));
  });

  it('does not cache a broker confirmation if the durable update fails', async () => {
    const tx = { trade: { updateMany: vi.fn().mockRejectedValue(new Error('db down')) } };
    vi.spyOn(dbClient, 'getPrismaClient').mockReturnValue({ $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) } as never);
    const cache = vi.spyOn(store, 'cacheTrade');
    await expect(confirmTrade({ ...pending, status: 'OPEN', contractId: '123' })).rejects.toThrow('db down');
    expect(cache).not.toHaveBeenCalled();
  });

  it('claims sales once and refuses a competing sale', async () => {
    const updateMany = vi.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    vi.spyOn(dbClient, 'getPrismaClient').mockReturnValue({ trade: { updateMany } } as never);
    vi.spyOn(store, 'cacheTrade').mockImplementation((trade) => trade);
    const trade: TradeRecord = { ...pending, status: 'OPEN', contractId: '123' };
    await claimSale(trade);
    await expect(claimSale(trade)).rejects.toMatchObject({ code: 'TRADE_UNRESOLVED' });
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ status: 'OPEN', userId: 'user' }) }));
  });

  it('does not update the cache when the bot statistics transaction fails', async () => {
    const tx = { trade: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) }, bot: { update: vi.fn().mockRejectedValue(new Error('transaction failed')) } };
    vi.spyOn(dbClient, 'getPrismaClient').mockReturnValue({ $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) } as never);
    const cache = vi.spyOn(store, 'cacheTrade');
    await expect(settleTrade({ ...pending, botId: 'bot', contractId: '123', status: 'LOST', profit: -10, settledAt: new Date().toISOString() })).rejects.toThrow('transaction failed');
    expect(cache).not.toHaveBeenCalled();
  });

  it('settles and increments bot statistics only once across duplicate attempts', async () => {
    const updateMany = vi.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    const botUpdate = vi.fn().mockResolvedValue({ id: 'bot', tradesCount: 1, winsCount: 1, lossesCount: 0, consecutiveLosses: 0, realizedPnl: 9, lastExecutionAt: null });
    const tx = { trade: { updateMany }, bot: { update: botUpdate } };
    vi.spyOn(dbClient, 'getPrismaClient').mockReturnValue({ $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) } as never);
    vi.spyOn(store, 'cacheTrade').mockImplementation((trade) => trade);
    vi.spyOn(store, 'cacheBotStats').mockImplementation(() => {});
    const settled: TradeRecord = { ...pending, botId: 'bot', contractId: '123', status: 'WON', payout: 19, profit: 9, settledAt: new Date().toISOString() };
    await expect(settleTrade(settled)).resolves.toBe(true);
    await expect(settleTrade(settled)).resolves.toBe(false);
    expect(botUpdate).toHaveBeenCalledTimes(1);
    expect(botUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ winsCount: { increment: 1 }, realizedPnl: { increment: 9 } }) }));
  });
});
