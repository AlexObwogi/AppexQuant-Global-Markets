import type { BotLifecycleState, BotRecord, TradeRecord } from '../../shared/types.ts';
import { computeTradeExpiresAt } from '../../lib/db/prismaRepo.ts';
import { derivGateway } from '../deriv/gateway.ts';
import {
  DerivApiAuthError,
  getSafeDerivConnection,
  syncDerivConnectionAccounts,
} from '../deriv/oauth.ts';
import { generateId } from '../services/crypto.ts';
import { evaluateStrategySignalAtBar } from '../services/indicators.ts';
import { evaluateTradeRisk, validateBotRiskBounds } from '../services/riskEngine.ts';
import { store } from '../store/persistence.ts';

const ALLOWED_TRANSITIONS: Record<BotLifecycleState, BotLifecycleState[]> = {
  DRAFT: ['VALIDATING', 'READY', 'STOPPED'],
  VALIDATING: ['READY', 'FAILED', 'RISK_LOCKED'],
  READY: ['RUNNING', 'STOPPED', 'PAUSED', 'REQUIRES_REAUTHORIZATION', 'RISK_LOCKED'],
  RUNNING: ['PAUSED', 'STOPPING', 'STOPPED', 'FAILED', 'REQUIRES_REAUTHORIZATION', 'RISK_LOCKED', 'MARKET_UNAVAILABLE'],
  PAUSED: ['RUNNING', 'STOPPING', 'STOPPED', 'RISK_LOCKED'],
  STOPPING: ['STOPPED'],
  STOPPED: ['VALIDATING', 'READY', 'RUNNING'],
  FAILED: ['VALIDATING', 'READY', 'STOPPED'],
  REQUIRES_REAUTHORIZATION: ['VALIDATING', 'READY', 'STOPPED'],
  RISK_LOCKED: ['VALIDATING', 'READY', 'STOPPED'],
  MARKET_UNAVAILABLE: ['RUNNING', 'PAUSED', 'STOPPED'],
};

class BotWorkerEngine {
  private timer: ReturnType<typeof setInterval> | null = null;
  private isTicking = false;
  private lastBarExecuted = new Map<string, number>();

  public startLoop(intervalMs = 8000): void {
    if (this.timer || process.env.VITEST || process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => {
      this.tick().catch(() => {});
    }, intervalMs);
  }

  public stopLoop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public transitionBotState(userId: string, botId: string, targetState: BotLifecycleState, reason?: string): BotRecord {
    const bot = store.getBot(userId, botId);
    if (!bot) throw new Error('Bot not found.');

    const allowed = ALLOWED_TRANSITIONS[bot.state] || [];
    if (bot.state !== targetState && !allowed.includes(targetState)) {
      throw new Error(`Invalid bot state transition from ${bot.state} to ${targetState}.`);
    }

    if (targetState === 'RUNNING') {
      const conn = getSafeDerivConnection(userId);
      if (!bot.config.paperMode && !conn.connected) {
        const reauth: BotRecord = {
          ...bot,
          state: 'REQUIRES_REAUTHORIZATION',
          haltReason: 'Connect your Deriv account before activating this live bot (or enable Paper Simulation mode).',
          updatedAt: new Date().toISOString(),
        };
        store.saveBot(reauth);
        throw new Error('Deriv account connection required before starting live bot.');
      }

      const boundsCheck = validateBotRiskBounds(userId, bot.config);
      if (!boundsCheck.valid) {
        throw new Error(boundsCheck.reason || 'Bot violates configured risk bounds.');
      }

      const limits = store.getRiskLimit(userId);
      if (limits.emergencyStopActive) {
        throw new Error('Emergency Stop is active in Risk Controls.');
      }
      if (!bot.config.paperMode && bot.config.accountMode === 'real' && !limits.realAutomationEnabled) {
        throw new Error('Real-account automation is locked in Risk Controls.');
      }
    }

    const updated: BotRecord = {
      ...bot,
      state: targetState,
      haltReason: reason ?? (targetState === 'RUNNING' ? undefined : bot.haltReason),
      updatedAt: new Date().toISOString(),
    };
    store.saveBot(updated);

    store.addAuditLog({
      userId,
      actorId: userId,
      action: `BOT_STATE_${targetState}`,
      resourceType: 'bot',
      resourceId: bot.id,
      metadata: { symbol: bot.config.symbol, reason, paperMode: Boolean(bot.config.paperMode) },
    });

    if (targetState === 'RUNNING' || targetState === 'STOPPED' || targetState === 'RISK_LOCKED') {
      store.addNotification(
        userId,
        'BOT_STATUS',
        `Bot ${bot.config.name}: ${targetState}`,
        reason || `Automation state updated to ${targetState}.`
      );
    }

    return updated;
  }

