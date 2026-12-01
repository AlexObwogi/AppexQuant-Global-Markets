import type { BotConfig, RiskLimitConfig } from '../../shared/types.ts';
import { store } from '../store/persistence.ts';
import { generateId } from './crypto.ts';

export interface RiskCheckInput {
  userId: string;
  botId?: string;
  symbol: string;
  stake: number;
  accountMode: 'demo' | 'real';
  executionSource: 'MANUAL' | 'AUTOMATED';
  accountBalance: number;
  connectionConnected: boolean;
  consecutiveLossesOverride?: number;
}

export interface RiskCheckResult {
  allowed: boolean;
  ruleCode: string;
  reason: string;
  limits: RiskLimitConfig;
}

/**
 * Validates that strategy/bot configs do not use martingale or loss-recovery stake escalation.
 */
export function validateNoMartingaleConfig(rawConfig: Record<string, unknown>): { valid: boolean; reason?: string } {
  const forbiddenKeys = [
    'martingale',
    'martingaleMultiplier',
    'recoveryMultiplier',
    'lossMultiplier',
    'doubleOnLoss',
    'recoverLosses',
  ];
  for (const key of forbiddenKeys) {
    if (key in rawConfig && rawConfig[key] !== undefined && rawConfig[key] !== false && rawConfig[key] !== 0) {
      return {
        valid: false,
        reason: `Unsafe position sizing parameter "${key}" is prohibited. Martingale or loss-recovery stake escalation is blocked by QUANTIS Risk Policy.`,
      };
    }
  }
  return { valid: true };
}

/**
 * Independent fail-closed risk validation gate.
 * Must pass before ANY automated or manual order reaches Deriv execution.
 */
export function evaluateTradeRisk(input: RiskCheckInput): RiskCheckResult {
  const limits = store.getRiskLimit(input.userId);
  const record = (allowed: boolean, ruleCode: string, reason: string): RiskCheckResult => {
    store.addRiskEvent({
      id: generateId('rsk'),
      userId: input.userId,
      botId: input.botId,
      decision: allowed ? 'ALLOWED' : 'BLOCKED',
      ruleCode,
      reason,
      symbol: input.symbol,
      stake: input.stake,
      createdAt: new Date().toISOString(),
    });
    if (!allowed) {
      store.addNotification(input.userId, 'RISK_ALERT', `Risk Check Blocked (${ruleCode})`, reason);
    }
    return { allowed, ruleCode, reason, limits };
  };

  if (limits.emergencyStopActive) {
    return record(false, 'EMERGENCY_STOP', 'Emergency Stop is active. Reset risk locks before placing new trades.');
  }

  if (!input.connectionConnected) {
    return record(false, 'CONNECTION_REQUIRED', 'Deriv account connection is not active.');
  }

  if (input.executionSource === 'AUTOMATED' && input.accountMode === 'real' && !limits.realAutomationEnabled) {
    return record(
      false,
      'REAL_AUTOMATION_LOCKED',
      'Automated execution on Real Deriv accounts is locked until explicitly unlocked in Risk Controls.'
    );
  }

  if (!Number.isFinite(input.stake) || input.stake <= 0) {
    return record(false, 'INVALID_STAKE', 'Trade stake must be greater than zero.');
  }

  if (input.stake > limits.maxStakePerTrade) {
    return record(
      false,
      'MAX_STAKE_EXCEEDED',
      `Stake $${input.stake.toFixed(2)} exceeds maximum allowed stake per trade ($${limits.maxStakePerTrade.toFixed(2)}).`
    );
  }

  if (input.stake > input.accountBalance) {
    return record(
      false,
      'INSUFFICIENT_BALANCE',
      `Stake $${input.stake.toFixed(2)} exceeds active Deriv account balance ($${input.accountBalance.toFixed(2)}).`
    );
  }

  const userTrades = store.listTrades(input.userId);
  const todayStr = new Date().toISOString().slice(0, 10);

  const dailyLoss = userTrades
    .filter((t) => t.openedAt.startsWith(todayStr) && t.profit < 0)
    .reduce((acc, t) => acc + Math.abs(t.profit), 0);

  if (dailyLoss >= limits.maxDailyLoss) {
    return record(
      false,
      'MAX_DAILY_LOSS_REACHED',
      `Daily realized loss ($${dailyLoss.toFixed(2)}) reached daily limit ($${limits.maxDailyLoss.toFixed(2)}).`
    );
  }

  const openTrades = userTrades.filter((t) => t.status === 'OPEN' || t.status === 'UNCERTAIN');
  if (openTrades.length >= limits.maxConcurrentTrades) {
    return record(
      false,
      'MAX_CONCURRENT_TRADES',
      `Open concurrent trades (${openTrades.length}) reached limit (${limits.maxConcurrentTrades}).`
    );
  }

  const openExposure = openTrades.reduce((acc, t) => acc + t.stake, 0);
  if (openExposure + input.stake > limits.maxOpenExposure) {
    return record(
      false,
      'MAX_OPEN_EXPOSURE',
      `Projected open exposure ($${(openExposure + input.stake).toFixed(2)}) exceeds limit ($${limits.maxOpenExposure.toFixed(2)}).`
    );
  }

  if (input.accountBalance > 0) {
    const netDaily = userTrades
      .filter((t) => t.openedAt.startsWith(todayStr))
      .reduce((acc, t) => acc + t.profit, 0);
    if (netDaily < 0) {
      const ddPct = (Math.abs(netDaily) / (input.accountBalance + Math.abs(netDaily))) * 100;
      if (ddPct >= limits.maxDrawdownPct) {
        return record(
          false,
          'MAX_DRAWDOWN_EXCEEDED',
          `Session drawdown (${ddPct.toFixed(2)}%) exceeded threshold (${limits.maxDrawdownPct.toFixed(2)}%).`
        );
      }
    }
  }

  let consecutiveLosses = input.consecutiveLossesOverride ?? 0;
  if (input.consecutiveLossesOverride === undefined) {
    for (const t of userTrades) {
      if (t.status === 'LOST') consecutiveLosses += 1;
      else if (t.status === 'WON') break;
    }
  }
  if (consecutiveLosses >= limits.maxConsecutiveLosses) {
    return record(
      false,
      'CONSECUTIVE_LOSS_LIMIT',
      `Consecutive losses (${consecutiveLosses}) reached risk cap (${limits.maxConsecutiveLosses}).`
    );
  }

  if (input.executionSource === 'AUTOMATED') {
    const utcHour = new Date().getUTCHours();
    const start = limits.scheduleStartUtc;
    const end = limits.scheduleEndUtc;
    const withinWindow = start <= end ? utcHour >= start && utcHour <= end : utcHour >= start || utcHour <= end;
    if (!withinWindow) {
      return record(
        false,
        'OUTSIDE_TRADING_HOURS',
        `Current UTC hour (${utcHour}:00) is outside permitted automation window (${start}:00-${end}:00 UTC).`
      );
    }

    const latestAutoTrade = userTrades.find((t) => t.executionSource === 'AUTOMATED');
    if (latestAutoTrade) {
      const elapsedSec = (Date.now() - new Date(latestAutoTrade.openedAt).getTime()) / 1000;
      if (elapsedSec < limits.cooldownSeconds) {
        return record(
          false,
          'COOLDOWN_ACTIVE',
          `Automation cooldown active (${Math.ceil(limits.cooldownSeconds - elapsedSec)}s remaining).`
        );
      }
    }
  }

  return record(true, 'OK', 'Risk constraints satisfied.');
}

