import { Prisma } from '@prisma/client';
import { getPrismaClient, reportPrismaError } from './client.ts';
import type {
  AttributionParams,
  AuditLogRecord,
  BotConfig,
  BotLifecycleState,
  BotRecord,
  FinancialTransactionRecord,
  JournalEntryRecord,
  MarketAlertRule,
  NotificationRecord,
  OAuthAttemptLog,
  PlanId,
  RiskEventRecord,
  RiskLimitConfig,
  SignalRecord,
  StrategyDSL,
  StrategyRecord,
  StrategyTemplateKey,
  SupportTicketRecord,
  TradeRecord,
  UserAttributionRecord,
  UserPreferences,
  UserRole,
  UserStatus,
  WatchlistGroup,
} from '../../shared/types.ts';
import type {
  StoredAuthUser,
  StoredOAuthTransaction,
  StoredSubscription,
} from '../../server/store/persistence.ts';

function toJsonInput(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

export async function syncUserToPrisma(user: StoredAuthUser): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.profile.upsert({
      where: { id: user.id },
      create: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: (user.role as 'USER' | 'ADMIN' | 'SUPER_ADMIN' | 'SUPPORT' | 'MODERATOR') || 'USER',
        status: (user.status as 'ACTIVE' | 'SUSPENDED' | 'PENDING_VERIFICATION' | 'DELETED') || 'ACTIVE',
        emailVerified: user.emailVerified,
        mfaEnabled: user.mfaEnabled,
        mfaSecretEncrypted: user.mfaSecretEncrypted ?? null,
        emailVerificationTokenHash: user.emailVerificationTokenHash ?? null,
        country: user.country?.slice(0, 8) || 'GLOBAL',
        passwordHash: user.passwordHash,
        createdAt: new Date(user.createdAt),
        lastLoginAt: user.lastLoginAt ? new Date(user.lastLoginAt) : null,
      },
      update: {
        email: user.email,
        fullName: user.fullName,
        role: (user.role as 'USER' | 'ADMIN' | 'SUPER_ADMIN' | 'SUPPORT' | 'MODERATOR') || 'USER',
        status: (user.status as 'ACTIVE' | 'SUSPENDED' | 'PENDING_VERIFICATION' | 'DELETED') || 'ACTIVE',
        emailVerified: user.emailVerified,
        mfaEnabled: user.mfaEnabled,
        mfaSecretEncrypted: user.mfaSecretEncrypted ?? null,
        country: user.country?.slice(0, 8) || 'GLOBAL',
        passwordHash: user.passwordHash,
        lastLoginAt: user.lastLoginAt ? new Date(user.lastLoginAt) : undefined,
      },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to persist user profile to Prisma', err, { userId: user.id });
  }
}

export async function savePreferencesToPrisma(prefs: UserPreferences): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.userPreference.upsert({
      where: { userId: prefs.userId },
      create: {
        userId: prefs.userId,
        theme: prefs.theme,
        defaultSymbol: prefs.defaultSymbol,
        defaultTimeframe: prefs.defaultTimeframe,
        notifyTrades: prefs.notifyTrades,
        notifyBots: prefs.notifyBots,
        notifyRisk: prefs.notifyRisk,
        notifyFinancial: prefs.notifyFinancial,
        notifySecurity: prefs.notifySecurity,
        notifySignals: prefs.notifySignals ?? true,
        emailNotifications: prefs.emailNotifications,
        telegramChatId: prefs.telegramChatId ?? null,
        quietHoursEnabled: Boolean(prefs.quietHoursEnabled),
        quietStartUtc: prefs.quietStartUtc ?? null,
        quietEndUtc: prefs.quietEndUtc ?? null,
        digestFrequency: prefs.digestFrequency ?? null,
        dashboardWidgets: prefs.dashboardWidgets ? toJsonInput(prefs.dashboardWidgets) : Prisma.JsonNull,
        onboardingCompletedSteps: prefs.onboardingCompletedSteps
          ? toJsonInput(prefs.onboardingCompletedSteps)
          : Prisma.JsonNull,
        onboardingDismissed: Boolean(prefs.onboardingDismissed),
      },
      update: {
        theme: prefs.theme,
        defaultSymbol: prefs.defaultSymbol,
        defaultTimeframe: prefs.defaultTimeframe,
        notifyTrades: prefs.notifyTrades,
        notifyBots: prefs.notifyBots,
        notifyRisk: prefs.notifyRisk,
        notifyFinancial: prefs.notifyFinancial,
        notifySecurity: prefs.notifySecurity,
        notifySignals: prefs.notifySignals ?? true,
        emailNotifications: prefs.emailNotifications,
        telegramChatId: prefs.telegramChatId ?? null,
        quietHoursEnabled: Boolean(prefs.quietHoursEnabled),
        quietStartUtc: prefs.quietStartUtc ?? null,
        quietEndUtc: prefs.quietEndUtc ?? null,
        digestFrequency: prefs.digestFrequency ?? null,
        dashboardWidgets: prefs.dashboardWidgets ? toJsonInput(prefs.dashboardWidgets) : Prisma.JsonNull,
        onboardingCompletedSteps: prefs.onboardingCompletedSteps
          ? toJsonInput(prefs.onboardingCompletedSteps)
          : Prisma.JsonNull,
        onboardingDismissed: Boolean(prefs.onboardingDismissed),
      },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to persist preferences to Prisma', err, { userId: prefs.userId });
  }
}

