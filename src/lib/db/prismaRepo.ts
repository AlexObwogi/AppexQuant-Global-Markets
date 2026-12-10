import { Prisma } from '@prisma/client';
import { getPrismaClient, reportPrismaError } from './client.ts';
import { logger } from '../../server/services/logger.ts';
import type {
  AttributionParams,
  AuditLogRecord,
  BotConfig,
  BotLifecycleState,
  BotRecord,
  DerivConnectionStatus,
  JournalEntryRecord,
  MarketAlertRule,
  MarkupStatisticRecord,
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
  StoredDerivConnection,
  StoredOAuthTransaction,
  StoredSession,
  StoredSubscription,
} from '../../server/store/persistence.ts';

function toJsonInput(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

export function sanitizeStoredUserText(
  value: string | null | undefined,
  kind: 'fullName' | 'email' | 'country'
): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (kind === 'fullName' && trimmed === 'Trader') return null;
  if (kind === 'country' && trimmed.toUpperCase() === 'GLOBAL') return null;
  if (kind === 'email' && /^deriv_.*@deriv\.quantis\.app$/i.test(trimmed)) return null;
  return trimmed;
}

export async function syncUserToPrisma(user: StoredAuthUser): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    const cleanCountry = sanitizeStoredUserText(user.country, 'country');
    await prisma.profile.upsert({
      where: { id: user.id },
      create: {
        id: user.id,
        derivSub: user.derivSub ?? null,
        email: sanitizeStoredUserText(user.email, 'email'),
        fullName: sanitizeStoredUserText(user.fullName, 'fullName'),
        role: (user.role as 'USER' | 'ADMIN' | 'SUPER_ADMIN' | 'SUPPORT' | 'MODERATOR') || 'USER',
        status: (user.status as 'ACTIVE' | 'SUSPENDED' | 'PENDING_VERIFICATION' | 'DELETED') || 'ACTIVE',
        country: cleanCountry ? cleanCountry.slice(0, 8) : null,
        createdAt: new Date(user.createdAt),
        lastLoginAt: user.lastLoginAt ? new Date(user.lastLoginAt) : null,
      },
      update: {
        ...(user.derivSub !== undefined ? { derivSub: user.derivSub } : {}),
        email: sanitizeStoredUserText(user.email, 'email'),
        fullName: sanitizeStoredUserText(user.fullName, 'fullName'),
        role: (user.role as 'USER' | 'ADMIN' | 'SUPER_ADMIN' | 'SUPPORT' | 'MODERATOR') || 'USER',
        status: (user.status as 'ACTIVE' | 'SUSPENDED' | 'PENDING_VERIFICATION' | 'DELETED') || 'ACTIVE',
        country: cleanCountry ? cleanCountry.slice(0, 8) : null,
        lastLoginAt: user.lastLoginAt ? new Date(user.lastLoginAt) : undefined,
      },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to persist user profile to Prisma', err, { userId: user.id });
    if (process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL)) {
      throw err instanceof Error ? err : new Error('Failed to persist user profile to database.');
    }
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

export async function createSessionInPrisma(session: StoredSession): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.session.create({
      data: {
        id: session.id,
        userId: session.userId,
        csrfToken: session.csrfToken,
        createdAt: new Date(session.createdAt),
        lastSeenAt: new Date(session.lastSeenAt),
        expiresAt: new Date(session.expiresAt),
        ipHash: session.ipHash ?? null,
        userAgentHash: session.userAgentHash ?? null,
        revokedAt: session.revokedAt ? new Date(session.revokedAt) : null,
      },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to create session in Prisma', err, { userId: session.userId });
    if (process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL)) {
      throw err instanceof Error ? err : new Error('Failed to create session in database.');
    }
  }
}

export async function getSessionInPrisma(sid: string): Promise<StoredSession | null> {
  const prisma = getPrismaClient();
  if (!prisma) return null;
  try {
    const row = await prisma.session.findUnique({ where: { id: sid } });
    if (!row) return null;
    return {
      id: row.id,
      userId: row.userId,
      csrfToken: row.csrfToken,
      createdAt: row.createdAt.toISOString(),
      lastSeenAt: row.lastSeenAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      ipHash: row.ipHash,
      userAgentHash: row.userAgentHash,
      revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    };
  } catch (err: unknown) {
    reportPrismaError('Failed reading session from Prisma', err);
    return null;
  }
}

export async function touchSessionInPrisma(sid: string, lastSeenAt: Date): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.session.updateMany({
      where: { id: sid, revokedAt: null },
      data: { lastSeenAt },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed updating session lastSeenAt in Prisma', err);
  }
}

export async function revokeSessionInPrisma(sid: string): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    const now = new Date();
    await Promise.all([
      prisma.session.updateMany({
        where: { id: sid, revokedAt: null },
        data: { revokedAt: now },
      }),
      prisma.revokedSession.upsert({
        where: { sid },
        create: { sid, revokedAt: now },
        update: { revokedAt: now },
      }),
    ]);
  } catch (err: unknown) {
    reportPrismaError('Failed to revoke session in Prisma', err);
  }
}

export async function revokeUserSessionsInPrisma(userId: string): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed revoking user sessions in Prisma', err, { userId });
  }
}

export async function isSessionRevokedInPrisma(sid: string): Promise<boolean> {
  const prisma = getPrismaClient();
  if (!prisma) return false;
  try {
    const [revokedRow, sessionRow] = await Promise.all([
      prisma.revokedSession.findUnique({ where: { sid } }),
      prisma.session.findUnique({ where: { id: sid }, select: { revokedAt: true, expiresAt: true } }),
    ]);
    if (revokedRow) return true;
    if (sessionRow && (sessionRow.revokedAt !== null || sessionRow.expiresAt.getTime() <= Date.now())) {
      return true;
    }
    return false;
  } catch (err: unknown) {
    reportPrismaError('Failed checking revoked session in Prisma', err);
    return false;
  }
}