  public async tick(): Promise<void> {
    if (this.isTicking) return;
    this.isTicking = true;
    try {
      const runningBots = store.listBots().filter((b) => b.state === 'RUNNING');
      for (const bot of runningBots) {
        await this.processBotCycle(bot).catch(() => {});
      }
    } finally {
      this.isTicking = false;
    }
  }

  private async processBotCycle(bot: BotRecord): Promise<void> {
    const conn = getSafeDerivConnection(bot.userId);
    if (!bot.config.paperMode && !conn.connected) {
      store.saveBot({
        ...bot,
        state: 'REQUIRES_REAUTHORIZATION',
        haltReason: 'Deriv authorization expired or disconnected.',
        updatedAt: new Date().toISOString(),
      });
      store.addNotification(
        bot.userId,
        'BOT_STATUS',
        `Bot Paused: ${bot.config.name}`,
        'Deriv connection lost. Reconnect to resume automated execution.'
      );
      return;
    }

    const activeAccount =
      conn.accounts.find((a) => a.loginId === bot.config.accountLoginId) ||
      conn.accounts.find((a) => a.accountType === bot.config.accountMode) ||
      conn.accounts[0];

    if (!bot.config.paperMode && !activeAccount) {
      store.saveBot({
        ...bot,
        state: 'REQUIRES_REAUTHORIZATION',
        haltReason: 'Configured Deriv account was not found on connection.',
        updatedAt: new Date().toISOString(),
      });
      return;
    }

    if (
      !bot.config.paperMode &&
      activeAccount &&
      ((activeAccount.accountType !== 'demo' && activeAccount.accountType !== 'real') ||
        activeAccount.balance === null ||
        !Number.isFinite(activeAccount.balance) ||
        !activeAccount.currency)
    ) {
      syncDerivConnectionAccounts(bot.userId).catch(() => {});
      return;
    }

    if (bot.tradesCount >= bot.config.maxTradesPerSession) {
      store.saveBot({
        ...bot,
        state: 'STOPPED',
        haltReason: `Session trade cap (${bot.config.maxTradesPerSession}) reached.`,
        updatedAt: new Date().toISOString(),
      });
      return;
    }

    const granularity = Number(bot.config.dsl.timeframe) || 60;
    const { candles, source } = await derivGateway.getCandles(bot.config.symbol, granularity, 120);
    const liveTick = derivGateway.getTick(bot.config.symbol);
    const symbolStale =
      derivGateway.isSymbolStale(bot.config.symbol) &&
      !(liveTick && Date.now() - liveTick.receivedAt <= 20_000);
    if (source !== 'DERIV_LIVE' || candles.length < 30 || symbolStale) {
      return;
    }

    const latestClosedBarIndex = candles.length - 2;
    const latestBarTime = candles[latestClosedBarIndex].time;
    const lastExecutedBar = this.lastBarExecuted.get(bot.id);
    if (lastExecutedBar === latestBarTime) {
      return; // Idempotency per closed candle
    }

    const signal = evaluateStrategySignalAtBar(bot.config.dsl, candles, latestClosedBarIndex);
    if (!signal.entryTriggered) {
      return;
    }

    const direction = bot.config.dsl.contractDirection === 'AUTO' ? signal.direction : bot.config.contractType;

    // Paper-simulation mode: logs simulated trade using live candle without placing broker order
    if (bot.config.paperMode) {
      this.lastBarExecuted.set(bot.id, latestBarTime);
      const entrySpot = candles[candles.length - 1].close;
      const nextCount = (bot.paperTradesCount || 0) + 1;
      store.saveBot({
        ...bot,
        paperTradesCount: nextCount,
        lastExecutionAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      if (bot.config.notifyOnTrade) {
        store.addNotification(
          bot.userId,
          'TRADE_EXECUTION',
          `Paper Signal (${bot.config.symbol})`,
          `${bot.config.name} simulated ${direction} @ ${entrySpot.toFixed(4)} ($${bot.config.stake.toFixed(2)} stake).`
        );
      }
      return;
    }

    const accountType = activeAccount!.accountType as 'demo' | 'real';
    const accountCurrency = activeAccount!.currency!;
    const accountBalance = activeAccount!.balance as number;

    const risk = evaluateTradeRisk({
      userId: bot.userId,
      botId: bot.id,
      symbol: bot.config.symbol,
      stake: bot.config.stake,
      accountMode: accountType,
      executionSource: 'AUTOMATED',
      accountBalance,
      connectionConnected: conn.connected,
      consecutiveLossesOverride: bot.consecutiveLosses,
    });

    if (!risk.allowed) {
      if (
        risk.ruleCode === 'EMERGENCY_STOP' ||
        risk.ruleCode === 'MAX_DAILY_LOSS_REACHED' ||
        risk.ruleCode === 'MAX_DRAWDOWN_EXCEEDED' ||
        risk.ruleCode === 'CONSECUTIVE_LOSS_LIMIT' ||
        risk.ruleCode === 'REAL_AUTOMATION_LOCKED'
      ) {
        store.saveBot({
          ...bot,
          state: 'RISK_LOCKED',
          haltReason: risk.reason,
          updatedAt: new Date().toISOString(),
        });
      }
      return;
    }

    this.lastBarExecuted.set(bot.id, latestBarTime);

    const tradeId = generateId('trd');
    const openedAt = new Date().toISOString();
    const pendingTrade: TradeRecord = {
      id: tradeId,
      userId: bot.userId,
      botId: bot.id,
      strategyId: bot.config.strategyId,
      accountLoginId: activeAccount!.loginId,
      accountMode: accountType,
      symbol: bot.config.symbol,
      contractType: direction,
      stake: bot.config.stake,
      currency: accountCurrency,
      payout: 0,
      profit: 0,
      status: 'OPEN',
      executionSource: 'AUTOMATED',
      openedAt,
      expiresAt: computeTradeExpiresAt(openedAt, bot.config.dsl.duration, bot.config.dsl.durationUnit, bot.config.symbol),
    };

    try {
      const exec = await derivGateway.executeContractOrder({
        userId: bot.userId,
        accountLoginId: activeAccount!.loginId,
        accountMode: accountType,
        symbol: bot.config.symbol,
        contractType: direction,
        stake: bot.config.stake,
        duration: bot.config.dsl.duration,
        durationUnit: bot.config.dsl.durationUnit,
        currency: accountCurrency,
      });

      store.saveTrade({
        ...pendingTrade,
        contractId: exec.contractId,
        transactionRef: exec.transactionRef,
        buyPrice: exec.buyPrice,
        markupPct: exec.markupPct,
        markupEstimate: exec.markupEstimate,
        payout: exec.payout,
        entrySpot: exec.entrySpot,
      });

      store.incrementBotTradesCount(bot.userId, bot.id);

      if (bot.config.notifyOnTrade) {
        store.addNotification(
          bot.userId,
          'TRADE_EXECUTION',
          `Automated ${direction} Opened`,
          `${bot.config.name} opened ${direction} on ${bot.config.symbol} (${bot.config.stake.toFixed(2)} ${accountCurrency}).`
        );
      }

      syncDerivConnectionAccounts(bot.userId).catch(() => {});
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Automated execution error.';
      const isAuthErr = err instanceof DerivApiAuthError;
      store.saveTrade({
        ...pendingTrade,
        status: isAuthErr ? 'FAILED' : 'UNCERTAIN',
        markupPct: 0,
        markupEstimate: 0,
      });
      const latestBot = store.getBot(bot.userId, bot.id) || bot;
      store.saveBot({
        ...latestBot,
        state: isAuthErr ? 'REQUIRES_REAUTHORIZATION' : 'FAILED',
        haltReason: message,
        updatedAt: new Date().toISOString(),
      });
      store.addNotification(bot.userId, 'BOT_STATUS', `Bot Error: ${bot.config.name}`, message);
    }
  }
}

export const botEngine = new BotWorkerEngine();