export async function saveSubscriptionToPrisma(sub: StoredSubscription): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    const existing = await prisma.subscription.findFirst({ where: { userId: sub.userId } });
    if (existing) {
      await prisma.subscription.update({
        where: { id: existing.id },
        data: {
          planId: sub.planId,
          status: sub.status,
          providerRef: sub.providerRef ?? null,
        },
      });
    } else {
      await prisma.subscription.create({
        data: {
          userId: sub.userId,
          planId: sub.planId,
          status: sub.status,
          providerRef: sub.providerRef ?? null,
        },
      });
    }
  } catch (err: unknown) {
    reportPrismaError('Failed to persist subscription to Prisma', err, { userId: sub.userId });
  }
}

export async function revokeSessionInPrisma(sid: string): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.revokedSession.upsert({
      where: { sid },
      create: { sid },
      update: {},
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to revoke session in Prisma', err, { sid });
  }
}

export async function isSessionRevokedInPrisma(sid: string): Promise<boolean> {
  const prisma = getPrismaClient();
  if (!prisma) return false;
  try {
    const row = await prisma.revokedSession.findUnique({ where: { sid } });
    return Boolean(row);
  } catch (err: unknown) {
    reportPrismaError('Failed checking revoked session in Prisma', err, { sid });
    return false;
  }
}

export async function saveOAuthTransactionInPrisma(tx: StoredOAuthTransaction): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    const now = Date.now();
    await prisma.oAuthTransaction.deleteMany({
      where: { expiresAt: { lt: new Date(now) } },
    }).catch(() => {});
    await prisma.oAuthTransaction.upsert({
      where: { state: tx.state },
      create: {
        state: tx.state,
        correlationId: tx.correlationId,
        codeVerifier: tx.codeVerifier,
        redirectUri: tx.redirectUri,
        origin: tx.origin ?? null,
        action: tx.action,
        destination: tx.destination,
        userId: tx.userId ?? null,
        attribution: tx.attribution ? toJsonInput(tx.attribution) : Prisma.JsonNull,
        createdAt: new Date(tx.createdAt),
        expiresAt: new Date(tx.createdAt + 10 * 60 * 1000),
      },
      update: {
        codeVerifier: tx.codeVerifier,
        redirectUri: tx.redirectUri,
        origin: tx.origin ?? null,
        destination: tx.destination,
        userId: tx.userId ?? null,
        expiresAt: new Date(tx.createdAt + 10 * 60 * 1000),
      },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to persist OAuth transaction to Prisma', err, { correlationId: tx.correlationId });
  }
}

export async function consumeOAuthTransactionInPrisma(state: string): Promise<StoredOAuthTransaction | null> {
  const prisma = getPrismaClient();
  if (!prisma) return null;
  try {
    return await prisma.$transaction(async (trx) => {
      const existing = await trx.oAuthTransaction.findUnique({ where: { state } });
      if (!existing) return null;
      await trx.oAuthTransaction.delete({ where: { state } });
      if (existing.expiresAt.getTime() < Date.now()) {
        return null;
      }
      return {
        state: existing.state,
        correlationId: existing.correlationId,
        codeVerifier: existing.codeVerifier,
        redirectUri: existing.redirectUri,
        origin: existing.origin ?? undefined,
        action: existing.action === 'signup' ? 'signup' : 'connect',
        destination: existing.destination,
        userId: existing.userId ?? undefined,
        attribution: (existing.attribution as AttributionParams | null) ?? undefined,
        createdAt: existing.createdAt.getTime(),
      };
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to consume OAuth transaction from Prisma', err);
    return null;
  }
}

export async function isOAuthNonceConsumedInPrisma(nonce: string): Promise<boolean> {
  const prisma = getPrismaClient();
  if (!prisma) return false;
  try {
    const row = await prisma.consumedOAuthNonce.findUnique({ where: { nonce } });
    if (!row) return false;
    if (row.expiresAt.getTime() < Date.now()) {
      await prisma.consumedOAuthNonce.delete({ where: { nonce } }).catch(() => {});
      return false;
    }
    return true;
  } catch (err: unknown) {
    reportPrismaError('Failed checking OAuth nonce in Prisma', err);
    return false;
  }
}

export async function markOAuthNonceConsumedInPrisma(nonce: string, ttlMs: number): Promise<boolean> {
  const prisma = getPrismaClient();
  if (!prisma) return true;
  try {
    const now = new Date();
    const exp = new Date(Date.now() + ttlMs);
    await prisma.consumedOAuthNonce.deleteMany({ where: { expiresAt: { lt: now } } }).catch(() => {});
    const existing = await prisma.consumedOAuthNonce.findUnique({ where: { nonce } });
    if (existing && existing.expiresAt > now) {
      return false;
    }
    await prisma.consumedOAuthNonce.upsert({
      where: { nonce },
      create: { nonce, expiresAt: exp },
      update: { expiresAt: exp },
    });
    return true;
  } catch (err: unknown) {
    reportPrismaError('Failed to mark OAuth nonce consumed in Prisma', err);
    return false;
  }
}

export async function saveOAuthAttemptInPrisma(attempt: OAuthAttemptLog): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.oAuthAttempt.create({
      data: {
        correlationId: attempt.correlationId,
        userId: attempt.userId ?? null,
        action: attempt.action,
        stage: attempt.stage,
        success: attempt.success,
        errorCode: attempt.errorCode ?? null,
        errorMessage: attempt.errorMessage ?? null,
        redirectUri: attempt.redirectUri,
        createdAt: new Date(attempt.createdAt),
      },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to save OAuth attempt to Prisma', err);
  }
}

export async function saveAttributionToPrisma(record: UserAttributionRecord): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.userAttribution.upsert({
      where: { userId: record.userId },
      create: {
        userId: record.userId,
        firstTouch: toJsonInput(record.firstTouch),
        referralCode: record.referralCode,
        referredByCode: record.referredByCode ?? null,
        derivPartnerReferral: record.derivPartnerReferral ? toJsonInput(record.derivPartnerReferral) : Prisma.JsonNull,
      },
      update: {
        firstTouch: toJsonInput(record.firstTouch),
        referredByCode: record.referredByCode ?? null,
        derivPartnerReferral: record.derivPartnerReferral ? toJsonInput(record.derivPartnerReferral) : Prisma.JsonNull,
      },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to persist attribution to Prisma', err, { userId: record.userId });
  }
}

export async function saveWatchlistToPrisma(
  userId: string,
  symbols: string[],
  groups: WatchlistGroup[]
): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.watchlist.upsert({
      where: { userId },
      create: {
        userId,
        symbols: toJsonInput(symbols),
        groups: toJsonInput(groups),
      },
      update: {
        symbols: toJsonInput(symbols),
        groups: toJsonInput(groups),
      },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to persist watchlist to Prisma', err, { userId });
  }
}

export async function saveMarketAlertToPrisma(alert: MarketAlertRule): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.marketAlertRule.upsert({
      where: { id: alert.id },
      create: {
        id: alert.id,
        userId: alert.userId,
        symbol: alert.symbol,
        conditionType: alert.conditionType,
        threshold: alert.threshold,
        active: alert.active,
        lastTriggeredAt: alert.lastTriggeredAt ? new Date(alert.lastTriggeredAt) : null,
        createdAt: new Date(alert.createdAt),
      },
      update: {
        symbol: alert.symbol,
        conditionType: alert.conditionType,
        threshold: alert.threshold,
        active: alert.active,
        lastTriggeredAt: alert.lastTriggeredAt ? new Date(alert.lastTriggeredAt) : null,
      },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to persist market alert to Prisma', err, { alertId: alert.id });
  }
}

export async function deleteMarketAlertFromPrisma(userId: string, id: string): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.marketAlertRule.deleteMany({ where: { id, userId } });
  } catch (err: unknown) {
    reportPrismaError('Failed to delete market alert from Prisma', err, { alertId: id });
  }
}