function mapPrismaOAuthTx(row: {
  stateHash: string;
  correlationId: string;
  codeVerifier: string;
  redirectUri: string;
  origin: string | null;
  action: string;
  destination: string;
  userId: string | null;
  browserBindHash: string | null;
  status: string;
  sessionId: string | null;
  attribution: unknown;
  createdAt: Date;
  expiresAt: Date;
  completedAt: Date | null;
}): StoredOAuthTransaction {
  return {
    stateHash: row.stateHash,
    correlationId: row.correlationId,
    codeVerifier: row.codeVerifier,
    redirectUri: row.redirectUri,
    origin: row.origin ?? undefined,
    action: row.action === 'signup' ? 'signup' : 'connect',
    destination: row.destination,
    userId: row.userId ?? undefined,
    browserBindHash: row.browserBindHash ?? undefined,
    status: (row.status as StoredOAuthTransaction['status']) || 'PENDING',
    sessionId: row.sessionId ?? undefined,
    attribution: (row.attribution as AttributionParams | null) ?? undefined,
    createdAt: row.createdAt.getTime(),
    expiresAt: row.expiresAt.getTime(),
    completedAt: row.completedAt ? row.completedAt.getTime() : undefined,
  };
}

export async function saveOAuthTransactionInPrisma(tx: StoredOAuthTransaction): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    const now = Date.now();
    await prisma.oAuthTransaction
      .deleteMany({
        where: {
          expiresAt: { lt: new Date(now) },
        },
      })
      .catch(() => {});

    await prisma.oAuthTransaction.upsert({
      where: { stateHash: tx.stateHash },
      create: {
        stateHash: tx.stateHash,
        correlationId: tx.correlationId,
        codeVerifier: tx.codeVerifier,
        redirectUri: tx.redirectUri,
        origin: tx.origin ?? null,
        action: tx.action,
        destination: tx.destination,
        userId: tx.userId ?? null,
        browserBindHash: tx.browserBindHash ?? null,
        status: tx.status || 'PENDING',
        sessionId: tx.sessionId ?? null,
        attribution: tx.attribution ? toJsonInput(tx.attribution) : Prisma.JsonNull,
        createdAt: new Date(tx.createdAt),
        expiresAt: new Date(tx.expiresAt || tx.createdAt + 10 * 60 * 1000),
        completedAt: tx.completedAt ? new Date(tx.completedAt) : null,
      },
      update: {
        codeVerifier: tx.codeVerifier,
        redirectUri: tx.redirectUri,
        origin: tx.origin ?? null,
        destination: tx.destination,
        userId: tx.userId ?? null,
        browserBindHash: tx.browserBindHash ?? null,
        status: tx.status || 'PENDING',
        sessionId: tx.sessionId ?? null,
        expiresAt: new Date(tx.expiresAt || tx.createdAt + 10 * 60 * 1000),
        completedAt: tx.completedAt ? new Date(tx.completedAt) : null,
      },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to persist OAuth transaction to Prisma', err, { correlationId: tx.correlationId });
    if (process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL)) {
      throw err instanceof Error ? err : new Error('Failed to save OAuth transaction to database.');
    }
  }
}

export type ClaimOAuthTransactionResult =
  | { outcome: 'NOT_FOUND' }
  | { outcome: 'EXPIRED'; tx: StoredOAuthTransaction }
  | { outcome: 'ALREADY_SUCCESS'; tx: StoredOAuthTransaction }
  | { outcome: 'REPLAY_BLOCKED'; tx: StoredOAuthTransaction }
  | { outcome: 'CLAIMED'; tx: StoredOAuthTransaction };