export function activateEmergencyStop(userId: string, reason: string): RiskLimitConfig {
  const limits = store.getRiskLimit(userId);
  const updated: RiskLimitConfig = {
    ...limits,
    emergencyStopActive: true,
    updatedAt: new Date().toISOString(),
  };
  store.saveRiskLimit(updated);

  const bots = store.listBots(userId);
  for (const bot of bots) {
    if (bot.state === 'RUNNING' || bot.state === 'READY' || bot.state === 'PAUSED') {
      store.saveBot({
        ...bot,
        state: 'RISK_LOCKED',
        haltReason: `Emergency Stop: ${reason}`,
        updatedAt: new Date().toISOString(),
      });
    }
  }

  store.addRiskEvent({
    id: generateId('rsk'),
    userId,
    decision: 'BLOCKED',
    ruleCode: 'EMERGENCY_STOP_TRIGGERED',
    reason,
    createdAt: new Date().toISOString(),
  });
  store.addNotification(userId, 'RISK_ALERT', 'Emergency Stop Activated', reason);
  return updated;
}

export function validateBotRiskBounds(userId: string, config: BotConfig): { valid: boolean; reason?: string } {
  const noMartingale = validateNoMartingaleConfig(config as unknown as Record<string, unknown>);
  if (!noMartingale.valid) return noMartingale;
  const limits = store.getRiskLimit(userId);
  if (config.stake <= 0) return { valid: false, reason: 'Stake must be greater than zero.' };
  if (config.stake > limits.maxStakePerTrade) {
    return {
      valid: false,
      reason: `Bot stake ($${config.stake}) exceeds global Max Stake Per Trade ($${limits.maxStakePerTrade}).`,
    };
  }
  return { valid: true };
}
