import type { BotLifecycleState, BotRecord, TradeRecord } from '../../shared/types.ts';
import { derivGateway } from '../deriv/gateway.ts';
import { getSafeDerivConnection, syncDerivConnectionAccounts } from '../deriv/oauth.ts';
import { evaluateStrategySignalAtBar } from '../services/indicators.ts';
import { evaluateTradeRisk, validateBotRiskBounds } from '../services/riskEngine.ts';
import { confirmTrade, reserveTrade, tradeReservationId, TradeSafetyError } from '../services/tradeSafety.ts';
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
    if (source !== 'DERIV_LIVE' || candles.length < 30 || derivGateway.isMarketDataStale()) {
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

    const risk = evaluateTradeRisk({
      userId: bot.userId,
      botId: bot.id,
      symbol: bot.config.symbol,
      stake: bot.config.stake,
      accountMode: activeAccount!.accountType,
      executionSource: 'AUTOMATED',
      accountBalance: activeAccount!.balance,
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

    const pendingTrade: TradeRecord = {
      id: tradeReservationId(bot.userId, `bot:${bot.id}:bar:${latestBarTime}`),
      userId: bot.userId,
      botId: bot.id,
      accountLoginId: activeAccount!.loginId,
      accountMode: activeAccount!.accountType,
      symbol: bot.config.symbol,
      contractType: direction,
      stake: bot.config.stake,
      payout: 0,
      profit: 0,
      status: 'UNCERTAIN',
      executionSource: 'AUTOMATED',
      openedAt: new Date().toISOString(),
    };

    try {
      await reserveTrade(pendingTrade, risk.limits, activeAccount!.balance);
    } catch (err) {
      this.lastBarExecuted.set(bot.id, latestBarTime);
      if (err instanceof TradeSafetyError && err.code === 'DUPLICATE_ORDER') return;
      const message = err instanceof Error ? err.message : 'Trade storage unavailable; no order was sent.';
      store.saveBot({ ...bot, state: 'FAILED', haltReason: message, updatedAt: new Date().toISOString() });
      store.addNotification(bot.userId, 'BOT_STATUS', `Bot Paused: ${bot.config.name}`, message);
      return;
    }
    this.lastBarExecuted.set(bot.id, latestBarTime);
    try {
      const exec = await derivGateway.executeContractOrder({
        userId: bot.userId,
        accountLoginId: activeAccount!.loginId,
        symbol: bot.config.symbol,
        contractType: direction,
        stake: bot.config.stake,
        duration: bot.config.dsl.duration,
        durationUnit: bot.config.dsl.durationUnit,
        currency: activeAccount!.currency,
      });

      if (!exec.contractId) throw new Error('Deriv did not provide a contract ID.');
      await confirmTrade({
        ...pendingTrade,
        status: 'OPEN',
        contractId: exec.contractId,
        transactionRef: exec.transactionRef,
        stake: exec.buyPrice,
        payout: exec.payout,
        entrySpot: exec.entrySpot,
      });

      if (bot.config.notifyOnTrade) {
        store.addNotification(
          bot.userId,
          'TRADE_EXECUTION',
          `Automated ${direction} Opened`,
          `${bot.config.name} opened ${direction} on ${bot.config.symbol} ($${bot.config.stake.toFixed(2)}).`
        );
      }

      syncDerivConnectionAccounts(bot.userId).catch(() => {});
    } catch (err: unknown) {
      const message = `Order outcome is uncertain. Check the Deriv account before resuming. ${err instanceof Error ? err.message : ''}`;
      store.saveBot({
        ...(store.getBot(bot.userId, bot.id) || bot),
        state: 'FAILED',
        haltReason: message,
        updatedAt: new Date().toISOString(),
      });
      store.addNotification(bot.userId, 'BOT_STATUS', `Bot Error: ${bot.config.name}`, message);
    }
  }
}

export const botEngine = new BotWorkerEngine();