export async function claimOAuthTransactionInPrisma(stateHash: string): Promise<ClaimOAuthTransactionResult | null> {
  const prisma = getPrismaClient();
  if (!prisma) return null;
  try {
    return await prisma.$transaction(async (trx) => {
      const existing = await trx.oAuthTransaction.findUnique({ where: { stateHash } });
      if (!existing) {
        return { outcome: 'NOT_FOUND' };
      }
      const mapped = mapPrismaOAuthTx(existing);
      if (existing.status === 'SUCCESS') {
        return { outcome: 'ALREADY_SUCCESS', tx: mapped };
      }
      if (existing.status !== 'PENDING') {
        return { outcome: 'REPLAY_BLOCKED', tx: mapped };
      }
      if (existing.expiresAt.getTime() < Date.now()) {
        await trx.oAuthTransaction.update({
          where: { stateHash },
          data: { status: 'FAILED', completedAt: new Date() },
        });
        return { outcome: 'EXPIRED', tx: { ...mapped, status: 'FAILED' } };
      }
      const res = await trx.oAuthTransaction.updateMany({
        where: { stateHash, status: 'PENDING' },
        data: { status: 'PROCESSING' },
      });
      if (res.count !== 1) {
        return { outcome: 'REPLAY_BLOCKED', tx: mapped };
      }
      return { outcome: 'CLAIMED', tx: { ...mapped, status: 'PROCESSING' } };
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to claim OAuth transaction in Prisma', err);
    return null;
  }
}

export async function completeOAuthTransactionInPrisma(
  stateHash: string,
  outcome: { status: 'SUCCESS' | 'FAILED'; sessionId?: string | null; userId?: string | null }
): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    const now = new Date();
    const replayExpiresAt = outcome.status === 'SUCCESS' ? new Date(now.getTime() + 2 * 60 * 1000) : now;
    await prisma.oAuthTransaction.updateMany({
      where: { stateHash },
      data: {
        status: outcome.status,
        sessionId: outcome.sessionId ?? null,
        ...(outcome.userId ? { userId: outcome.userId } : {}),
        completedAt: now,
        expiresAt: replayExpiresAt,
      },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed completing OAuth transaction in Prisma', err);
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

export async function fetchLatestOAuthAttemptsFromPrisma(limit = 50): Promise<OAuthAttemptLog[]> {
  const prisma = getPrismaClient();
  if (!prisma) return [];
  try {
    const rows = await prisma.oAuthAttempt.findMany({
      orderBy: { createdAt: 'desc' },
      take: Math.min(200, Math.max(1, limit)),
    });
    return rows.map((r) => ({
      correlationId: r.correlationId,
      userId: r.userId ?? undefined,
      action: r.action === 'signup' ? 'signup' : 'connect',
      stage: r.stage as OAuthAttemptLog['stage'],
      success: r.success,
      errorCode: r.errorCode ?? undefined,
      errorMessage: r.errorMessage ?? undefined,
      redirectUri: r.redirectUri,
      createdAt: r.createdAt.toISOString(),
    }));
  } catch (err: unknown) {
    reportPrismaError('Failed fetching OAuth attempts from Prisma', err);
    return [];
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
        signupInitiatedOnQuantis: Boolean(record.signupInitiatedOnQuantis),
        verificationStatus: record.verificationStatus || 'UNVERIFIED',
        isTaggedByDeriv: record.isTaggedByDeriv ?? null,
        checkedAt: record.checkedAt ? new Date(record.checkedAt) : null,
        derivPartnerReferral: record.derivPartnerReferral ? toJsonInput(record.derivPartnerReferral) : Prisma.JsonNull,
      },
      update: {
        firstTouch: toJsonInput(record.firstTouch),
        referredByCode: record.referredByCode ?? null,
        ...(record.signupInitiatedOnQuantis !== undefined
          ? { signupInitiatedOnQuantis: Boolean(record.signupInitiatedOnQuantis) }
          : {}),
        ...(record.verificationStatus ? { verificationStatus: record.verificationStatus } : {}),
        ...(record.isTaggedByDeriv !== undefined ? { isTaggedByDeriv: record.isTaggedByDeriv } : {}),
        ...(record.checkedAt !== undefined
          ? { checkedAt: record.checkedAt ? new Date(record.checkedAt) : null }
          : {}),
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
        runnerMode: bot.config.runnerMode ?? null,
        digitConfig: bot.config.digitTrigger ? toJsonInput(bot.config.digitTrigger) : Prisma.JsonNull,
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
        runnerMode: bot.config.runnerMode ?? null,
        digitConfig: bot.config.digitTrigger ? toJsonInput(bot.config.digitTrigger) : Prisma.JsonNull,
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

export function computeTradeExpiresAt(
  openedAt: string | Date,
  duration: number,
  durationUnit: 't' | 's' | 'm',
  symbol?: string
): string {
  const openedMs = openedAt instanceof Date ? openedAt.getTime() : new Date(openedAt).getTime();
  const safeBase = Number.isFinite(openedMs) ? openedMs : Date.now();
  const safeDur = Math.max(1, Number.isFinite(duration) ? Math.floor(duration) : 1);
  let deltaMs: number;
  if (durationUnit === 'm') {
    deltaMs = safeDur * 60_000;
  } else if (durationUnit === 's') {
    deltaMs = safeDur * 1_000;
  } else {
    // Conservative tick-to-wallclock estimate: 1HZ ticks resolve ~1s/tick, standard synthetics/forex ~2s/tick
    const msPerTick = symbol?.toUpperCase().startsWith('1HZ') ? 1_000 : 2_000;
    deltaMs = Math.max(2_000, safeDur * msPerTick);
  }
  return new Date(safeBase + deltaMs).toISOString();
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
        strategyId: trade.strategyId ?? null,
        accountLoginId: trade.accountLoginId,
        accountMode: trade.accountMode,
        symbol: trade.symbol,
        contractType: trade.contractType,
        contractId: trade.contractId ?? null,
        transactionRef: trade.transactionRef ?? null,
        barrier: trade.barrier ?? null,
        targetDigit: trade.targetDigit ?? null,
        stake: trade.stake,
        buyPrice: trade.buyPrice ?? null,
        currency: trade.currency ?? null,
        markupPct: trade.markupPct ?? null,
        markupEstimate: trade.markupEstimate ?? null,
        payout: trade.payout,
        profit: trade.profit,
        entrySpot: trade.entrySpot ?? null,
        exitSpot: trade.exitSpot ?? null,
        status: trade.status,
        executionSource: trade.executionSource,
        openedAt: new Date(trade.openedAt),
        expiresAt: trade.expiresAt ? new Date(trade.expiresAt) : null,
        settledAt: trade.settledAt ? new Date(trade.settledAt) : null,
        reconciledAt: trade.reconciledAt ? new Date(trade.reconciledAt) : null,
      },
      update: {
        payout: trade.payout,
        profit: trade.profit,
        barrier: trade.barrier ?? undefined,
        targetDigit: trade.targetDigit ?? undefined,
        buyPrice: trade.buyPrice ?? undefined,
        currency: trade.currency ?? undefined,
        markupPct: trade.markupPct ?? undefined,
        markupEstimate: trade.markupEstimate ?? undefined,
        exitSpot: trade.exitSpot ?? null,
        status: trade.status,
        expiresAt: trade.expiresAt ? new Date(trade.expiresAt) : undefined,
        settledAt: trade.settledAt ? new Date(trade.settledAt) : null,
        reconciledAt: trade.reconciledAt ? new Date(trade.reconciledAt) : undefined,
      },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed to persist trade to Prisma', err, { tradeId: trade.id });
  }
}

export async function settleTradeInPrisma(
  trade: TradeRecord,
  expectedStatuses: TradeRecord['status'][]
): Promise<boolean> {
  const prisma = getPrismaClient();
  if (!prisma) return true;
  try {
    const res = await prisma.trade.updateMany({
      where: {
        id: trade.id,
        status: { in: expectedStatuses },
      },
      data: {
        status: trade.status,
        payout: trade.payout,
        profit: trade.profit,
        ...(trade.markupEstimate !== undefined ? { markupEstimate: trade.markupEstimate } : {}),
        exitSpot: trade.exitSpot ?? null,
        settledAt: trade.settledAt ? new Date(trade.settledAt) : null,
        reconciledAt: trade.reconciledAt ? new Date(trade.reconciledAt) : new Date(),
      },
    });
    return res.count === 1;
  } catch (err: unknown) {
    reportPrismaError('Failed atomic trade settlement update in Prisma', err, { tradeId: trade.id });
    return false;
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

let lastRateLimitFallbackWarnAt = 0;

export async function checkDistributedRateLimitInPrisma(
  key: string,
  maxHits: number,
  windowMs: number
): Promise<boolean | null> {
  const prisma = getPrismaClient();
  if (!prisma) return null;
  try {
    const nextReset = new Date(Date.now() + windowMs);
    const rows = await prisma.$queryRaw<Array<{ count: number | bigint; reset_at: Date }>>`
      INSERT INTO rate_limit_buckets ("key", "count", "reset_at")
      VALUES (${key}, 1, ${nextReset})
      ON CONFLICT ("key") DO UPDATE
      SET
        "count" = CASE WHEN rate_limit_buckets."reset_at" <= NOW() THEN 1 ELSE rate_limit_buckets."count" + 1 END,
        "reset_at" = CASE WHEN rate_limit_buckets."reset_at" <= NOW() THEN ${nextReset} ELSE rate_limit_buckets."reset_at" END
      RETURNING "count", "reset_at"
    `;
    const count = Number(rows?.[0]?.count ?? 0);
    return count <= maxHits;
  } catch (err: unknown) {
    const now = Date.now();
    if (now - lastRateLimitFallbackWarnAt >= 60_000) {
      lastRateLimitFallbackWarnAt = now;
      logger.warn('Distributed PostgreSQL rate limiter failed open to in-memory fallback', {
        error: err instanceof Error ? err.message : 'Unknown rate limit DB error',
      });
    }
    reportPrismaError('Failed distributed rate limit check in Prisma', err);
    return null;
  }
}

export async function deleteAllUserDataFromPrisma(userId: string): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.$transaction([
      prisma.session.deleteMany({ where: { userId } }),
      prisma.oAuthAttempt.deleteMany({ where: { userId } }),
      prisma.userAttribution.deleteMany({ where: { userId } }),
      prisma.watchlist.deleteMany({ where: { userId } }),
      prisma.marketAlertRule.deleteMany({ where: { userId } }),
      prisma.trade.deleteMany({ where: { userId } }),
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
  notifications: NotificationRecord[];
  journalEntries: JournalEntryRecord[];
  supportTickets: SupportTicketRecord[];
  riskEvents: RiskEventRecord[];
  marketAlerts: MarketAlertRule[];
  watchlistSymbols?: string[];
  watchlistGroups?: WatchlistGroup[];
  attribution?: UserAttributionRecord;
}

export async function fetchFullWorkspaceFromPrisma(userId: string): Promise<HydratedWorkspacePayload | null> {
  const prisma = getPrismaClient();
  if (!prisma) return null;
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
      trades,
      journalEntries,
      riskEvents,
      marketAlerts,
      watchlist,
      attribution,
    ] = await Promise.all([
      prisma.trade.findMany({ where: { userId }, orderBy: { openedAt: 'desc' }, take: 500 }),
      prisma.journalEntry.findMany({ where: { userId }, orderBy: { updatedAt: 'desc' } }),
      prisma.riskEvent.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 200 }),
      prisma.marketAlertRule.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } }),
      prisma.watchlist.findUnique({ where: { userId } }),
      prisma.userAttribution.findUnique({ where: { userId } }),
    ]);

    const user: StoredAuthUser = {
      id: profile.id,
      derivSub: profile.derivSub ?? null,
      email: sanitizeStoredUserText(profile.email, 'email'),
      fullName: sanitizeStoredUserText(profile.fullName, 'fullName'),
      role: profile.role as UserRole,
      status: profile.status as UserStatus,
      country: sanitizeStoredUserText(profile.country, 'country'),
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
        strategyId: t.strategyId ?? undefined,
        accountLoginId: t.accountLoginId,
        accountMode: t.accountMode === 'real' ? 'real' : 'demo',
        symbol: t.symbol,
        contractType: t.contractType,
        contractId: t.contractId ?? undefined,
        transactionRef: t.transactionRef ?? undefined,
        barrier: t.barrier ?? undefined,
        targetDigit: t.targetDigit ?? undefined,
        stake: Number(t.stake),
        buyPrice: t.buyPrice !== null ? Number(t.buyPrice) : undefined,
        currency: t.currency ?? undefined,
        markupPct: t.markupPct !== null ? Number(t.markupPct) : undefined,
        markupEstimate: t.markupEstimate !== null ? Number(t.markupEstimate) : undefined,
        payout: Number(t.payout),
        profit: Number(t.profit),
        entrySpot: t.entrySpot !== null ? Number(t.entrySpot) : undefined,
        exitSpot: t.exitSpot !== null ? Number(t.exitSpot) : undefined,
        status: t.status as TradeRecord['status'],
        executionSource: t.executionSource as TradeRecord['executionSource'],
        openedAt: t.openedAt.toISOString(),
        expiresAt: t.expiresAt?.toISOString(),
        settledAt: t.settledAt?.toISOString(),
        reconciledAt: t.reconciledAt?.toISOString(),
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
      supportTickets: profile.supportTickets.map((t) => {
        const rawMsgs = Array.isArray(t.messages) ? (t.messages as Array<Record<string, unknown>>) : [];
        return {
          id: t.id,
          userId: t.userId,
          subject: t.subject,
          category: t.category,
          priority: t.priority as SupportTicketRecord['priority'],
          status: t.status as SupportTicketRecord['status'],
          messages: rawMsgs.map((m) => ({
            id: String(m.id || ''),
            senderRole: String(m.senderRole || 'USER'),
            senderLabel: String(m.senderLabel || m.senderEmail || 'User'),
            body: String(m.body || ''),
            createdAt: String(m.createdAt || new Date().toISOString()),
          })),
          createdAt: t.createdAt.toISOString(),
          updatedAt: t.updatedAt.toISOString(),
        };
      }),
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
            signupInitiatedOnQuantis: attribution.signupInitiatedOnQuantis,
            verificationStatus:
              (attribution.verificationStatus as UserAttributionRecord['verificationStatus']) || 'UNVERIFIED',
            isTaggedByDeriv: attribution.isTaggedByDeriv ?? null,
            checkedAt: attribution.checkedAt?.toISOString(),
            derivPartnerReferral:
              (attribution.derivPartnerReferral as unknown as UserAttributionRecord['derivPartnerReferral']) ?? undefined,
          }
        : undefined,
    };
  } catch (err: unknown) {
    reportPrismaError('Failed to fetch full workspace from Prisma', err, { userId });
    return null;
  }
}

