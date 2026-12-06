import type { TradeRecord } from '../../shared/types.ts';
import { settleTradeInPrisma } from '../../lib/db/prismaRepo.ts';
import { invalidateDerivBalanceCache } from '../deriv/balanceCache.ts';
import { derivGateway } from '../deriv/gateway.ts';
import { getSafeDerivConnection, syncDerivConnectionAccounts } from '../deriv/oauth.ts';
import { logger } from '../services/logger.ts';
import { store } from '../store/persistence.ts';

const SETTLEMENT_POLL_CONCURRENCY_CAP = 5;
const PRE_EXPIRY_LEEWAY_MS = 2_000;
const STUCK_OPEN_TIMEOUT_MS = 5 * 60_000;
const UNCERTAIN_RECONCILE_INTERVAL_MS = 5 * 60_000;

let settlingInFlight = false;
let lastUncertainReconcileAt = 0;

const tradePollBackoff = new Map<string, { attempts: number; nextPollAt: number }>();

export function resetSettlerTrackingForTests(): void {
  tradePollBackoff.clear();
  lastUncertainReconcileAt = 0;
}

async function runWithConcurrencyLimit<T>(
  limit: number,
  tasks: Array<() => Promise<T>>
): Promise<T[]> {
  if (tasks.length === 0) return [];
  const results = new Array<T>(tasks.length);
  let cursor = 0;

  async function worker() {
    while (cursor < tasks.length) {
      const idx = cursor++;
      results[idx] = await tasks[idx]();
    }
  }

  const workers = Array.from({ length: Math.min(limit, tasks.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

function getEffectiveExpiryMs(trade: TradeRecord): number {
  if (trade.expiresAt) {
    const expMs = new Date(trade.expiresAt).getTime();
    if (Number.isFinite(expMs)) return expMs;
  }
  const openedMs = new Date(trade.openedAt).getTime();
  return Number.isFinite(openedMs) ? openedMs : Date.now();
}

async function finalizeResolvedTrade(params: {
  trade: TradeRecord;
  expectedStatuses: TradeRecord['status'][];
  finalStatus: 'WON' | 'LOST' | 'SOLD';
  finalPayout: number;
  finalProfit: number;
  exitSpot?: number;
  settledAt?: string;
  actorId: string;
  auditAction: string;
}): Promise<boolean> {
  const settledAt = params.settledAt || new Date().toISOString();
  const updated = store.transitionTradeStatusAtomic(params.trade.id, params.expectedStatuses, (current) => ({
    ...current,
    status: params.finalStatus,
    payout: params.finalPayout,
    profit: params.finalProfit,
    markupEstimate:
      params.finalProfit === 0 && params.finalPayout === current.stake && current.accountMode === 'real'
        ? 0
        : current.markupEstimate,
    exitSpot: params.exitSpot ?? current.exitSpot,
    settledAt,
  }));
  if (!updated) return false;

  const dbUpdated = await settleTradeInPrisma(updated, params.expectedStatuses);
  if (!dbUpdated) {
    logger.warn('Skipped duplicate trade settlement side effects after DB CAS mismatch', {
      tradeId: updated.id,
      status: params.finalStatus,
    });
    return false;
  }

  tradePollBackoff.delete(updated.id);

  if (updated.botId) {
    store.updateBotFromSettlement(updated.userId, updated.botId, params.finalStatus, params.finalProfit);
  }

  store.addNotification(
    updated.userId,
    'TRADE_SETTLEMENT',
    `Contract Settled (${params.finalStatus})`,
    `${updated.symbol} ${updated.contractType} closed with ${params.finalProfit >= 0 ? '+' : ''}${params.finalProfit.toFixed(2)} PnL on ${updated.accountLoginId}.`
  );
  store.addAuditLog({
    userId: updated.userId,
    actorId: params.actorId,
    action: params.auditAction,
    resourceType: 'trade',
    resourceId: updated.id,
    metadata: {
      symbol: updated.symbol,
      status: updated.status,
      profit: updated.profit,
      accountMode: updated.accountMode,
    },
  });

  return true;
}

export async function reconcileUncertainTradesOnce(options?: { force?: boolean }): Promise<number> {
  const now = Date.now();
  if (!options?.force && now - lastUncertainReconcileAt < UNCERTAIN_RECONCILE_INTERVAL_MS) {
    return 0;
  }

  const uncertainTrades = store.listTrades().filter((t) => t.status === 'UNCERTAIN' && Boolean(t.contractId));
  lastUncertainReconcileAt = now;
  if (uncertainTrades.length === 0) return 0;

  const groups = new Map<string, TradeRecord[]>();
  for (const trade of uncertainTrades) {
    const conn = getSafeDerivConnection(trade.userId);
    if (!conn.connected) continue;
    const key = `${trade.userId}::${trade.accountLoginId}`;
    const list = groups.get(key) || [];
    list.push(trade);
    groups.set(key, list);
  }

  let reconciledCount = 0;
  const syncedUsers = new Set<string>();

  const tasks = Array.from(groups.values()).map((groupTrades) => async () => {
    const sample = groupTrades[0];
    const contractIds = groupTrades.map((t) => t.contractId!).filter(Boolean);
    const oldestOpenedMs = groupTrades.reduce(
      (min, t) => Math.min(min, new Date(t.openedAt).getTime() || now),
      now
    );

    let resolvedMap: Awaited<ReturnType<typeof derivGateway.reconcileContractsViaProfitTableOrStatement>>;
    try {
      resolvedMap = await derivGateway.reconcileContractsViaProfitTableOrStatement({
        userId: sample.userId,
        accountLoginId: sample.accountLoginId,
        contractIds,
        dateFromEpoch: Math.max(0, Math.floor((oldestOpenedMs - 10 * 60_000) / 1000)),
      });
    } catch (err: unknown) {
      logger.warn('Slow reconciliation check for UNCERTAIN trades failed', {
        userId: sample.userId,
        accountLoginId: sample.accountLoginId,
        error: err instanceof Error ? err.message : 'Unknown reconciliation error',
      });
      return;
    }

    for (const trade of groupTrades) {
      const rec = trade.contractId ? resolvedMap[trade.contractId] : undefined;
      if (!rec) continue;
      const didResolve = await finalizeResolvedTrade({
        trade,
        expectedStatuses: ['UNCERTAIN'],
        finalStatus: rec.status,
        finalPayout: rec.payout,
        finalProfit: rec.profit,
        settledAt: rec.settledAt,
        actorId: 'system_reconciler',
        auditAction: 'TRADE_RECONCILED',
      });
      if (didResolve) {
        reconciledCount += 1;
        syncedUsers.add(trade.userId);
      }
    }
  });

  await runWithConcurrencyLimit(SETTLEMENT_POLL_CONCURRENCY_CAP, tasks);

  for (const userId of syncedUsers) {
    invalidateDerivBalanceCache(userId);
    syncDerivConnectionAccounts(userId).catch(() => {});
  }

  return reconciledCount;
}

export async function settleOpenTradesOnce(): Promise<number> {
  if (settlingInFlight) return 0;
  settlingInFlight = true;
  let settledCount = 0;

  try {
    const now = Date.now();
    const openTrades = store.listTrades().filter((t) => t.status === 'OPEN' && Boolean(t.contractId));
    const groups = new Map<string, TradeRecord[]>();

    for (const trade of openTrades) {
      const expiresMs = getEffectiveExpiryMs(trade);

      // Mark contracts stuck open > 5 minutes past expiry as UNCERTAIN so we stop aggressive polling
      if (now > expiresMs + STUCK_OPEN_TIMEOUT_MS) {
        const marked = store.transitionTradeStatusAtomic(trade.id, ['OPEN'], (current) => ({
          ...current,
          status: 'UNCERTAIN',
        }));
        if (marked) {
          const dbMarked = await settleTradeInPrisma(marked, ['OPEN']);
          tradePollBackoff.delete(trade.id);
          if (dbMarked) {
            store.addNotification(
              trade.userId,
              'TRADE_SETTLEMENT',
              'Contract Status Pending Verification',
              `${trade.symbol} ${trade.contractType} exceeded expected expiry without final confirmation and was queued for ledger reconciliation.`
            );
            store.addAuditLog({
              userId: trade.userId,
              actorId: 'system_settler',
              action: 'TRADE_MARKED_UNCERTAIN',
              resourceType: 'trade',
              resourceId: trade.id,
              metadata: {
                symbol: trade.symbol,
                expiresAt: trade.expiresAt || trade.openedAt,
              },
            });
          }
        }
        continue;
      }

      // Skip checking contracts before (expiresAt - 2s)
      if (trade.expiresAt && now < expiresMs - PRE_EXPIRY_LEEWAY_MS) {
        continue;
      }

      // Respect per-trade exponential backoff + jitter
      const backoff = tradePollBackoff.get(trade.id);
      if (backoff && now < backoff.nextPollAt) {
        continue;
      }

      const conn = getSafeDerivConnection(trade.userId);
      if (!conn.connected) continue;
      const key = `${trade.userId}::${trade.accountLoginId}`;
      const list = groups.get(key) || [];
      list.push(trade);
      groups.set(key, list);
    }

    const syncedUsers = new Set<string>();

    const pollTasks = Array.from(groups.values()).map((groupTrades) => async () => {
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
        for (const t of groupTrades) {
          const prev = tradePollBackoff.get(t.id);
          const attempts = (prev?.attempts ?? 0) + 1;
          const waitMs = Math.min(30_000, 2500 * Math.pow(1.6, attempts)) + Math.floor(Math.random() * 600);
          tradePollBackoff.set(t.id, { attempts, nextPollAt: Date.now() + waitMs });
        }
        return;
      }

      for (const trade of groupTrades) {
        const poc = trade.contractId ? snapshots[trade.contractId] : undefined;
        if (!poc || !poc.isSold) {
          const prev = tradePollBackoff.get(trade.id);
          const attempts = (prev?.attempts ?? 0) + 1;
          const waitMs = Math.min(30_000, 2500 * Math.pow(1.6, attempts)) + Math.floor(Math.random() * 600);
          tradePollBackoff.set(trade.id, { attempts, nextPollAt: Date.now() + waitMs });
          continue;
        }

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

        const didSettle = await finalizeResolvedTrade({
          trade,
          expectedStatuses: ['OPEN', 'UNCERTAIN'],
          finalStatus,
          finalPayout,
          finalProfit,
          exitSpot: poc.exitSpot ?? poc.currentSpot ?? trade.exitSpot,
          actorId: 'system_settler',
          auditAction: 'TRADE_SETTLED',
        });
        if (didSettle) {
          settledCount += 1;
          syncedUsers.add(trade.userId);
        }
      }
    });

    await runWithConcurrencyLimit(SETTLEMENT_POLL_CONCURRENCY_CAP, pollTasks);

    for (const userId of syncedUsers) {
      invalidateDerivBalanceCache(userId);
      syncDerivConnectionAccounts(userId).catch(() => {});
    }

    const reconciled = await reconcileUncertainTradesOnce({ force: false });
    return settledCount + reconciled;
  } finally {
    settlingInFlight = false;
  }
}

class TradeSettlerWorker {
  private timer: ReturnType<typeof setInterval> | null = null;

  public startLoop(intervalMs = 2500): void {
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