export async function saveSignalToPrisma(sig: SignalRecord): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.signalRecord.upsert({
      where: { id: sig.id },
      create: {
        id: sig.id,
        symbol: sig.symbol,
        displayName: sig.displayName,
        timeframe: sig.timeframe,
        direction: sig.direction,
        classification: sig.classification,
        state: sig.state,
        ruleName: sig.ruleName,
        rationale: sig.rationale,
        entryPrice: sig.entryPrice ?? null,
        invalidationLevel: sig.invalidationLevel ?? null,
        indicators: toJsonInput(sig.indicators),
        detectedAt: new Date(sig.detectedAt),
        updatedAt: new Date(sig.updatedAt),
        expiresAt: new Date(sig.expiresAt),
      },
      update: {
        direction: sig.direction,
        classification: sig.classification,
        state: sig.state,
        ruleName: sig.ruleName,
        rationale: sig.rationale,
        entryPrice: sig.entryPrice ?? null,
        invalidationLevel: sig.invalidationLevel ?? null,
        indicators: toJsonInput(sig.indicators),
        updatedAt: new Date(sig.updatedAt),
        expiresAt: new Date(sig.expiresAt),
      },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to persist signal to Prisma', err, { signalId: sig.id });
  }
}

export async function saveStrategyToPrisma(strategy: StrategyRecord): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.strategy.upsert({
      where: { id: strategy.id },
      create: {
        id: strategy.id,
        userId: strategy.userId,
        name: strategy.name,
        templateKey: strategy.templateKey,
        description: strategy.description,
        dslDefinition: toJsonInput(strategy.dsl),
        version: strategy.version ?? 1,
        parentStrategyId: strategy.parentStrategyId ?? null,
        createdAt: new Date(strategy.createdAt),
      },
      update: {
        name: strategy.name,
        templateKey: strategy.templateKey,
        description: strategy.description,
        dslDefinition: toJsonInput(strategy.dsl),
        version: strategy.version ?? 1,
        parentStrategyId: strategy.parentStrategyId ?? null,
      },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to persist strategy to Prisma', err, { strategyId: strategy.id });
  }
}

export async function deleteStrategyFromPrisma(userId: string, id: string): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.strategy.deleteMany({ where: { id, userId } });
  } catch (err: unknown) {
    reportPrismaError('Failed to delete strategy from Prisma', err, { strategyId: id });
  }
}

