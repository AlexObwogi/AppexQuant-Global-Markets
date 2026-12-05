import { createHash } from 'node:crypto';
import { getPrismaClient } from '../../lib/db/client.ts';
import type { RiskLimitConfig, TradeRecord } from '../../shared/types.ts';
import { store } from '../store/persistence.ts';

export class TradeSafetyError extends Error {
  constructor(message: string, public code: string) {
    super(message);
  }
}

function database() {
  const prisma = getPrismaClient();
  if (!prisma) throw new TradeSafetyError('Trade storage is unavailable; no order was sent.', 'TRADE_STORAGE_UNAVAILABLE');
  return prisma;
}

export function tradeReservationId(userId: string, key: string): string {
  return `trd_${createHash('sha256').update(JSON.stringify([userId, key])).digest('hex').slice(0, 60)}`;
}

export async function reserveTrade(trade: TradeRecord, limits: RiskLimitConfig, balance: number): Promise<void> {
  const prisma = database();
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${trade.userId}, 0))`;
    if (await tx.trade.findUnique({ where: { id: trade.id } })) {
      throw new TradeSafetyError('This order has already been submitted. Check trade history before placing another order.', 'DUPLICATE_ORDER');
    }
    const unsettled = await tx.trade.findMany({ where: { userId: trade.userId, status: { in: ['OPEN', 'UNCERTAIN'] } } });
    if (unsettled.some((t) => t.status === 'UNCERTAIN' || !t.contractId)) {
      throw new TradeSafetyError('A previous order or sale has an unresolved outcome. Check your Deriv account and resolve it before trading again.', 'TRADE_UNRESOLVED');
    }
    const dbLimits = await tx.riskLimit.findUnique({ where: { userId: trade.userId } });
    const maxConcurrent = Math.min(limits.maxConcurrentTrades, dbLimits?.maxConcurrentTrades ?? limits.maxConcurrentTrades);
    const maxExposure = Math.min(limits.maxOpenExposure, Number(dbLimits?.maxOpenExposure ?? limits.maxOpenExposure));
    const maxStake = Math.min(limits.maxStakePerTrade, Number(dbLimits?.maxStakePerTrade ?? limits.maxStakePerTrade));
    const exposure = unsettled.reduce((sum, item) => sum + Number(item.stake), 0);
    const maximumBuyPrice = trade.stake * 1.01;
    if (limits.emergencyStopActive || dbLimits?.emergencyStopActive || !Number.isFinite(balance) || maximumBuyPrice > maxStake || maximumBuyPrice > balance || unsettled.length >= maxConcurrent || exposure + maximumBuyPrice > maxExposure) {
      throw new TradeSafetyError('The latest durable risk limits do not permit this order.', 'TRADE_RISK_BLOCKED');
    }
    if (trade.executionSource === 'AUTOMATED' && trade.accountMode === 'real' && (!limits.realAutomationEnabled || (dbLimits && !dbLimits.realAutomationEnabled))) {
      throw new TradeSafetyError('Real-account automation is locked.', 'TRADE_RISK_BLOCKED');
    }
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const recent = await tx.trade.findMany({ where: { userId: trade.userId, openedAt: { gte: today } }, orderBy: { openedAt: 'desc' } });
    const dailyLoss = recent.reduce((sum, item) => sum + Math.max(0, -Number(item.profit)), 0);
    const net = recent.reduce((sum, item) => sum + Number(item.profit), 0);
    if (dailyLoss >= Math.min(limits.maxDailyLoss, Number(dbLimits?.maxDailyLoss ?? limits.maxDailyLoss)) || (net < 0 && balance > 0 && (-net / (balance - net)) * 100 >= Math.min(limits.maxDrawdownPct, Number(dbLimits?.maxDrawdownPct ?? limits.maxDrawdownPct)))) {
      throw new TradeSafetyError('The latest durable loss limits do not permit this order.', 'TRADE_RISK_BLOCKED');
    }
    const maxLosses = Math.min(limits.maxConsecutiveLosses, dbLimits?.maxConsecutiveLoss ?? limits.maxConsecutiveLosses);
    const lastResults = await tx.trade.findMany({ where: { userId: trade.userId, status: { in: ['WON', 'LOST'] } }, orderBy: { openedAt: 'desc' }, take: Math.max(1, maxLosses) });
    let losses = 0;
    for (const result of lastResults) {
      if (result.status === 'WON') break;
      losses += 1;
    }
    if (losses >= maxLosses) throw new TradeSafetyError('The durable consecutive loss limit has been reached.', 'TRADE_RISK_BLOCKED');
    if (trade.botId) {
      const bot = await tx.bot.findFirst({ where: { id: trade.botId, userId: trade.userId } });
      const maxTrades = bot && typeof bot.config === 'object' && bot.config && !Array.isArray(bot.config) ? Number(bot.config.maxTradesPerSession) : NaN;
      if (!bot || bot.state !== 'RUNNING' || (Number.isFinite(maxTrades) && bot.tradesCount >= maxTrades) || bot.consecutiveLosses >= Math.min(limits.maxConsecutiveLosses, dbLimits?.maxConsecutiveLoss ?? limits.maxConsecutiveLosses)) {
        throw new TradeSafetyError('The bot is not running or has reached its loss limit.', 'TRADE_RISK_BLOCKED');
      }
      const latest = await tx.trade.findFirst({ where: { userId: trade.userId, executionSource: 'AUTOMATED' }, orderBy: { openedAt: 'desc' } });
      if (latest && Date.now() - latest.openedAt.getTime() < Math.max(limits.cooldownSeconds, dbLimits?.cooldownSeconds ?? limits.cooldownSeconds) * 1000) {
        throw new TradeSafetyError('Automation cooldown is active.', 'TRADE_RISK_BLOCKED');
      }
    }
    await tx.trade.create({ data: {
      id: trade.id, userId: trade.userId, botId: trade.botId ?? null, accountLoginId: trade.accountLoginId,
      accountMode: trade.accountMode, symbol: trade.symbol, contractType: trade.contractType,
      stake: trade.stake, payout: 0, profit: 0, status: 'UNCERTAIN', executionSource: trade.executionSource,
      openedAt: new Date(trade.openedAt),
    } });
  });
  store.cacheTrade(trade);
}

export async function confirmTrade(trade: TradeRecord): Promise<void> {
  const prisma = database();
  const bot = await prisma.$transaction(async (tx) => {
    const updated = await tx.trade.updateMany({ where: { id: trade.id, userId: trade.userId, status: 'UNCERTAIN', contractId: null }, data: {
      contractId: trade.contractId, transactionRef: trade.transactionRef, stake: trade.stake, payout: trade.payout,
      entrySpot: trade.entrySpot, status: 'OPEN',
    } });
    if (updated.count !== 1) throw new TradeSafetyError('Order confirmation could not be recorded; check your Deriv account.', 'TRADE_UNRESOLVED');
    if (!trade.botId) return null;
    return tx.bot.update({ where: { id: trade.botId, userId: trade.userId }, data: { tradesCount: { increment: 1 }, lastExecutionAt: new Date(trade.openedAt) } });
  });
  store.cacheTrade(trade);
  if (bot) store.cacheBotStats(trade.userId, bot);
}

export async function claimSale(trade: TradeRecord): Promise<void> {
  const updated = await database().trade.updateMany({ where: { id: trade.id, userId: trade.userId, status: 'OPEN', contractId: trade.contractId }, data: { status: 'UNCERTAIN' } });
  if (updated.count !== 1) throw new TradeSafetyError('This position is already closing or settled. Check trade history.', 'TRADE_UNRESOLVED');
  store.cacheTrade({ ...trade, status: 'UNCERTAIN' });
}

export async function settleTrade(trade: TradeRecord): Promise<boolean> {
  const prisma = database();
  const result = await prisma.$transaction(async (tx) => {
    const claimed = await tx.trade.updateMany({ where: { id: trade.id, userId: trade.userId, status: { in: ['OPEN', 'UNCERTAIN'] }, contractId: trade.contractId }, data: {
      status: trade.status, payout: trade.payout, profit: trade.profit, exitSpot: trade.exitSpot ?? null, settledAt: trade.settledAt ? new Date(trade.settledAt) : null,
    } });
    if (!claimed.count) return { settled: false, bot: null };
    if (!trade.botId) return { settled: true, bot: null };
    const isWin = trade.status === 'WON' || trade.profit > 0;
    const bot = await tx.bot.update({ where: { id: trade.botId, userId: trade.userId }, data: {
      winsCount: { increment: isWin ? 1 : 0 }, lossesCount: { increment: isWin ? 0 : 1 },
      consecutiveLosses: isWin ? 0 : { increment: 1 }, realizedPnl: { increment: trade.profit },
    } });
    return { settled: true, bot };
  });
  if (!result.settled) return false;
  store.cacheTrade(trade);
  if (result.bot) store.cacheBotStats(trade.userId, result.bot);
  return true;
}