export async function findUserIdByDerivSubInPrisma(derivSub: string): Promise<string | null> {
  const prisma = getPrismaClient();
  if (!prisma) return null;
  try {
    const clean = derivSub.trim();
    if (!clean) return null;
    const profile = await prisma.profile.findFirst({
      where: { derivSub: clean, status: { not: 'DELETED' } },
      select: { id: true },
    });
    return profile?.id ?? null;
  } catch (err: unknown) {
    reportPrismaError('Failed looking up user by derivSub in Prisma', err);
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

export async function findAllUserIdsByDerivAccountsInPrisma(loginIds: string[]): Promise<string[]> {
  const prisma = getPrismaClient();
  if (!prisma) return [];
  try {
    const normalized = Array.from(new Set(loginIds.map((id) => id.trim()).filter(Boolean)));
    if (normalized.length === 0) return [];
    const [accounts, conns] = await Promise.all([
      prisma.derivAccount.findMany({
        where: { loginId: { in: normalized }, profile: { status: { not: 'DELETED' } } },
        select: { userId: true },
        distinct: ['userId'],
      }),
      prisma.derivConnection.findMany({
        where: { primaryLoginId: { in: normalized }, profile: { status: { not: 'DELETED' } } },
        select: { userId: true },
        distinct: ['userId'],
      }),
    ]);
    return Array.from(new Set([...accounts.map((a) => a.userId), ...conns.map((c) => c.userId)]));
  } catch (err: unknown) {
    reportPrismaError('Failed looking up all users by Deriv accounts in Prisma', err);
    return [];
  }
}

export async function findUserIdByDerivAccountsInPrisma(loginIds: string[]): Promise<string | null> {
  const ids = await findAllUserIdsByDerivAccountsInPrisma(loginIds);
  return ids[0] ?? null;
}

export interface ActiveWorkspacesHydrationResult {
  workspaces: HydratedWorkspacePayload[];
  derivConnections: StoredDerivConnection[];
  counts: {
    hydratedUsers: number;
    openTrades: number;
    runningBots: number;
  };
}

export async function fetchActiveWorkspacesFromPrisma(): Promise<ActiveWorkspacesHydrationResult> {
  const prisma = getPrismaClient();
  if (!prisma) {
    throw new Error('PostgreSQL Prisma client is unavailable for startup workspace hydration.');
  }

  const [botUsers, tradeUsers, connUsers, alertUsers] = await Promise.all([
    prisma.bot.findMany({
      where: { state: { in: ['RUNNING', 'READY', 'REQUIRES_REAUTHORIZATION'] } },
      select: { userId: true },
      distinct: ['userId'],
    }),
    prisma.trade.findMany({
      where: { status: { in: ['OPEN', 'UNCERTAIN'] } },
      select: { userId: true },
      distinct: ['userId'],
    }),
    prisma.derivConnection.findMany({
      where: { status: { in: ['CONNECTED', 'CONNECTING', 'RECONNECTING'] } },
      select: { userId: true },
      distinct: ['userId'],
    }),
    prisma.marketAlertRule.findMany({
      where: { active: true },
      select: { userId: true },
      distinct: ['userId'],
    }),
  ]);

  const userIds = Array.from(
    new Set([
      ...botUsers.map((b) => b.userId),
      ...tradeUsers.map((t) => t.userId),
      ...connUsers.map((c) => c.userId),
      ...alertUsers.map((a) => a.userId),
    ])
  );

  if (userIds.length === 0) {
    return {
      workspaces: [],
      derivConnections: [],
      counts: { hydratedUsers: 0, openTrades: 0, runningBots: 0 },
    };
  }

  const recentCutoff = new Date(Date.now() - 30 * 86_400_000);
  const [
    profiles,
    preferences,
    subscriptions,
    riskLimits,
    derivConnectionsRows,
    derivAccountsRows,
    strategiesRows,
    botsRows,
    tradesRows,
    notificationsRows,
    journalRows,
    supportTicketRows,
    riskEventRows,
    marketAlertRows,
    watchlistRows,
    attributionRows,
  ] = await Promise.all([
    prisma.profile.findMany({ where: { id: { in: userIds }, status: { not: 'DELETED' } } }),
    prisma.userPreference.findMany({ where: { userId: { in: userIds } } }),
    prisma.subscription.findMany({ where: { userId: { in: userIds } }, orderBy: { updatedAt: 'desc' } }),
    prisma.riskLimit.findMany({ where: { userId: { in: userIds } } }),
    prisma.derivConnection.findMany({ where: { userId: { in: userIds } }, orderBy: { lastSyncedAt: 'desc' } }),
    prisma.derivAccount.findMany({ where: { userId: { in: userIds } } }),
    prisma.strategy.findMany({ where: { userId: { in: userIds } }, orderBy: { createdAt: 'desc' } }),
    prisma.bot.findMany({ where: { userId: { in: userIds } }, orderBy: { createdAt: 'desc' } }),
    prisma.trade.findMany({
      where: {
        userId: { in: userIds },
        OR: [{ status: { in: ['OPEN', 'UNCERTAIN'] } }, { openedAt: { gte: recentCutoff } }],
      },
      orderBy: { openedAt: 'desc' },
    }),
    prisma.notification.findMany({
      where: { userId: { in: userIds } },
      orderBy: { createdAt: 'desc' },
      take: 2500,
    }),
    prisma.journalEntry.findMany({ where: { userId: { in: userIds } }, orderBy: { updatedAt: 'desc' } }),
    prisma.supportTicket.findMany({ where: { userId: { in: userIds } }, orderBy: { updatedAt: 'desc' } }),
    prisma.riskEvent.findMany({ where: { userId: { in: userIds } }, orderBy: { createdAt: 'desc' }, take: 2500 }),
    prisma.marketAlertRule.findMany({ where: { userId: { in: userIds } }, orderBy: { createdAt: 'desc' } }),
    prisma.watchlist.findMany({ where: { userId: { in: userIds } } }),
    prisma.userAttribution.findMany({ where: { userId: { in: userIds } } }),
  ]);

  const groupMany = <T extends { userId: string }>(rows: T[]) => {
    const map = new Map<string, T[]>();
    for (const r of rows) {
      const list = map.get(r.userId);
      if (list) list.push(r);
      else map.set(r.userId, [r]);
    }
    return map;
  };

  const prefsByUser = new Map(preferences.map((p) => [p.userId, p]));
  const subsByUser = groupMany(subscriptions);
  const riskByUser = new Map(riskLimits.map((r) => [r.userId, r]));
  const connsByUser = groupMany(derivConnectionsRows);
  const accountsByUser = groupMany(derivAccountsRows);
  const strategiesByUser = groupMany(strategiesRows);
  const botsByUser = groupMany(botsRows);
  const tradesByUser = groupMany(tradesRows);
  const notifsByUser = groupMany(notificationsRows);
  const journalByUser = groupMany(journalRows);
  const ticketsByUser = groupMany(supportTicketRows);
  const riskEventsByUser = groupMany(riskEventRows);
  const alertsByUser = groupMany(marketAlertRows);
  const watchlistByUser = new Map(watchlistRows.map((w) => [w.userId, w]));
  const attrByUser = new Map(attributionRows.map((a) => [a.userId, a]));

  const workspaces: HydratedWorkspacePayload[] = [];
  const derivConnections: StoredDerivConnection[] = [];
  let openTradesCount = 0;
  let runningBotsCount = 0;

  for (const profile of profiles) {
    const uid = profile.id;
    const pref = prefsByUser.get(uid);
    const latestSub = subsByUser.get(uid)?.[0];
    const rLimit = riskByUser.get(uid);
    const wl = watchlistByUser.get(uid);
    const attr = attrByUser.get(uid);

    const userTrades: TradeRecord[] = (tradesByUser.get(uid) || []).map((t) => ({
      id: t.id,
      userId: t.userId,
      botId: t.botId ?? undefined,
      strategyId: t.strategyId ?? undefined,
      accountLoginId: t.accountLoginId,
      accountMode: t.accountMode === 'real' ? 'real' : 'demo',
      symbol: t.symbol,
      contractType: t.contractType,
      contractId: t.contractId ?? undefined,
      transactionRef: t.transactionRef ?? undefined,
      barrier: t.barrier ?? undefined,
      targetDigit: t.targetDigit ?? undefined,
      stake: Number(t.stake),
      buyPrice: t.buyPrice !== null ? Number(t.buyPrice) : undefined,
      currency: t.currency ?? undefined,
      markupPct: t.markupPct !== null ? Number(t.markupPct) : undefined,
      markupEstimate: t.markupEstimate !== null ? Number(t.markupEstimate) : undefined,
      payout: Number(t.payout),
      profit: Number(t.profit),
      entrySpot: t.entrySpot !== null ? Number(t.entrySpot) : undefined,
      exitSpot: t.exitSpot !== null ? Number(t.exitSpot) : undefined,
      status: t.status as TradeRecord['status'],
      executionSource: t.executionSource as TradeRecord['executionSource'],
      openedAt: t.openedAt.toISOString(),
      expiresAt: t.expiresAt?.toISOString(),
      settledAt: t.settledAt?.toISOString(),
      reconciledAt: t.reconciledAt?.toISOString(),
    }));
    openTradesCount += userTrades.filter((t) => t.status === 'OPEN' || t.status === 'UNCERTAIN').length;

    const userBots: BotRecord[] = (botsByUser.get(uid) || []).map((b) => ({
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
    }));
    runningBotsCount += userBots.filter((b) => b.state === 'RUNNING').length;

    workspaces.push({
      user: {
        id: profile.id,
        derivSub: profile.derivSub ?? null,
        email: sanitizeStoredUserText(profile.email, 'email'),
        fullName: sanitizeStoredUserText(profile.fullName, 'fullName'),
        role: profile.role as UserRole,
        status: profile.status as UserStatus,
        country: sanitizeStoredUserText(profile.country, 'country'),
        createdAt: profile.createdAt.toISOString(),
        updatedAt: profile.updatedAt.toISOString(),
        lastLoginAt: profile.lastLoginAt?.toISOString(),
      },
      preferences: pref
        ? {
            userId: pref.userId,
            theme: (pref.theme as UserPreferences['theme']) || 'system',
            defaultSymbol: pref.defaultSymbol,
            defaultTimeframe: pref.defaultTimeframe,
            notifyTrades: pref.notifyTrades,
            notifyBots: pref.notifyBots,
            notifyRisk: pref.notifyRisk,
            notifyFinancial: pref.notifyFinancial,
            notifySecurity: pref.notifySecurity,
            notifySignals: pref.notifySignals,
            emailNotifications: pref.emailNotifications,
            telegramChatId: pref.telegramChatId ?? undefined,
            quietHoursEnabled: pref.quietHoursEnabled,
            quietStartUtc: pref.quietStartUtc ?? undefined,
            quietEndUtc: pref.quietEndUtc ?? undefined,
            digestFrequency: (pref.digestFrequency as UserPreferences['digestFrequency']) ?? undefined,
            dashboardWidgets: Array.isArray(pref.dashboardWidgets) ? (pref.dashboardWidgets as string[]) : undefined,
            onboardingCompletedSteps: Array.isArray(pref.onboardingCompletedSteps)
              ? (pref.onboardingCompletedSteps as string[])
              : undefined,
            onboardingDismissed: pref.onboardingDismissed,
          }
        : undefined,
      subscription: latestSub
        ? {
            userId: uid,
            planId: (latestSub.planId as PlanId) || 'free',
            status: (latestSub.status as StoredSubscription['status']) || 'ACTIVE',
            providerRef: latestSub.providerRef ?? undefined,
            updatedAt: latestSub.updatedAt.toISOString(),
          }
        : undefined,
      riskLimit: rLimit
        ? {
            userId: uid,
            maxStakePerTrade: Number(rLimit.maxStakePerTrade),
            maxDailyLoss: Number(rLimit.maxDailyLoss),
            maxDrawdownPct: Number(rLimit.maxDrawdownPct),
            maxOpenExposure: Number(rLimit.maxOpenExposure),
            maxConcurrentTrades: rLimit.maxConcurrentTrades,
            maxConsecutiveLosses: rLimit.maxConsecutiveLoss,
            cooldownSeconds: rLimit.cooldownSeconds,
            scheduleStartUtc: rLimit.scheduleStartUtc,
            scheduleEndUtc: rLimit.scheduleEndUtc,
            realAutomationEnabled: rLimit.realAutomationEnabled,
            emergencyStopActive: rLimit.emergencyStopActive,
            updatedAt: rLimit.updatedAt.toISOString(),
          }
        : undefined,
      strategies: (strategiesByUser.get(uid) || []).map((s) => ({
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
      bots: userBots,
      trades: userTrades,
      notifications: (notifsByUser.get(uid) || []).map((n) => ({
        id: n.id,
        userId: n.userId,
        category: n.category as NotificationRecord['category'],
        title: n.title,
        message: n.message,
        read: n.read,
        createdAt: n.createdAt.toISOString(),
      })),
      journalEntries: (journalByUser.get(uid) || []).map((j) => ({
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
      supportTickets: (ticketsByUser.get(uid) || []).map((t) => {
        const rawMsgs = Array.isArray(t.messages) ? (t.messages as Array<Record<string, unknown>>) : [];
        return {
          id: t.id,
          userId: t.userId,
          subject: t.subject,
          category: t.category,
          priority: t.priority as SupportTicketRecord['priority'],
          status: t.status as SupportTicketRecord['status'],
          messages: rawMsgs.map((m) => ({
            id: String(m.id || ''),
            senderRole: String(m.senderRole || 'USER'),
            senderLabel: String(m.senderLabel || m.senderEmail || 'User'),
            body: String(m.body || ''),
            createdAt: String(m.createdAt || new Date().toISOString()),
          })),
          createdAt: t.createdAt.toISOString(),
          updatedAt: t.updatedAt.toISOString(),
        };
      }),
      riskEvents: (riskEventsByUser.get(uid) || []).map((e) => ({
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
      marketAlerts: (alertsByUser.get(uid) || []).map((a) => ({
        id: a.id,
        userId: a.userId,
        symbol: a.symbol,
        conditionType: a.conditionType as MarketAlertRule['conditionType'],
        threshold: Number(a.threshold),
        active: a.active,
        lastTriggeredAt: a.lastTriggeredAt?.toISOString(),
        createdAt: a.createdAt.toISOString(),
      })),
      watchlistSymbols: wl && Array.isArray(wl.symbols) ? (wl.symbols as string[]) : undefined,
      watchlistGroups: wl && Array.isArray(wl.groups) ? (wl.groups as unknown as WatchlistGroup[]) : undefined,
      attribution: attr
        ? {
            userId: attr.userId,
            firstTouch: (attr.firstTouch as unknown as AttributionParams) || {},
            referralCode: attr.referralCode,
            referredByCode: attr.referredByCode ?? undefined,
            signupInitiatedOnQuantis: attr.signupInitiatedOnQuantis,
            verificationStatus:
              (attr.verificationStatus as UserAttributionRecord['verificationStatus']) || 'UNVERIFIED',
            isTaggedByDeriv: attr.isTaggedByDeriv ?? null,
            checkedAt: attr.checkedAt?.toISOString(),
            derivPartnerReferral:
              (attr.derivPartnerReferral as unknown as UserAttributionRecord['derivPartnerReferral']) ?? undefined,
          }
        : undefined,
    });

    const latestConn = connsByUser.get(uid)?.[0];
    if (latestConn) {
      const mappedAccounts = (accountsByUser.get(uid) || []).map((acc) => ({
        loginId: acc.loginId,
        accountType:
          acc.accountType === 'real' || acc.accountType === 'demo'
            ? (acc.accountType as 'real' | 'demo')
            : null,
        currency: acc.currency ?? null,
        balance: acc.balance !== null && acc.balance !== undefined ? Number(acc.balance) : null,
        landingCompany: acc.landingCompany ?? null,
        status:
          acc.status === 'ACTIVE' || acc.status === 'INACTIVE' || acc.status === 'DISABLED'
            ? (acc.status as 'ACTIVE' | 'INACTIVE' | 'DISABLED')
            : null,
        isActive: acc.isActive,
        lastSyncedAt:
          acc.lastSyncedAt?.toISOString() || latestConn.lastSyncedAt?.toISOString() || new Date().toISOString(),
      }));
      const activeAccount = mappedAccounts.find((a) => a.isActive) || mappedAccounts[0];
      derivConnections.push({
        userId: uid,
        primaryLoginId: latestConn.primaryLoginId,
        activeLoginId: latestConn.activeLoginId || activeAccount?.loginId || latestConn.primaryLoginId,
        encryptedAccessToken: latestConn.encryptedToken,
        encryptedRefreshToken: latestConn.encryptedRefresh ?? null,
        scopes: latestConn.scopes,
        status: latestConn.status as DerivConnectionStatus,
        expiresAt: latestConn.expiresAt ? latestConn.expiresAt.toISOString() : null,
        lastSyncedAt: latestConn.lastSyncedAt ? latestConn.lastSyncedAt.toISOString() : new Date().toISOString(),
        lastError: latestConn.lastError ?? null,
        lastCorrelationId: latestConn.lastCorrelationId ?? null,
        redirectUri: latestConn.redirectUri ?? undefined,
        accounts: mappedAccounts,
      });
    }
  }

  return {
    workspaces,
    derivConnections,
    counts: {
      hydratedUsers: workspaces.length,
      openTrades: openTradesCount,
      runningBots: runningBotsCount,
    },
  };
}

export async function cleanupExpiredPersistenceRowsInPrisma(): Promise<{
  rateLimits: number;
  oauthTransactions: number;
  consumedNonces: number;
  sessions: number;
}> {
  const prisma = getPrismaClient();
  if (!prisma) {
    return { rateLimits: 0, oauthTransactions: 0, consumedNonces: 0, sessions: 0 };
  }
  try {
    const now = new Date();
    const sessionPruneCutoff = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const [rateRes, txRes, nonceRes, sessionRes] = await Promise.all([
      prisma.rateLimitBucket.deleteMany({ where: { resetAt: { lt: now } } }),
      prisma.oAuthTransaction.deleteMany({ where: { expiresAt: { lt: now } } }),
      prisma.consumedOAuthNonce.deleteMany({ where: { expiresAt: { lt: now } } }),
      prisma.session.deleteMany({
        where: {
          OR: [{ expiresAt: { lt: sessionPruneCutoff } }, { revokedAt: { lt: sessionPruneCutoff } }],
        },
      }),
    ]);
    return {
      rateLimits: rateRes.count,
      oauthTransactions: txRes.count,
      consumedNonces: nonceRes.count,
      sessions: sessionRes.count,
    };
  } catch (err: unknown) {
    reportPrismaError('Failed periodic cleanup of expired persistence rows', err);
    return { rateLimits: 0, oauthTransactions: 0, consumedNonces: 0, sessions: 0 };
  }
}

export async function verifyMigrationsAppliedInPrisma(): Promise<{
  applied: boolean;
  appliedCount: number;
  reason?: string;
}> {
  const prisma = getPrismaClient();
  if (!prisma) {
    return { applied: false, appliedCount: 0, reason: 'Prisma database client unavailable.' };
  }
  try {
    const rows = await prisma.$queryRaw<
      Array<{ migration_name: string; finished_at: Date | null; rolled_back_at: Date | null }>
    >`SELECT migration_name, finished_at, rolled_back_at FROM "_prisma_migrations" ORDER BY started_at ASC`;

    if (!Array.isArray(rows) || rows.length === 0) {
      return { applied: false, appliedCount: 0, reason: 'No Prisma migrations have been applied.' };
    }
    const incomplete = rows.find((r) => !r.finished_at && !r.rolled_back_at);
    if (incomplete) {
      return {
        applied: false,
        appliedCount: rows.filter((r) => Boolean(r.finished_at && !r.rolled_back_at)).length,
        reason: `Unfinished Prisma migration detected: ${incomplete.migration_name}`,
      };
    }
    const completed = rows.filter((r) => Boolean(r.finished_at && !r.rolled_back_at));
    if (completed.length === 0) {
      return { applied: false, appliedCount: 0, reason: 'Zero completed Prisma migrations found.' };
    }
    return { applied: true, appliedCount: completed.length };
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err || '');
    if (errMsg.includes('_prisma_migrations') && errMsg.toLowerCase().includes('does not exist')) {
      try {
        const tableRows = await prisma.$queryRaw<Array<{ cnt: number }>>`
          SELECT COUNT(*)::int AS cnt
          FROM pg_tables
          WHERE schemaname = 'public'
            AND tablename IN ('Profile', 'Session', 'OAuthTransaction', 'DerivConnection')
        `;
        const tableCount = Number(tableRows?.[0]?.cnt ?? 0);
        if (tableCount === 4) {
          return { applied: true, appliedCount: 1 };
        }
      } catch {
        // Fall through to missing migration reason
      }
    }
    return {
      applied: false,
      appliedCount: 0,
      reason: err instanceof Error ? err.message : 'Unable to query _prisma_migrations table.',
    };
  }
}

export async function listActiveBootUserIdsFromPrisma(): Promise<string[]> {
  const prisma = getPrismaClient();
  if (!prisma) return [];
  try {
    const [botUsers, tradeUsers, connUsers, alertUsers] = await Promise.all([
      prisma.bot.findMany({
        where: { state: { in: ['RUNNING', 'READY', 'REQUIRES_REAUTHORIZATION'] } },
        select: { userId: true },
        distinct: ['userId'],
      }),
      prisma.trade.findMany({
        where: { status: { in: ['OPEN', 'UNCERTAIN'] } },
        select: { userId: true },
        distinct: ['userId'],
      }),
      prisma.derivConnection.findMany({
        where: { status: { in: ['CONNECTED', 'CONNECTING', 'RECONNECTING'] } },
        select: { userId: true },
        distinct: ['userId'],
      }),
      prisma.marketAlertRule.findMany({
        where: { active: true },
        select: { userId: true },
        distinct: ['userId'],
      }),
    ]);
    return Array.from(
      new Set([
        ...botUsers.map((b) => b.userId),
        ...tradeUsers.map((t) => t.userId),
        ...connUsers.map((c) => c.userId),
        ...alertUsers.map((a) => a.userId),
      ])
    );
  } catch (err: unknown) {
    reportPrismaError('Failed listing active boot users from Prisma', err);
    return [];
  }
}

export async function fetchSignalsFromPrisma(): Promise<SignalRecord[]> {
  const prisma = getPrismaClient();
  if (!prisma) return [];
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
    return [];
  }
}

export async function upsertMarkupStatisticInPrisma(stat: MarkupStatisticRecord): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.markupStatistic.upsert({
      where: {
        date_currency: {
          date: stat.date,
          currency: stat.currency,
        },
      },
      create: {
        id: stat.id,
        date: stat.date,
        currency: stat.currency,
        rawJson: toJsonInput(stat.rawJson ?? {}),
        estimatedFromTrades: stat.estimatedFromTrades,
        reportedByDeriv: stat.reportedByDeriv,
        variance: stat.variance,
        fetchedAt: new Date(stat.fetchedAt),
      },
      update: {
        rawJson: toJsonInput(stat.rawJson ?? {}),
        estimatedFromTrades: stat.estimatedFromTrades,
        reportedByDeriv: stat.reportedByDeriv,
        variance: stat.variance,
        fetchedAt: new Date(stat.fetchedAt),
      },
    });
  } catch (err: unknown) {
    reportPrismaError('Failed upserting markup statistic in Prisma', err, { date: stat.date, currency: stat.currency });
  }
}

export async function listMarkupStatisticsFromPrisma(
  fromDate?: string,
  toDate?: string
): Promise<MarkupStatisticRecord[]> {
  const prisma = getPrismaClient();
  if (!prisma) return [];
  try {
    const rows = await prisma.markupStatistic.findMany({
      where: {
        ...(fromDate || toDate
          ? {
              date: {
                ...(fromDate ? { gte: fromDate } : {}),
                ...(toDate ? { lte: toDate } : {}),
              },
            }
          : {}),
      },
      orderBy: { date: 'desc' },
      take: 365,
    });
    return rows.map((r) => ({
      id: r.id,
      date: r.date,
      currency: r.currency,
      estimatedFromTrades: Number(r.estimatedFromTrades),
      reportedByDeriv: Number(r.reportedByDeriv),
      variance: Number(r.variance),
      fetchedAt: r.fetchedAt.toISOString(),
      rawJson: r.rawJson,
    }));
  } catch (err: unknown) {
    reportPrismaError('Failed listing markup statistics from Prisma', err);
    return [];
  }
}