export async function saveBotToPrisma(bot: BotRecord): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.bot.upsert({
      where: { id: bot.id },
      create: {
        id: bot.id,
        userId: bot.userId,
        name: bot.config.name,
        strategyId: bot.config.strategyId ?? null,
        symbol: bot.config.symbol,
        accountLoginId: bot.config.accountLoginId,
        accountMode: bot.config.accountMode,
        contractType: bot.config.contractType,
        stake: bot.config.stake,
        state: bot.state as BotLifecycleState,
        haltReason: bot.haltReason ?? null,
        tradesCount: bot.tradesCount,
        paperTradesCount: bot.paperTradesCount ?? 0,
        winsCount: bot.winsCount,
        lossesCount: bot.lossesCount,
        consecutiveLosses: bot.consecutiveLosses,
        realizedPnl: bot.realizedPnl,
        lastExecutionAt: bot.lastExecutionAt ? new Date(bot.lastExecutionAt) : null,
        config: toJsonInput(bot.config),
        createdAt: new Date(bot.createdAt),
      },
      update: {
        name: bot.config.name,
        strategyId: bot.config.strategyId ?? null,
        symbol: bot.config.symbol,
        accountLoginId: bot.config.accountLoginId,
        accountMode: bot.config.accountMode,
        contractType: bot.config.contractType,
        stake: bot.config.stake,
        state: bot.state as BotLifecycleState,
        haltReason: bot.haltReason ?? null,
        tradesCount: bot.tradesCount,
        paperTradesCount: bot.paperTradesCount ?? 0,
        winsCount: bot.winsCount,
        lossesCount: bot.lossesCount,
        consecutiveLosses: bot.consecutiveLosses,
        realizedPnl: bot.realizedPnl,
        lastExecutionAt: bot.lastExecutionAt ? new Date(bot.lastExecutionAt) : null,
        config: toJsonInput(bot.config),
      },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to persist bot to Prisma', err, { botId: bot.id });
  }
}

export async function deleteBotFromPrisma(userId: string, id: string): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.bot.deleteMany({ where: { id, userId } });
  } catch (err: unknown) {
    reportPrismaError('Failed to delete bot from Prisma', err, { botId: id });
  }
}

export async function saveRiskLimitToPrisma(limit: RiskLimitConfig): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.riskLimit.upsert({
      where: { userId: limit.userId },
      create: {
        userId: limit.userId,
        maxStakePerTrade: limit.maxStakePerTrade,
        maxDailyLoss: limit.maxDailyLoss,
        maxDrawdownPct: limit.maxDrawdownPct,
        maxOpenExposure: limit.maxOpenExposure,
        maxConcurrentTrades: limit.maxConcurrentTrades,
        maxConsecutiveLoss: limit.maxConsecutiveLosses,
        cooldownSeconds: limit.cooldownSeconds,
        scheduleStartUtc: limit.scheduleStartUtc,
        scheduleEndUtc: limit.scheduleEndUtc,
        realAutomationEnabled: limit.realAutomationEnabled,
        emergencyStopActive: limit.emergencyStopActive,
      },
      update: {
        maxStakePerTrade: limit.maxStakePerTrade,
        maxDailyLoss: limit.maxDailyLoss,
        maxDrawdownPct: limit.maxDrawdownPct,
        maxOpenExposure: limit.maxOpenExposure,
        maxConcurrentTrades: limit.maxConcurrentTrades,
        maxConsecutiveLoss: limit.maxConsecutiveLosses,
        cooldownSeconds: limit.cooldownSeconds,
        scheduleStartUtc: limit.scheduleStartUtc,
        scheduleEndUtc: limit.scheduleEndUtc,
        realAutomationEnabled: limit.realAutomationEnabled,
        emergencyStopActive: limit.emergencyStopActive,
      },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to persist risk limits to Prisma', err, { userId: limit.userId });
  }
}

export async function saveRiskEventToPrisma(ev: RiskEventRecord): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.riskEvent.upsert({
      where: { id: ev.id },
      create: {
        id: ev.id,
        userId: ev.userId,
        botId: ev.botId ?? null,
        decision: ev.decision,
        ruleCode: ev.ruleCode,
        reason: ev.reason,
        symbol: ev.symbol ?? null,
        stake: ev.stake ?? null,
        createdAt: new Date(ev.createdAt),
      },
      update: {},
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to persist risk event to Prisma', err);
  }
}

export async function saveTradeToPrisma(trade: TradeRecord): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.trade.upsert({
      where: { id: trade.id },
      create: {
        id: trade.id,
        userId: trade.userId,
        botId: trade.botId ?? null,
        accountLoginId: trade.accountLoginId,
        accountMode: trade.accountMode,
        symbol: trade.symbol,
        contractType: trade.contractType,
        contractId: trade.contractId ?? null,
        transactionRef: trade.transactionRef ?? null,
        stake: trade.stake,
        payout: trade.payout,
        profit: trade.profit,
        entrySpot: trade.entrySpot ?? null,
        exitSpot: trade.exitSpot ?? null,
        status: trade.status,
        executionSource: trade.executionSource,
        openedAt: new Date(trade.openedAt),
        settledAt: trade.settledAt ? new Date(trade.settledAt) : null,
      },
      update: {
        payout: trade.payout,
        profit: trade.profit,
        exitSpot: trade.exitSpot ?? null,
        status: trade.status,
        settledAt: trade.settledAt ? new Date(trade.settledAt) : null,
      },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to persist trade to Prisma', err, { tradeId: trade.id });
  }
}

