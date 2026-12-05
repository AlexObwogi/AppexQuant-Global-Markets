import { derivGateway } from '../deriv/gateway.ts';
import { invalidateDerivBalanceCache } from '../deriv/balanceCache.ts';
import { getSafeDerivConnection, syncDerivConnectionAccounts } from '../deriv/oauth.ts';
import { logger } from '../services/logger.ts';
import { store } from '../store/persistence.ts';

let settlingInFlight = false;

export async function settleOpenTradesOnce(): Promise<number> {
  if (settlingInFlight) return 0;
  settlingInFlight = true;
  let settledCount = 0;

  try {
    const openTrades = store.listTrades().filter((t) => t.status === 'OPEN' && Boolean(t.contractId));
    if (openTrades.length === 0) return 0;

    const groups = new Map<string, typeof openTrades>();
    for (const trade of openTrades) {
      const conn = getSafeDerivConnection(trade.userId);
      if (!conn.connected) continue;
      const key = `${trade.userId}::${trade.accountLoginId}`;
      const list = groups.get(key) || [];
      list.push(trade);
      groups.set(key, list);
    }

    const syncedUsers = new Set<string>();

    for (const groupTrades of groups.values()) {
      const sample = groupTrades[0];
      const contractIds = groupTrades.map((t) => t.contractId!).filter(Boolean);
      let snapshots: Awaited<ReturnType<typeof derivGateway.checkOpenContracts>>;
      try {
        snapshots = await derivGateway.checkOpenContracts({
          userId: sample.userId,
          accountLoginId: sample.accountLoginId,
          contractIds,
        });
      } catch (err: unknown) {
        logger.warn('Open trade settlement check failed', {
          userId: sample.userId,
          accountLoginId: sample.accountLoginId,
          error: err instanceof Error ? err.message : 'Unknown settlement check error',
        });
        continue;
      }

      for (const trade of groupTrades) {
        const poc = trade.contractId ? snapshots[trade.contractId] : undefined;
        if (!poc || !poc.isSold) continue;

        let finalStatus: 'WON' | 'LOST' | 'SOLD';
        if (poc.status === 'won') finalStatus = 'WON';
        else if (poc.status === 'lost') finalStatus = 'LOST';
        else if (poc.status === 'sold') finalStatus = 'SOLD';
        else {
          const inferredProfit = poc.profit ?? ((poc.sellPrice ?? 0) - trade.stake);
          finalStatus = inferredProfit > 0 ? 'WON' : 'LOST';
        }

        const finalPayout =
          poc.sellPrice !== undefined && Number.isFinite(poc.sellPrice)
            ? Number(poc.sellPrice.toFixed(2))
            : finalStatus === 'WON'
              ? Number((poc.payout ?? trade.payout).toFixed(2))
              : 0;
        const finalProfit =
          poc.profit !== undefined && Number.isFinite(poc.profit)
            ? Number(poc.profit.toFixed(2))
            : Number((finalPayout - trade.stake).toFixed(2));

        const updatedTrade = store.saveTrade({
          ...trade,
          status: finalStatus,
          payout: finalPayout,
          profit: finalProfit,
          exitSpot: poc.exitSpot ?? poc.currentSpot ?? trade.exitSpot,
          settledAt: new Date().toISOString(),
        });

        if (trade.botId) {
          const bot = store.getBot(trade.userId, trade.botId);
          if (bot) {
            const isWin = finalStatus === 'WON' || finalProfit > 0;
            store.saveBot({
              ...bot,
              winsCount: bot.winsCount + (isWin ? 1 : 0),
              lossesCount: bot.lossesCount + (isWin ? 0 : 1),
              consecutiveLosses: isWin ? 0 : bot.consecutiveLosses + 1,
              realizedPnl: Number((bot.realizedPnl + finalProfit).toFixed(2)),
              updatedAt: new Date().toISOString(),
            });
          }
        }

        store.addNotification(
          trade.userId,
          'TRADE_SETTLEMENT',
          `Contract Settled (${finalStatus})`,
          `${trade.symbol} ${trade.contractType} closed with ${finalProfit >= 0 ? '+' : ''}${finalProfit.toFixed(2)} PnL on ${trade.accountLoginId}.`
        );
        store.addAuditLog({
          userId: trade.userId,
          actorId: 'system_settler',
          action: 'TRADE_SETTLED',
          resourceType: 'trade',
          resourceId: updatedTrade.id,
          metadata: {
            symbol: updatedTrade.symbol,
            status: updatedTrade.status,
            profit: updatedTrade.profit,
            accountMode: updatedTrade.accountMode,
          },
        });

        settledCount += 1;
        syncedUsers.add(trade.userId);
      }
    }

    for (const userId of syncedUsers) {
      invalidateDerivBalanceCache(userId);
      syncDerivConnectionAccounts(userId).catch(() => {});
    }

    return settledCount;
  } finally {
    settlingInFlight = false;
  }
}

class TradeSettlerWorker {
  private timer: ReturnType<typeof setInterval> | null = null;

  public startLoop(intervalMs = 8000): void {
    if (this.timer || process.env.VITEST || process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => {
      settleOpenTradesOnce().catch(() => {});
    }, intervalMs);
  }

  public stopLoop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

export const tradeSettler = new TradeSettlerWorker();