export async function saveFinancialTxToPrisma(tx: FinancialTransactionRecord): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.financialTransaction.upsert({
      where: { id: tx.id },
      create: {
        id: tx.id,
        userId: tx.userId,
        accountLoginId: tx.accountLoginId,
        idempotencyKey: tx.idempotencyKey,
        txType: tx.txType,
        method: tx.method,
        currency: tx.currency,
        amount: tx.amount,
        fee: tx.fee,
        status: tx.status,
        providerReference: tx.providerReference,
        cashierUrl: tx.cashierUrl ?? null,
        note: tx.note ?? null,
        createdAt: new Date(tx.createdAt),
        finalizedAt: tx.finalizedAt ? new Date(tx.finalizedAt) : null,
      },
      update: {
        status: tx.status,
        providerReference: tx.providerReference,
        finalizedAt: tx.finalizedAt ? new Date(tx.finalizedAt) : null,
      },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to persist financial transaction to Prisma', err, { txId: tx.id });
  }
}

export async function saveNotificationToPrisma(notif: NotificationRecord): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.notification.create({
      data: {
        id: notif.id,
        userId: notif.userId,
        category: notif.category,
        title: notif.title,
        message: notif.message,
        read: notif.read,
        createdAt: new Date(notif.createdAt),
      },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to persist notification to Prisma', err);
  }
}

export async function markNotificationReadInPrisma(userId: string, id?: string): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    if (id) {
      await prisma.notification.updateMany({ where: { id, userId }, data: { read: true } });
    } else {
      await prisma.notification.updateMany({ where: { userId }, data: { read: true } });
    }
  } catch (err: unknown) {
    reportPrismaError('Failed to update notification read flag in Prisma', err);
  }
}

export async function saveJournalEntryToPrisma(entry: JournalEntryRecord): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.journalEntry.upsert({
      where: { id: entry.id },
      create: {
        id: entry.id,
        userId: entry.userId,
        tradeId: entry.tradeId ?? null,
        title: entry.title,
        notes: entry.notes,
        strategyTag: entry.strategyTag,
        marketObservation: entry.marketObservation,
        reflection: entry.reflection,
        createdAt: new Date(entry.createdAt),
        updatedAt: new Date(entry.updatedAt),
      },
      update: {
        title: entry.title,
        notes: entry.notes,
        strategyTag: entry.strategyTag,
        marketObservation: entry.marketObservation,
        reflection: entry.reflection,
        updatedAt: new Date(entry.updatedAt),
      },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to persist journal entry to Prisma', err, { entryId: entry.id });
  }
}

export async function deleteJournalEntryFromPrisma(userId: string, id: string): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.journalEntry.deleteMany({ where: { id, userId } });
  } catch (err: unknown) {
    reportPrismaError('Failed to delete journal entry from Prisma', err, { entryId: id });
  }
}

export async function saveSupportTicketToPrisma(ticket: SupportTicketRecord): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.supportTicket.upsert({
      where: { id: ticket.id },
      create: {
        id: ticket.id,
        userId: ticket.userId,
        subject: ticket.subject,
        category: ticket.category,
        priority: ticket.priority,
        status: ticket.status,
        messages: toJsonInput(ticket.messages),
        createdAt: new Date(ticket.createdAt),
      },
      update: {
        status: ticket.status,
        messages: toJsonInput(ticket.messages),
      },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to persist support ticket to Prisma', err, { ticketId: ticket.id });
  }
}

export async function saveAuditLogToPrisma(entry: AuditLogRecord): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.auditLog.create({
      data: {
        id: entry.id,
        userId: entry.userId ?? null,
        actorId: entry.actorId,
        action: entry.action,
        resourceType: entry.resourceType,
        resourceId: entry.resourceId ?? null,
        metadata: entry.metadata ? toJsonInput(entry.metadata) : Prisma.JsonNull,
        ipAddress: entry.ipAddress ?? null,
        createdAt: new Date(entry.createdAt),
      },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to persist audit log to Prisma', err);
  }
}

export async function incrementAiUsageInPrisma(userId: string, day: string, count: number): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    const id = `${userId}:${day}`;
    await prisma.aiUsageDaily.upsert({
      where: { id },
      create: { id, userId, day, count },
      update: { count },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to persist AI usage quota to Prisma', err, { userId });
  }
}

export async function checkDistributedRateLimitInPrisma(
  key: string,
  maxHits: number,
  windowMs: number
): Promise<boolean | null> {
  const prisma = getPrismaClient();
  if (!prisma) return null;
  try {
    const now = Date.now();
    const nextReset = new Date(now + windowMs);
    const result = await prisma.$transaction(async (trx) => {
      const existing = await trx.rateLimitBucket.findUnique({ where: { key } });
      if (!existing || existing.resetAt.getTime() < now) {
        await trx.rateLimitBucket.upsert({
          where: { key },
          create: { key, count: 1, resetAt: nextReset },
          update: { count: 1, resetAt: nextReset },
        });
        return true;
      }
      if (existing.count >= maxHits) {
        return false;
      }
      await trx.rateLimitBucket.update({
        where: { key },
        data: { count: existing.count + 1 },
      });
      return true;
    });
    return result;
  } catch (err: unknown) {
    reportPrismaError('Failed distributed rate limit check in Prisma', err);
    return null;
  }
}

export async function deleteAllUserDataFromPrisma(userId: string): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.$transaction([
      prisma.oAuthAttempt.deleteMany({ where: { userId } }),
      prisma.userAttribution.deleteMany({ where: { userId } }),
      prisma.watchlist.deleteMany({ where: { userId } }),
      prisma.marketAlertRule.deleteMany({ where: { userId } }),
      prisma.trade.deleteMany({ where: { userId } }),
      prisma.financialTransaction.deleteMany({ where: { userId } }),
      prisma.journalEntry.deleteMany({ where: { userId } }),
      prisma.riskEvent.deleteMany({ where: { userId } }),
      prisma.aiUsageDaily.deleteMany({ where: { userId } }),
      prisma.auditLog.deleteMany({ where: { userId } }),
      prisma.profile.deleteMany({ where: { id: userId } }),
    ]);
  } catch (err: unknown) {
    reportPrismaError('Failed to delete user data from Prisma', err, { userId });
  }
}

export interface HydratedWorkspacePayload {
  user: StoredAuthUser;
  preferences?: UserPreferences;
  subscription?: StoredSubscription;
  riskLimit?: RiskLimitConfig;
  strategies: StrategyRecord[];
  bots: BotRecord[];
  trades: TradeRecord[];
  financialTransactions: FinancialTransactionRecord[];
  notifications: NotificationRecord[];
  journalEntries: JournalEntryRecord[];
  supportTickets: SupportTicketRecord[];
  riskEvents: RiskEventRecord[];
  marketAlerts: MarketAlertRule[];
  watchlistSymbols?: string[];
  watchlistGroups?: WatchlistGroup[];
  attribution?: UserAttributionRecord;
}

export async function fetchFullWorkspaceFromPrisma(userId: string, strict = false): Promise<HydratedWorkspacePayload | null> {
  const prisma = getPrismaClient();
  if (!prisma) {
    if (strict) throw new Error('PostgreSQL is unavailable during workspace hydration.');
    return null;
  }
  try {
    const profile = await prisma.profile.findUnique({
      where: { id: userId },
      include: {
        preferences: true,
        subscriptions: true,
        riskLimit: true,
        strategies: { orderBy: { createdAt: 'desc' } },
        bots: { orderBy: { createdAt: 'desc' } },
        notifications: { orderBy: { createdAt: 'desc' }, take: 200 },
        supportTickets: { orderBy: { updatedAt: 'desc' } },
      },
    });
    if (!profile || profile.status === 'DELETED') return null;

    const [
      recentTrades,
      unsettledTrades,
      financialTransactions,
      journalEntries,
      riskEvents,
      marketAlerts,
      watchlist,
      attribution,
    ] = await Promise.all([
      prisma.trade.findMany({ where: { userId }, orderBy: { openedAt: 'desc' }, take: 500 }),
      prisma.trade.findMany({ where: { userId, status: { in: ['OPEN', 'UNCERTAIN'] } }, orderBy: { openedAt: 'desc' } }),
      prisma.financialTransaction.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 300 }),
      prisma.journalEntry.findMany({ where: { userId }, orderBy: { updatedAt: 'desc' } }),
      prisma.riskEvent.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 200 }),
      prisma.marketAlertRule.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } }),
      prisma.watchlist.findUnique({ where: { userId } }),
      prisma.userAttribution.findUnique({ where: { userId } }),
    ]);

    const trades = Array.from(new Map([...recentTrades, ...unsettledTrades].map((trade) => [trade.id, trade])).values());
    const user: StoredAuthUser = {
      id: profile.id,
      email: profile.email,
      fullName: profile.fullName || profile.email || profile.id,
      role: profile.role as UserRole,
      status: profile.status as UserStatus,
      emailVerified: profile.emailVerified,
      mfaEnabled: profile.mfaEnabled,
      mfaSecretEncrypted: profile.mfaSecretEncrypted ?? undefined,
      emailVerificationTokenHash: profile.emailVerificationTokenHash ?? undefined,
      country: profile.country || 'GLOBAL',
      passwordHash: profile.passwordHash || '',
      createdAt: profile.createdAt.toISOString(),
      updatedAt: profile.updatedAt.toISOString(),
      lastLoginAt: profile.lastLoginAt?.toISOString(),
    };

    const preferences: UserPreferences | undefined = profile.preferences
      ? {
          userId: profile.preferences.userId,
          theme: (profile.preferences.theme as UserPreferences['theme']) || 'system',
          defaultSymbol: profile.preferences.defaultSymbol,
          defaultTimeframe: profile.preferences.defaultTimeframe,
          notifyTrades: profile.preferences.notifyTrades,
          notifyBots: profile.preferences.notifyBots,
          notifyRisk: profile.preferences.notifyRisk,
          notifyFinancial: profile.preferences.notifyFinancial,
          notifySecurity: profile.preferences.notifySecurity,
          notifySignals: profile.preferences.notifySignals,
          emailNotifications: profile.preferences.emailNotifications,
          telegramChatId: profile.preferences.telegramChatId ?? undefined,
          quietHoursEnabled: profile.preferences.quietHoursEnabled,
          quietStartUtc: profile.preferences.quietStartUtc ?? undefined,
          quietEndUtc: profile.preferences.quietEndUtc ?? undefined,
          digestFrequency: (profile.preferences.digestFrequency as UserPreferences['digestFrequency']) ?? undefined,
          dashboardWidgets: Array.isArray(profile.preferences.dashboardWidgets)
            ? (profile.preferences.dashboardWidgets as string[])
            : undefined,
          onboardingCompletedSteps: Array.isArray(profile.preferences.onboardingCompletedSteps)
            ? (profile.preferences.onboardingCompletedSteps as string[])
            : undefined,
          onboardingDismissed: profile.preferences.onboardingDismissed,
        }
      : undefined;

    const latestSub = profile.subscriptions[0];
    const subscription: StoredSubscription | undefined = latestSub
      ? {
          userId,
          planId: (latestSub.planId as PlanId) || 'free',
          status: (latestSub.status as StoredSubscription['status']) || 'ACTIVE',
          providerRef: latestSub.providerRef ?? undefined,
          updatedAt: latestSub.updatedAt.toISOString(),
        }
      : undefined;

    const riskLimit: RiskLimitConfig | undefined = profile.riskLimit
      ? {
          userId,
          maxStakePerTrade: Number(profile.riskLimit.maxStakePerTrade),
          maxDailyLoss: Number(profile.riskLimit.maxDailyLoss),
          maxDrawdownPct: Number(profile.riskLimit.maxDrawdownPct),
          maxOpenExposure: Number(profile.riskLimit.maxOpenExposure),
          maxConcurrentTrades: profile.riskLimit.maxConcurrentTrades,
          maxConsecutiveLosses: profile.riskLimit.maxConsecutiveLoss,
          cooldownSeconds: profile.riskLimit.cooldownSeconds,
          scheduleStartUtc: profile.riskLimit.scheduleStartUtc,
          scheduleEndUtc: profile.riskLimit.scheduleEndUtc,
          realAutomationEnabled: profile.riskLimit.realAutomationEnabled,
          emergencyStopActive: profile.riskLimit.emergencyStopActive,
          updatedAt: profile.riskLimit.updatedAt.toISOString(),
        }
      : undefined;

    return {
      user,
      preferences,
      subscription,
      riskLimit,
      strategies: profile.strategies.map((s) => ({
        id: s.id,
        userId: s.userId,
        name: s.name,
        templateKey: s.templateKey as StrategyTemplateKey,
        description: s.description,
        dsl: s.dslDefinition as unknown as StrategyDSL,
        version: s.version,
        parentStrategyId: s.parentStrategyId ?? undefined,
        createdAt: s.createdAt.toISOString(),
        updatedAt: s.updatedAt.toISOString(),
      })),
      bots: profile.bots.map((b) => ({
        id: b.id,
        userId: b.userId,
        config: b.config as unknown as BotConfig,
        state: b.state as BotLifecycleState,
        haltReason: b.haltReason ?? undefined,
        tradesCount: b.tradesCount,
        paperTradesCount: b.paperTradesCount,
        winsCount: b.winsCount,
        lossesCount: b.lossesCount,
        consecutiveLosses: b.consecutiveLosses,
        realizedPnl: Number(b.realizedPnl),
        lastExecutionAt: b.lastExecutionAt?.toISOString(),
        createdAt: b.createdAt.toISOString(),
        updatedAt: b.updatedAt.toISOString(),
      })),
      trades: trades.map((t) => ({
        id: t.id,
        userId: t.userId,
        botId: t.botId ?? undefined,
        accountLoginId: t.accountLoginId,
        accountMode: t.accountMode === 'real' ? 'real' : 'demo',
        symbol: t.symbol,
        contractType: t.contractType,
        contractId: t.contractId ?? undefined,
        transactionRef: t.transactionRef ?? undefined,
        stake: Number(t.stake),
        payout: Number(t.payout),
        profit: Number(t.profit),
        entrySpot: t.entrySpot !== null ? Number(t.entrySpot) : undefined,
        exitSpot: t.exitSpot !== null ? Number(t.exitSpot) : undefined,
        status: t.status as TradeRecord['status'],
        executionSource: t.executionSource as TradeRecord['executionSource'],
        openedAt: t.openedAt.toISOString(),
        settledAt: t.settledAt?.toISOString(),
      })),
      financialTransactions: financialTransactions.map((tx) => ({
        id: tx.id,
        userId: tx.userId,
        accountLoginId: tx.accountLoginId,
        idempotencyKey: tx.idempotencyKey,
        txType: tx.txType as FinancialTransactionRecord['txType'],
        method: tx.method,
        currency: tx.currency,
        amount: Number(tx.amount),
        fee: Number(tx.fee),
        status: tx.status as FinancialTransactionRecord['status'],
        providerReference: tx.providerReference,
        cashierUrl: tx.cashierUrl ?? undefined,
        note: tx.note ?? undefined,
        createdAt: tx.createdAt.toISOString(),
        finalizedAt: tx.finalizedAt?.toISOString(),
      })),
      notifications: profile.notifications.map((n) => ({
        id: n.id,
        userId: n.userId,
        category: n.category as NotificationRecord['category'],
        title: n.title,
        message: n.message,
        read: n.read,
        createdAt: n.createdAt.toISOString(),
      })),
      journalEntries: journalEntries.map((j) => ({
        id: j.id,
        userId: j.userId,
        tradeId: j.tradeId ?? undefined,
        title: j.title,
        notes: j.notes,
        strategyTag: j.strategyTag,
        marketObservation: j.marketObservation,
        reflection: j.reflection,
        createdAt: j.createdAt.toISOString(),
        updatedAt: j.updatedAt.toISOString(),
      })),
      supportTickets: profile.supportTickets.map((t) => ({
        id: t.id,
        userId: t.userId,
        subject: t.subject,
        category: t.category,
        priority: t.priority as SupportTicketRecord['priority'],
        status: t.status as SupportTicketRecord['status'],
        messages: (t.messages as unknown as SupportTicketRecord['messages']) || [],
        createdAt: t.createdAt.toISOString(),
        updatedAt: t.updatedAt.toISOString(),
      })),
      riskEvents: riskEvents.map((e) => ({
        id: e.id,
        userId: e.userId,
        botId: e.botId ?? undefined,
        decision: e.decision as RiskEventRecord['decision'],
        ruleCode: e.ruleCode,
        reason: e.reason,
        symbol: e.symbol ?? undefined,
        stake: e.stake !== null ? Number(e.stake) : undefined,
        createdAt: e.createdAt.toISOString(),
      })),
      marketAlerts: marketAlerts.map((a) => ({
        id: a.id,
        userId: a.userId,
        symbol: a.symbol,
        conditionType: a.conditionType as MarketAlertRule['conditionType'],
        threshold: Number(a.threshold),
        active: a.active,
        lastTriggeredAt: a.lastTriggeredAt?.toISOString(),
        createdAt: a.createdAt.toISOString(),
      })),
      watchlistSymbols: watchlist && Array.isArray(watchlist.symbols) ? (watchlist.symbols as string[]) : undefined,
      watchlistGroups: watchlist && Array.isArray(watchlist.groups) ? (watchlist.groups as unknown as WatchlistGroup[]) : undefined,
      attribution: attribution
        ? {
            userId: attribution.userId,
            firstTouch: (attribution.firstTouch as unknown as AttributionParams) || {},
            referralCode: attribution.referralCode,
            referredByCode: attribution.referredByCode ?? undefined,
            derivPartnerReferral:
              (attribution.derivPartnerReferral as unknown as UserAttributionRecord['derivPartnerReferral']) ?? undefined,
          }
        : undefined,
    };
  } catch (err: unknown) {
    reportPrismaError('Failed to fetch full workspace from Prisma', err, { userId });
    if (strict) throw err;
    return null;
  }
}

export async function findUserIdByEmailInPrisma(email: string): Promise<string | null> {
  const prisma = getPrismaClient();
  if (!prisma) return null;
  try {
    const clean = email.trim().toLowerCase();
    if (!clean) return null;
    const profile = await prisma.profile.findFirst({
      where: { email: clean, status: { not: 'DELETED' } },
      select: { id: true },
    });
    return profile?.id ?? null;
  } catch (err: unknown) {
    reportPrismaError('Failed looking up user by email in Prisma', err);
    return null;
  }
}

export async function findUserIdByDerivAccountsInPrisma(loginIds: string[]): Promise<string | null> {
  const prisma = getPrismaClient();
  if (!prisma) return null;
  try {
    const normalized = Array.from(new Set(loginIds.map((id) => id.trim()).filter(Boolean)));
    if (normalized.length === 0) return null;
    const acc = await prisma.derivAccount.findFirst({
      where: { loginId: { in: normalized } },
      select: { userId: true },
    });
    if (acc?.userId) return acc.userId;
    const conn = await prisma.derivConnection.findFirst({
      where: { primaryLoginId: { in: normalized } },
      select: { userId: true },
    });
    return conn?.userId ?? null;
  } catch (err: unknown) {
    reportPrismaError('Failed looking up user by Deriv accounts in Prisma', err);
    return null;
  }
}

export async function listActiveBootUserIdsFromPrisma(strict = false): Promise<string[]> {
  const prisma = getPrismaClient();
  if (!prisma) {
    if (strict) throw new Error('PostgreSQL is unavailable while listing active workspaces.');
    return [];
  }
  try {
    const [botUsers, alertUsers, tradeUsers] = await Promise.all([
      prisma.bot.findMany({
        where: { state: { in: ['RUNNING', 'READY', 'REQUIRES_REAUTHORIZATION'] } },
        select: { userId: true },
        distinct: ['userId'],
      }),
      prisma.marketAlertRule.findMany({
        where: { active: true },
        select: { userId: true },
        distinct: ['userId'],
      }),
      prisma.trade.findMany({
        where: { status: { in: ['OPEN', 'UNCERTAIN'] } },
        select: { userId: true },
        distinct: ['userId'],
      }),
    ]);
    return Array.from(new Set([...botUsers.map((b) => b.userId), ...alertUsers.map((a) => a.userId), ...tradeUsers.map((t) => t.userId)]));
  } catch (err: unknown) {
    reportPrismaError('Failed listing active boot users from Prisma', err);
    if (strict) throw err;
    return [];
  }
}

export async function fetchSignalsFromPrisma(strict = false): Promise<SignalRecord[]> {
  const prisma = getPrismaClient();
  if (!prisma) {
    if (strict) throw new Error('PostgreSQL is unavailable during signal hydration.');
    return [];
  }
  try {
    const rows = await prisma.signalRecord.findMany({ orderBy: { updatedAt: 'desc' }, take: 150 });
    return rows.map((r) => ({
      id: r.id,
      symbol: r.symbol,
      displayName: r.displayName,
      timeframe: r.timeframe,
      direction: r.direction as SignalRecord['direction'],
      classification: r.classification as SignalRecord['classification'],
      state: r.state as SignalRecord['state'],
      ruleName: r.ruleName,
      rationale: r.rationale,
      entryPrice: r.entryPrice !== null ? Number(r.entryPrice) : undefined,
      invalidationLevel: r.invalidationLevel !== null ? Number(r.invalidationLevel) : undefined,
      indicators: (r.indicators as SignalRecord['indicators']) || {},
      detectedAt: r.detectedAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
    }));
  } catch (err: unknown) {
    reportPrismaError('Failed fetching signals from Prisma', err);
    if (strict) throw err;
    return [];
  }
}
