import dotenv from 'dotenv';
if (!process.env.VERCEL) {
  dotenv.config();
}
import express, { type NextFunction, type Request, type Response } from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { z } from 'zod';
import crypto from 'crypto';
import type { BotLifecycleState, PlanId, UserRole, UserStatus } from './src/shared/types.ts';
import {
  generateId,
  generateOpaqueToken,
  sha256Hex,
  timingSafeEqualStrings,
} from './src/server/services/crypto.ts';
import { getPlanEntitlements, PLAN_ENTITLEMENTS } from './src/server/services/entitlements.ts';
import { checkDatabaseReadiness, store, type StoredAuthUser } from './src/server/store/persistence.ts';
import { classifyDatabaseError, getPrismaClient } from './src/lib/db/client.ts';
import {
  checkDistributedRateLimitInPrisma,
  cleanupExpiredPersistenceRowsInPrisma,
  computeTradeExpiresAt,
  fetchActiveWorkspacesFromPrisma,
  settleTradeInPrisma,
  verifyMigrationsAppliedInPrisma,
} from './src/lib/db/prismaRepo.ts';
import { leaderLock } from './src/server/services/leaderLock.ts';
import {
  assertProductionEnvValidOrExit,
  validateAuthRuntimeEnv,
  validateProductionEnv,
} from './src/server/services/prodConfig.ts';
import {
  DerivApiAuthError,
  DerivOAuthFlowError,
  deleteDerivFromPrisma,
  disconnectDerivConnection,
  exchangeDerivAuthorizationCode,
  getDerivOAuthConfig,
  getSafeDerivConnection,
  hydrateUserFromPrisma,
  initiateDerivOAuthAsync,
  isDerivOAuthConfigured,
  sanitizeDestinationPath,
  switchDerivActiveAccount,
  syncDerivConnectionAccounts,
  syncDerivToPrisma,
} from './src/server/deriv/oauth.ts';
import {
  getOrFetchDerivBalance,
  invalidateDerivBalanceCache,
} from './src/server/deriv/balanceCache.ts';
import {
  getSchemaMismatchDiagnostics,
  parsePartnerClientTagsPayload,
  PartnerAnalyticsOverviewEnvelopeSchema,
} from './src/server/deriv/schemas.ts';
import { isDigitBarrierRequired } from './src/shared/digitAnalytics.ts';
import { parseDerivXmlBot } from './src/shared/xmlBotParser.ts';
import { logger, requestLoggingMiddleware } from './src/server/services/logger.ts';
import { derivGateway } from './src/server/deriv/gateway.ts';
import { tradeSettler } from './src/server/workers/tradeSettler.ts';
import {
  computeATR,
  computeBollingerBands,
  computeEMA,
  computeMACD,
  computeRSI,
  computeSMA,
  computeStochastic,
  computeVWAP,
} from './src/server/services/indicators.ts';
import {
  activateEmergencyStop,
  evaluateTradeRisk,
  validateBotMartingaleConfig,
  validateBotRiskBounds,
  validateNoMartingaleConfig,
} from './src/server/services/riskEngine.ts';
import { runCausalBacktest, STRATEGY_TEMPLATES } from './src/server/services/backtestEngine.ts';
import { botEngine } from './src/server/workers/botEngine.ts';
import {
  executeDerivTransfer,
  exportTransactionsCsv,
  fetchDerivExchangeRate,
  fetchDerivWallets,
  fetchDerivWalletTransactions,
  getCashierLinks,
  getWalletSummaryForUser,
  isWalletTransfersEnabled,
  validateDerivTransfer,
} from './src/server/services/financialLedger.ts';
import {
  buildCommissionsReport,
  exportCommissionsCsv,
  getConfiguredMarkupPct,
  reconcileMarkupStatistics,
} from './src/server/services/commissions.ts';
import { isAiConfigured, runJournalCoach, runQuantisAiQuery } from './src/server/services/aiAssistant.ts';
import { getNotificationDeliveryStatus } from './src/server/services/notifications.ts';
import {
  evaluateMarketAlertsForUser,
  evaluateSignalsLifecycle,
  generateDailyBriefing,
  runSmartScan,
} from './src/server/services/marketIntelligence.ts';

interface AuthSessionContext {
  sid: string;
  userId: string;
  role: UserRole;
  csrfToken: string;
  expiresAt: string;
}

interface AuthedRequest extends Request {
  auth?: AuthSessionContext;
}

const SESSION_COOKIE = 'quantis_session';
const OAUTH_BIND_COOKIE = 'quantis_oauth_bind';
const RATE_BUCKETS = new Map<string, { count: number; resetAt: number }>();

export function getBuildId(): string {
  return process.env.QUANTIS_BUILD_ID || process.env.VERCEL_GIT_COMMIT_SHA || 'dev-local';
}

const runtimeReadiness = {
  hydrationAttempted: false,
  hydrationComplete: false,
  dbConnected: false,
  hydratedUsers: 0,
  openTrades: 0,
  runningBots: 0,
  migrationsVerified: false,
  lastError: null as string | null,
};

async function getRateLimitKey(req: AuthedRequest): Promise<string> {
  try {
    const claims = req.auth || (await extractSessionAsync(req));
    if (claims?.userId) {
      return `user:${claims.userId}:${req.path}`;
    }
  } catch {
    // Fall back to IP-based key if session lookup fails during degraded DB state
  }
  return `ip:${req.ip || 'unknown'}:${req.path}`;
}

async function isWithinRateLimit(key: string, maxHits: number, windowMs: number): Promise<boolean> {
  const canUseDb = validateAuthRuntimeEnv(process.env).ok;
  const distResult = canUseDb
    ? await checkDistributedRateLimitInPrisma(key, maxHits, windowMs).catch(() => null)
    : null;
  if (distResult !== null) {
    return distResult;
  }

  const now = Date.now();
  const bucket = RATE_BUCKETS.get(key);
  if (!bucket || now > bucket.resetAt) {
    RATE_BUCKETS.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (bucket.count >= maxHits) {
    return false;
  }
  bucket.count += 1;
  return true;
}

function rateLimit(maxHits: number, windowMs: number) {
  return async (req: AuthedRequest, res: Response, next: NextFunction) => {
    try {
      const key = await getRateLimitKey(req);
      const allowed = await isWithinRateLimit(key, maxHits, windowMs);
      if (!allowed) {
        res.status(429).json({
          error: 'Too many requests. Please wait a moment and retry.',
          code: 'RATE_LIMITED',
          hint: 'Wait 60 seconds before retrying authentication.',
        });
        return;
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

function getAllowedAppOrigins(): string[] {
  const candidates = [
    process.env.APP_URL,
    process.env.NEXT_PUBLIC_SITE_URL,
    ...(process.env.ALLOWED_CORS_ORIGINS || '').split(','),
  ]
    .map((v) => v?.trim())
    .filter((v): v is string => Boolean(v));

  const out: string[] = [];
  for (const c of candidates) {
    try {
      out.push(new URL(c).origin);
    } catch {
      // ignore invalid URL
    }
  }
  return Array.from(new Set(out));
}

function getRequestOrigin(req: Request): string {
  const protoHeader = req.headers['x-forwarded-proto'];
  const proto = typeof protoHeader === 'string' ? protoHeader.split(',')[0].trim() : req.protocol || 'http';
  const hostHeader = req.headers['x-forwarded-host'] || req.headers.host;
  const rawHost = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  const host = rawHost ? rawHost.split(',')[0].trim() : '';

  const envOrigins = getAllowedAppOrigins();
  const envHosts = envOrigins.map((o) => {
    try {
      return new URL(o).host.toLowerCase();
    } catch {
      return '';
    }
  });

  if (host && /^[a-z0-9.-]+(:\d{1,5})?$/i.test(host)) {
    const hostname = host.split(':')[0].toLowerCase();
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname.endsWith('.vercel.app') ||
      envHosts.includes(host.toLowerCase()) ||
      envHosts.length === 0
    ) {
      return `${proto === 'https' ? 'https' : 'http'}://${host}`;
    }
  }

  if (envOrigins[0]) {
    return envOrigins[0];
  }
  return `${proto === 'https' ? 'https' : 'http'}://${host || 'localhost:3000'}`;
}

function parseCookies(req: Request): Record<string, string> {
  const raw = req.headers.cookie || '';
  const out: Record<string, string> = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      out[k] = decodeURIComponent(v);
    }
  }
  return out;
}

function buildCookieAttrs(
  req: Request,
  name: string,
  value: string,
  maxAgeSeconds: number,
  cookiePath = '/'
): string {
  const isHttps =
    req.secure ||
    Boolean(process.env.VERCEL) ||
    (typeof req.headers['x-forwarded-proto'] === 'string' && req.headers['x-forwarded-proto'].includes('https'));
  const allowIframeCookies = process.env.ENABLE_IFRAME_COOKIES === 'true' && isHttps;
  return [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${cookiePath}`,
    'HttpOnly',
    `Max-Age=${maxAgeSeconds}`,
    allowIframeCookies ? 'SameSite=None' : 'SameSite=Lax',
    ...(isHttps ? ['Secure'] : []),
    ...(allowIframeCookies ? ['Partitioned'] : []),
  ].join('; ');
}

function setSessionCookie(res: Response, req: Request, rawSessionToken: string, expiresAtIso: string): void {
  const ttlSec = Math.max(60, Math.floor((new Date(expiresAtIso).getTime() - Date.now()) / 1000));
  res.append('Set-Cookie', buildCookieAttrs(req, SESSION_COOKIE, rawSessionToken, ttlSec, '/'));
}

function clearSessionCookie(res: Response, req: Request): void {
  res.append('Set-Cookie', buildCookieAttrs(req, SESSION_COOKIE, '', 0, '/'));
}

function setOAuthBindCookie(res: Response, req: Request, bindSecret: string): void {
  res.append('Set-Cookie', buildCookieAttrs(req, OAUTH_BIND_COOKIE, bindSecret, 60 * 10, '/api/auth/deriv/callback'));
}

function clearOAuthBindCookie(res: Response, req: Request): void {
  res.append('Set-Cookie', buildCookieAttrs(req, OAUTH_BIND_COOKIE, '', 0, '/api/auth/deriv/callback'));
}

function getPresentedRawSessionToken(req: Request): string {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookies = parseCookies(req);
  return cookies[SESSION_COOKIE] || '';
}

function getPresentedSessionId(req: Request): string {
  const rawToken = getPresentedRawSessionToken(req);
  if (!rawToken) return '';
  return sha256Hex(rawToken);
}

function parseBoolEnv(raw: string | undefined, defaultValue = false): boolean {
  if (raw === undefined || raw.trim() === '') return defaultValue;
  return raw.trim().toLowerCase() === 'true';
}

function isRealTradingEnabled(): boolean {
  return parseBoolEnv(process.env.ENABLE_REAL_TRADING, false);
}

function isAutomationForReferredUsersAllowed(): boolean {
  return parseBoolEnv(process.env.AUTOMATION_FOR_REFERRED_USERS, false);
}

function checkAutomationEligibility(userId: string): {
  allowed: boolean;
  code: string;
  reason: string;
  verificationStatus: string;
  signupInitiatedOnQuantis: boolean;
  isTaggedByDeriv: boolean | null;
} {
  const attr = store.getUserAttribution(userId);
  const verificationStatus = attr?.verificationStatus || 'UNVERIFIED';
  const signupInitiatedOnQuantis = Boolean(attr?.signupInitiatedOnQuantis);
  const isTaggedByDeriv = attr?.isTaggedByDeriv ?? null;
  const hasAffiliateTouch = Boolean(
    attr?.referredByCode ||
      attr?.firstTouch?.t ||
      attr?.firstTouch?.affiliate_token ||
      attr?.firstTouch?.sidi ||
      attr?.firstTouch?.ca ||
      attr?.derivPartnerReferral?.status === 'INITIATED' ||
      attr?.derivPartnerReferral?.status === 'CONNECTED'
  );

  if (isAutomationForReferredUsersAllowed()) {
    return {
      allowed: true,
      code: 'OK',
      reason: 'Bot automation allowed by server policy.',
      verificationStatus,
      signupInitiatedOnQuantis,
      isTaggedByDeriv,
    };
  }

  if (
    signupInitiatedOnQuantis ||
    hasAffiliateTouch ||
    isTaggedByDeriv === true ||
    verificationStatus === 'VERIFIED_TAGGED' ||
    verificationStatus === 'UNVERIFIED' ||
    verificationStatus === 'UNKNOWN'
  ) {
    return {
      allowed: false,
      code: 'AFFILIATE_AUTOMATION_RESTRICTED',
      reason:
        'Automated bot execution is disabled under partner affiliate compliance while this account is affiliate-referred, signed up via Quantis, or unverified. Live digit analytics, manual trading, and bot design remain fully available.',
      verificationStatus,
      signupInitiatedOnQuantis,
      isTaggedByDeriv,
    };
  }

  return {
    allowed: true,
    code: 'OK',
    reason: 'Account verified non-affiliated; automated execution eligible.',
    verificationStatus,
    signupInitiatedOnQuantis,
    isTaggedByDeriv,
  };
}

async function extractSessionAsync(req: AuthedRequest): Promise<AuthSessionContext | null> {
  if (req.auth) return req.auth;
  const sid = getPresentedSessionId(req);
  if (!sid) return null;

  const session = await store.validateSessionAsync(sid);
  if (!session) return null;

  if (!store.findUserById(session.userId)) {
    await hydrateUserFromPrisma(session.userId);
  }
  const user = store.findUserById(session.userId);
  if (!user || user.status === 'SUSPENDED' || user.status === 'DELETED') {
    return null;
  }

  void store.touchSessionAsync(session.id).catch(() => {});

  const ctx: AuthSessionContext = {
    sid: session.id,
    userId: session.userId,
    role: user.role,
    csrfToken: session.csrfToken,
    expiresAt: session.expiresAt,
  };
  req.auth = ctx;
  return ctx;
}

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const claims = await extractSessionAsync(req);
    if (!claims) {
      res.status(401).json({
        error: 'Authentication required.',
        code: 'UNAUTHORIZED',
        hint: 'Sign in with Deriv to create an active session before accessing this endpoint.',
      });
      return;
    }
    req.auth = claims;
    next();
  } catch (err: unknown) {
    const classified = classifyDatabaseError(err);
    const isDb =
      classified.code !== 'DATABASE_UNAVAILABLE' ||
      /prisma|postgres|database|p100|p202/i.test(err instanceof Error ? err.message : '');
    res.status(isDb ? 503 : 500).json({
      error: 'Authentication verification failed.',
      detail: classified.summary,
      code: isDb ? classified.code : 'AUTH_CHECK_FAILED',
      hint: isDb
        ? classified.hint
        : 'Retry signing in with Deriv or inspect /api/health diagnostics.',
    });
  }
}

function requireRoles(roles: UserRole[]) {
  return async (req: AuthedRequest, res: Response, next: NextFunction) => {
    try {
      const claims = await extractSessionAsync(req);
      if (!claims) {
        res.status(401).json({ error: 'Authentication required.', code: 'UNAUTHORIZED' });
        return;
      }
      if (!roles.includes(claims.role)) {
        res.status(403).json({ error: 'Insufficient role permissions.', code: 'FORBIDDEN' });
        return;
      }
      req.auth = claims;
      next();
    } catch (err) {
      next(err);
    }
  };
}

function sanitizeUser(u: StoredAuthUser) {
  return {
    id: u.id,
    derivSub: u.derivSub ?? null,
    email: u.email,
    fullName: u.fullName,
    role: u.role,
    status: u.status,
    country: u.country,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
    lastLoginAt: u.lastLoginAt,
  };
}

export async function createApp(): Promise<express.Express> {
  const app = express();
  app.disable('x-powered-by');
  const rawTrustProxy = process.env.TRUST_PROXY_HOPS?.trim();
  const parsedTrustProxy = rawTrustProxy !== undefined && rawTrustProxy !== '' ? Number(rawTrustProxy) : 2;
  const trustProxyHops = Number.isInteger(parsedTrustProxy) && parsedTrustProxy >= 0 ? parsedTrustProxy : 2;
  app.set('trust proxy', trustProxyHops);

  const redactIpValue = (raw?: string) => {
    if (!raw) return 'none';
    return raw
      .split(',')
      .map((part) => {
        const trimmed = part.trim();
        if (!trimmed) return '';
        if (trimmed.includes('.')) {
          const segs = trimmed.split('.');
          return segs.length === 4 ? `${segs[0]}.${segs[1]}.x.x` : 'ipv4:redacted';
        }
        if (trimmed.includes(':')) {
          const segs = trimmed.split(':').filter(Boolean);
          return `${segs.slice(0, 2).join(':')}::redacted`;
        }
        return 'redacted';
      })
      .filter(Boolean)
      .join(', ');
  };

  let firstProxyDebugLogged = false;
  app.use((req, _res, next) => {
    if (
      process.env.DEBUG_PROXY_HEADERS === 'true' &&
      !firstProxyDebugLogged
    ) {
      firstProxyDebugLogged = true;
      const xffRaw =
        typeof req.headers['x-forwarded-for'] === 'string'
          ? req.headers['x-forwarded-for']
          : Array.isArray(req.headers['x-forwarded-for'])
            ? req.headers['x-forwarded-for'].join(', ')
            : '';
      const xfhRaw =
        typeof req.headers['x-forwarded-host'] === 'string'
          ? req.headers['x-forwarded-host']
          : Array.isArray(req.headers['x-forwarded-host'])
            ? req.headers['x-forwarded-host'][0] || ''
            : '';
      logger.info('First request proxy header inspection (redacted)', {
        trustProxyHops,
        reqIp: redactIpValue(req.ip),
        xForwardedFor: redactIpValue(xffRaw),
        xForwardedHost: xfhRaw || 'none',
      });
    }
    next();
  });

  // Split-deployment credentialed CORS for persistent API host behind Vercel SPA
  app.use((req, res, next) => {
    const reqOrigin = req.headers.origin;
    if (reqOrigin) {
      const allowedOrigins = new Set<string>([getRequestOrigin(req), ...getAllowedAppOrigins()]);
      if (allowedOrigins.has(reqOrigin)) {
        res.setHeader('Access-Control-Allow-Origin', reqOrigin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-CSRF-Token');
      }
      if (req.method === 'OPTIONS') {
        res.sendStatus(204);
        return;
      }
    }
    next();
  });

  // Security headers
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  app.use(express.json({ limit: '1mb' }));
  app.use(requestLoggingMiddleware);

  // CSRF validation on cookie-authenticated state-changing API routes
  const CSRF_EXEMPT_PATHS = new Set([
    '/api/deriv/oauth/start',
    '/api/intelligence/smart-scan',
  ]);

  app.use('/api', async (req: AuthedRequest, res, next) => {
    try {
      const method = req.method.toUpperCase();
      if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
        return next();
      }
      const fullPath = `/api${req.path}`;
      if (CSRF_EXEMPT_PATHS.has(fullPath)) {
        return next();
      }
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        return next();
      }
      const cookies = parseCookies(req);
      const sessionCookie = cookies[SESSION_COOKIE];
      if (!sessionCookie) {
        return next();
      }

      const claims = await extractSessionAsync(req);
      if (!claims) {
        return next();
      }

      const requestOrigin = getRequestOrigin(req);
      const allowedOrigins = new Set<string>([requestOrigin, ...getAllowedAppOrigins()]);
      const originHeader = req.headers.origin;
      const refererHeader = req.headers.referer;

      if (originHeader && !allowedOrigins.has(originHeader)) {
        res.status(403).json({
          error: 'Cross-site request blocked.',
          code: 'CSRF_ORIGIN_MISMATCH',
          hint: 'Ensure requests originate from APP_URL (https://appex-quant-global-markets.vercel.app) and APP_URL matches the live domain.',
        });
        return;
      }
      if (!originHeader && refererHeader) {
        try {
          const refOrigin = new URL(refererHeader).origin;
          if (!allowedOrigins.has(refOrigin)) {
            res.status(403).json({
              error: 'Cross-site referer blocked.',
              code: 'CSRF_REFERER_MISMATCH',
              hint: 'Ensure requests originate from APP_URL and APP_URL matches the live domain.',
            });
            return;
          }
        } catch {
          res.status(403).json({
            error: 'Invalid referer header.',
            code: 'CSRF_REFERER_INVALID',
            hint: 'Retry from a standard browser session on the primary site URL.',
          });
          return;
        }
      }

      const csrfHeader = String(req.headers['x-csrf-token'] || '');
      if (!csrfHeader || !claims.csrfToken || !timingSafeEqualStrings(csrfHeader, claims.csrfToken)) {
        res.status(403).json({
          error: 'Invalid or missing CSRF token.',
          code: 'CSRF_INVALID',
          hint: 'Refresh the page to sync your CSRF token or log in again.',
        });
        return;
      }

      next();
    } catch (err) {
      next(err);
    }
  });

  // --- Build Proof & Health / Readiness ---
  app.get('/api/ping', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      buildId: getBuildId(),
      node: process.version,
      vercel: Boolean(process.env.VERCEL),
      region: process.env.VERCEL_REGION || null,
    });
  });

  app.get('/build-info.json', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      buildId: getBuildId(),
      builtAt: new Date().toISOString(),
    });
  });

  app.get('/api/health', async (_req, res) => {
    if (process.env.VERCEL && !runtimeReadiness.hydrationComplete) {
      await syncServerlessReadinessOnce();
    }
    const db = await checkDatabaseReadiness();
    const envCheck = validateAuthRuntimeEnv(process.env);
    const feedStatus = derivGateway.getStatus();
    const notifStatus = getNotificationDeliveryStatus();
    const cfg = getDerivOAuthConfig();
    const openTrades = store.listTrades().filter((t) => t.status === 'OPEN' || t.status === 'UNCERTAIN').length;
    const runningBots = store.listBots().filter((b) => b.state === 'RUNNING').length;

    let migrationsApplied = Boolean(db.connected && runtimeReadiness.migrationsVerified);
    if (db.connected && !migrationsApplied) {
      const mig = await verifyMigrationsAppliedInPrisma().catch(() => ({ applied: false, appliedCount: 0 }));
      migrationsApplied = Boolean(mig.applied);
      runtimeReadiness.migrationsVerified = migrationsApplied;
    }

    const redirectUriMatchesAppUrl = (() => {
      try {
        const rawApp = (process.env.APP_URL || '').trim();
        const rawRedir = (process.env.DERIV_REDIRECT_URI || '').trim();
        if (!rawApp || !rawRedir) return false;
        const appParsed = new URL(rawApp);
        const redirParsed = new URL(rawRedir);
        return (
          appParsed.protocol === 'https:' &&
          redirParsed.protocol === 'https:' &&
          redirParsed.pathname.replace(/\/+$/, '') === '/api/auth/deriv/callback' &&
          appParsed.origin === redirParsed.origin
        );
      } catch {
        return false;
      }
    })();

    const diagnostics = {
      sessionSecretOk: Boolean((process.env.SESSION_SECRET || '').trim().length >= 32),
      derivClientIdSet: Boolean((process.env.DERIV_CLIENT_ID || '').trim()),
      redirectUriMatchesAppUrl,
      databaseReachable: Boolean(db.connected),
      migrationsApplied,
    };

    let oauthWellKnownReachable: boolean | null = null;
    try {
      const wkUrl = new URL('/.well-known/openid-configuration', cfg.authUrl).toString();
      const wkResp = await fetch(wkUrl, { method: 'GET', signal: AbortSignal.timeout(2000) });
      oauthWellKnownReachable = wkResp.ok;
    } catch {
      oauthWellKnownReachable = false;
    }

    res.json({
      status: db.connected && envCheck.ok ? 'ok' : 'degraded',
      platform: 'QUANTIS',
      buildId: getBuildId(),
      timestamp: new Date().toISOString(),
      diagnostics,
      database: db,
      env: {
        missing: envCheck.missingVars,
        invalid: envCheck.invalidVars,
      },
      leader: leaderLock.hasConnectionUrl() ? leaderLock.isLeader() : true,
      hydrated: runtimeReadiness.hydrationComplete,
      hydratedUsers: runtimeReadiness.hydratedUsers,
      openTrades,
      runningBots,
      migrationsVerified: migrationsApplied,
      flags: {
        enableRealTrading: isRealTradingEnabled(),
        automationForReferredUsers: isAutomationForReferredUsersAllowed(),
      },
      integrations: {
        derivOAuthConfigured: isDerivOAuthConfigured(),
        derivOAuthWellKnownReachable: oauthWellKnownReachable,
        derivMarketFeed: feedStatus,
        partnerReportingConnected: Boolean(process.env.DERIV_OWNER_PAT?.trim() && isDerivOAuthConfigured()),
        aiAssistantConfigured: isAiConfigured(),
        stripeBillingConfigured: Boolean(process.env.STRIPE_SECRET_KEY),
        emailDeliveryConfigured: notifStatus.emailConfigured,
        telegramConfigured: notifStatus.telegramConfigured,
        walletTransfersEnabled: isWalletTransfersEnabled(),
        configuredMarkupPct: getConfiguredMarkupPct(),
      },
    });
  });

  app.get('/api/ready', async (_req, res) => {
    try {
      if (process.env.VERCEL && !runtimeReadiness.hydrationAttempted) {
        await syncServerlessReadinessOnce();
      }
      const db = await checkDatabaseReadiness();
      const leader = leaderLock.hasConnectionUrl() ? leaderLock.isLeader() : true;
      const ready = Boolean(db.connected && runtimeReadiness.hydrationComplete && leader);
      res.status(ready ? 200 : 503).json({
        ready,
        status: ready ? 'ready' : 'not_ready',
        buildId: getBuildId(),
        databaseConnected: db.connected,
        hydrated: runtimeReadiness.hydrationComplete,
        migrationsVerified: runtimeReadiness.migrationsVerified,
        leader,
        hydratedUsers: runtimeReadiness.hydratedUsers,
        detail: db.detail,
      });
    } catch (err: unknown) {
      res.status(503).json({
        ready: false,
        status: 'not_ready',
        buildId: getBuildId(),
        detail: err instanceof Error ? err.message : 'Readiness probe failed.',
      });
    }
  });

  // --- Deriv-Only Authentication & Session Routes ---
  const attributionSchema = z
    .object({
      affiliate_token: z.string().max(120).optional(),
      t: z.string().max(120).optional(),
      sidc: z.string().max(120).optional(),
      sidi: z.string().max(120).optional(),
      ca: z.string().max(120).optional(),
      utm_source: z.string().max(120).optional(),
      utm_medium: z.string().max(120).optional(),
      utm_campaign: z.string().max(120).optional(),
      landingPath: z.string().max(300).optional(),
      capturedAt: z.string().max(64).optional(),
    })
    .optional();

  const buildEnvConfigHint = (envCheck: { missingVars: string[]; invalidVars: string[]; hints: string[] }): string => {
    if (envCheck.hints.length > 0) return envCheck.hints[0];
    const parts: string[] = [];
    if (envCheck.missingVars.length > 0) {
      parts.push(`Set ${envCheck.missingVars.join(', ')} in Vercel Project Settings -> Environment Variables (Production).`);
    }
    if (envCheck.invalidVars.includes('DATABASE_URL')) {
      parts.push('DATABASE_URL must use postgresql:// with Supabase IPv4 Transaction Pooler (*.pooler.supabase.com:6543?pgbouncer=true&connection_limit=1).');
    }
    if (envCheck.invalidVars.includes('SESSION_SECRET')) {
      parts.push('SESSION_SECRET must be at least 32 characters.');
    }
    if (envCheck.invalidVars.includes('DERIV_REDIRECT_URI') || envCheck.invalidVars.includes('APP_URL')) {
      parts.push('APP_URL must be https://appex-quant-global-markets.vercel.app and DERIV_REDIRECT_URI must be https://appex-quant-global-markets.vercel.app/api/auth/deriv/callback.');
    }
    return parts.join(' ') || 'Verify production environment variables in Vercel Project Settings and redeploy.';
  };

  const ensureAuthRuntimeReady = async (
    res: Response,
    options?: { isCallback?: boolean }
  ): Promise<boolean> => {
    const isStrictProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
    if (!isStrictProd) return true;

    const envCheck = validateAuthRuntimeEnv(process.env);
    if (!envCheck.ok) {
      const problemVars = [...envCheck.missingVars, ...envCheck.invalidVars];
      const hint = buildEnvConfigHint(envCheck);
      console.error('auth error: missing or invalid required env vars:', {
        missingVars: envCheck.missingVars,
        invalidVars: envCheck.invalidVars,
      });
      const msg = `Server configuration error: missing or invalid environment variable(s): ${problemVars.join(', ')}`;
      if (options?.isCallback) {
        const cid = generateId('oauth');
        res.redirect(
          302,
          `/auth/error?code=ENV_CONFIG_ERROR&cid=${encodeURIComponent(cid)}&message=${encodeURIComponent(msg.slice(0, 220))}&hint=${encodeURIComponent(hint.slice(0, 320))}`
        );
      } else {
        res.status(500).json({
          configured: false,
          authenticated: false,
          user: null,
          error: msg,
          hint,
          missingVars: envCheck.missingVars,
          invalidVars: envCheck.invalidVars,
          code: 'ENV_CONFIG_ERROR',
        });
      }
      return false;
    }

    const db = await checkDatabaseReadiness();
    if (!db.connected) {
      const hint =
        db.hint ||
        'Verify DATABASE_URL uses the Supabase IPv4 Transaction Pooler (*.pooler.supabase.com:6543?pgbouncer=true&connection_limit=1) and run Prisma migrations.';
      const code = db.errorCode || 'DATABASE_UNAVAILABLE';
      console.error('auth error: database unavailable:', { code, detail: db.detail });
      if (options?.isCallback) {
        const cid = generateId('oauth');
        res.redirect(
          302,
          `/auth/error?code=${encodeURIComponent(code)}&cid=${encodeURIComponent(cid)}&message=${encodeURIComponent(db.detail.slice(0, 220))}&hint=${encodeURIComponent(hint.slice(0, 320))}`
        );
      } else {
        res.status(503).json({
          configured: isDerivOAuthConfigured(),
          authenticated: false,
          user: null,
          error: 'Database unavailable',
          detail: db.detail,
          code,
          hint,
        });
      }
      return false;
    }

    return true;
  };

  app.post('/api/auth/logout', async (req: AuthedRequest, res) => {
    try {
      if (!(await ensureAuthRuntimeReady(res))) return;
      const claims = await extractSessionAsync(req);
      if (claims) {
        await store.revokeSessionAsync(claims.sid);
        store.addAuditLog({
          userId: claims.userId,
          actorId: claims.userId,
          action: 'USER_LOGOUT',
          resourceType: 'session',
        });
      }
      clearSessionCookie(res, req);
      clearOAuthBindCookie(res, req);
      res.json({ ok: true });
    } catch (err: unknown) {
      console.error('auth error:', err);
      const classified = classifyDatabaseError(err);
      logger.error('Failed to log out session', {
        error: classified.summary,
      });
      res.status(500).json({
        error: 'Authentication failed',
        detail: err instanceof Error ? err.message : 'Unable to clear session.',
        code: 'LOGOUT_FAILED',
        hint: 'Retry logout or clear browser cookies if session storage is temporarily unreachable.',
      });
    }
  });

  app.get('/api/auth/session', async (req: AuthedRequest, res) => {
    try {
      if (!(await ensureAuthRuntimeReady(res))) return;
      const claims = await extractSessionAsync(req);
      if (!claims) {
        res.json({ authenticated: false, user: null });
        return;
      }
      const user = store.findUserById(claims.userId);
      if (!user) {
        res.json({ authenticated: false, user: null });
        return;
      }
      const sub = store.getSubscription(user.id);
      const entitlements = getPlanEntitlements(sub.planId);
      const prefs = store.getPreferences(user.id);
      const origin = getRequestOrigin(req);
      const deriv = getSafeDerivConnection(user.id, origin);
      res.json({
        authenticated: true,
        csrfToken: claims.csrfToken,
        user: sanitizeUser(user),
        preferences: prefs,
        subscription: { ...sub, entitlements },
        deriv,
        requiresReauthorization:
          deriv.status === 'REQUIRES_REAUTHORIZATION' || deriv.status === 'EXPIRED',
      });
    } catch (err: unknown) {
      console.error('auth error:', err);
      const classified = classifyDatabaseError(err);
      const isDbIssue = /prisma|postgres|database|p100|p202|relation/i.test(
        err instanceof Error ? err.message : ''
      );
      logger.error('Failed to resolve auth session', {
        error: classified.summary,
      });
      res.status(isDbIssue ? 503 : 500).json({
        authenticated: false,
        user: null,
        error: 'Authentication failed',
        detail: err instanceof Error ? err.message : 'Session service temporarily unavailable.',
        code: isDbIssue ? classified.code : 'SESSION_CHECK_FAILED',
        hint: isDbIssue
          ? classified.hint
          : 'Check /api/health to verify SESSION_SECRET, DATABASE_URL, and Prisma migrations.',
      });
    }
  });

  app.get('/api/auth/me', requireAuth, async (req: AuthedRequest, res) => {
    try {
      if (!(await ensureAuthRuntimeReady(res))) return;
      const user = store.findUserById(req.auth!.userId);
      if (!user) {
        res.status(404).json({
          error: 'Account not found.',
          code: 'ACCOUNT_NOT_FOUND',
          hint: 'Your workspace user record was not found. Sign in with Deriv again.',
        });
        return;
      }
      const sub = store.getSubscription(user.id);
      const entitlements = getPlanEntitlements(sub.planId);
      const prefs = store.getPreferences(user.id);
      const deriv = getSafeDerivConnection(user.id, getRequestOrigin(req));
      res.json({
        csrfToken: req.auth!.csrfToken,
        user: sanitizeUser(user),
        preferences: prefs,
        subscription: { ...sub, entitlements },
        deriv,
        requiresReauthorization:
          deriv.status === 'REQUIRES_REAUTHORIZATION' || deriv.status === 'EXPIRED',
      });
    } catch (err: unknown) {
      console.error('auth error:', err);
      const classified = classifyDatabaseError(err);
      res.status(500).json({
        error: 'Authentication failed',
        detail: err instanceof Error ? err.message : 'Unable to fetch workspace session.',
        code: 'SESSION_ME_FAILED',
        hint: classified.hint,
      });
    }
  });

  app.patch('/api/auth/profile', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const user = store.findUserById(req.auth!.userId);
      if (!user) return res.status(404).json({ error: 'Account not found.' });
      const fullName =
        typeof req.body?.fullName === 'string' && req.body.fullName.trim().length >= 2
          ? req.body.fullName.trim().slice(0, 120)
          : user.fullName;
      const country =
        typeof req.body?.country === 'string' && req.body.country.trim().length >= 2
          ? req.body.country.trim().toUpperCase().slice(0, 8)
          : user.country;
      const next = { ...user, fullName, country, updatedAt: new Date().toISOString() };
      await store.upsertUserAsync(next);
      res.json({ user: sanitizeUser(next) });
    } catch (err: unknown) {
      console.error('auth error:', err);
      res.status(500).json({
        error: 'Authentication failed',
        detail: err instanceof Error ? err.message : 'Unable to update profile.',
      });
    }
  });

  app.patch('/api/auth/preferences', requireAuth, (req: AuthedRequest, res) => {
    const prefsSchema = z.object({
      theme: z.enum(['light', 'dark', 'system']).optional(),
      defaultSymbol: z.string().min(1).max(32).optional(),
      defaultTimeframe: z.string().min(1).max(16).optional(),
      notifyTrades: z.boolean().optional(),
      notifyBots: z.boolean().optional(),
      notifyRisk: z.boolean().optional(),
      notifyFinancial: z.boolean().optional(),
      notifySecurity: z.boolean().optional(),
      notifySignals: z.boolean().optional(),
      emailNotifications: z.boolean().optional(),
      telegramChatId: z.string().max(64).optional(),
      quietHoursEnabled: z.boolean().optional(),
      quietStartUtc: z.number().int().min(0).max(23).optional(),
      quietEndUtc: z.number().int().min(0).max(23).optional(),
      digestFrequency: z.enum(['IMMEDIATE', 'HOURLY', 'DAILY']).optional(),
      dashboardWidgets: z.array(z.string().max(40)).max(12).optional(),
      onboardingCompletedSteps: z.array(z.string().max(40)).max(20).optional(),
      onboardingDismissed: z.boolean().optional(),
    });
    const parsed = prefsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid preferences payload.' });
      return;
    }
    const updated = store.updatePreferences(req.auth!.userId, parsed.data);
    res.json({ preferences: updated });
  });

  app.delete('/api/auth/account', requireAuth, async (req: AuthedRequest, res) => {
    try {
      if (req.body?.confirmDelete !== true) {
        res.status(400).json({ error: 'Explicit delete confirmation is required (confirmDelete: true).' });
        return;
      }
      const user = store.findUserById(req.auth!.userId);
      if (!user) {
        res.status(404).json({ error: 'Account not found.' });
        return;
      }
      await store.revokeSessionAsync(req.auth!.sid);
      await store.deleteUserDataAsync(user.id);
      clearSessionCookie(res, req);
      clearOAuthBindCookie(res, req);
      res.json({ ok: true });
    } catch (err: unknown) {
      console.error('auth error:', err);
      res.status(500).json({
        error: 'Authentication failed',
        detail: err instanceof Error ? err.message : 'Unable to delete account.',
      });
    }
  });

  // --- Deriv OAuth 2.0 (Single Canonical Callback + PKCE + HttpOnly Browser Bind) ---
  const handleOAuthStart = async (req: AuthedRequest, res: Response) => {
    let action: 'connect' | 'signup' = 'connect';
    try {
      if (!(await ensureAuthRuntimeReady(res))) return;
      const claims = await extractSessionAsync(req);
      const origin = getRequestOrigin(req);
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const destination =
        typeof req.query.destination === 'string'
          ? req.query.destination
          : typeof body.destination === 'string'
            ? body.destination
            : '/app/connections';
      const rawAction = req.query.action || body.action;
      action = rawAction === 'signup' ? 'signup' : 'connect';

      const attrRaw =
        body.attribution && typeof body.attribution === 'object'
          ? (body.attribution as Record<string, unknown>)
          : {};

      const attribution = {
        affiliate_token:
          typeof req.query.affiliate_token === 'string'
            ? req.query.affiliate_token
            : typeof attrRaw.affiliate_token === 'string'
              ? attrRaw.affiliate_token
              : undefined,
        t:
          typeof req.query.t === 'string'
            ? req.query.t
            : typeof attrRaw.t === 'string'
              ? attrRaw.t
              : undefined,
        sidc:
          typeof req.query.sidc === 'string'
            ? req.query.sidc
            : typeof attrRaw.sidc === 'string'
              ? attrRaw.sidc
              : undefined,
        sidi:
          typeof req.query.sidi === 'string'
            ? req.query.sidi
            : typeof attrRaw.sidi === 'string'
              ? attrRaw.sidi
              : undefined,
        ca:
          typeof req.query.ca === 'string'
            ? req.query.ca
            : typeof attrRaw.ca === 'string'
              ? attrRaw.ca
              : undefined,
        utm_source:
          typeof req.query.utm_source === 'string'
            ? req.query.utm_source
            : typeof attrRaw.utm_source === 'string'
              ? attrRaw.utm_source
              : undefined,
        utm_medium:
          typeof req.query.utm_medium === 'string'
            ? req.query.utm_medium
            : typeof attrRaw.utm_medium === 'string'
              ? attrRaw.utm_medium
              : undefined,
        utm_campaign:
          typeof req.query.utm_campaign === 'string'
            ? req.query.utm_campaign
            : typeof attrRaw.utm_campaign === 'string'
              ? attrRaw.utm_campaign
              : undefined,
      };

      const init = await initiateDerivOAuthAsync({
        origin,
        userId: claims?.userId,
        action,
        destination,
        attribution,
      });

      if (!init.configured || !init.authorizationUrl) {
        res.status(init.configured ? 400 : 503).json({
          configured: init.configured,
          error: init.error || 'Deriv OAuth client ID is not configured.',
          code: init.configured ? 'OAUTH_CONFIG_INVALID' : 'OAUTH_NOT_CONFIGURED',
          hint: init.configured
            ? 'Ensure DERIV_REDIRECT_URI is https://appex-quant-global-markets.vercel.app/api/auth/deriv/callback and matches your Deriv App Registration.'
            : 'Set DERIV_CLIENT_ID in Vercel Environment Variables and redeploy.',
          redirectUri: init.redirectUri,
          correlationId: init.correlationId,
        });
        return;
      }

      if (init.browserBindSecret) {
        setOAuthBindCookie(res, req, init.browserBindSecret);
      }

      if (req.query.redirect === '1') {
        res.redirect(init.authorizationUrl);
        return;
      }

      res.json({
        configured: true,
        action,
        authorizationUrl: init.authorizationUrl,
        redirectUri: init.redirectUri,
        scopes: init.scopes,
        correlationId: init.correlationId,
      });
    } catch (err: unknown) {
      console.error('auth error:', err);
      const classified = classifyDatabaseError(err);
      const rawMsg = err instanceof Error ? err.message : 'Unknown OAuth start error';
      const isDbErr = /prisma|postgres|database|p100|p202|relation/i.test(rawMsg);
      logger.error('Failed to initiate Deriv OAuth flow', {
        action,
        error: classified.summary,
      });
      res.status(isDbErr ? 503 : 500).json({
        configured: isDerivOAuthConfigured(),
        error: 'Authentication failed',
        detail:
          err instanceof Error
            ? err.message
            : 'Unable to start Deriv authorization right now. Verify server OAuth and database configuration.',
        code: isDbErr ? classified.code : 'AUTH_START_FAILED',
        hint: isDbErr
          ? classified.hint
          : 'Check /api/health to verify DERIV_CLIENT_ID, DERIV_REDIRECT_URI, SESSION_SECRET, and PostgreSQL connectivity.',
      });
    }
  };

  app.get('/api/deriv/oauth/start', rateLimit(30, 60_000), handleOAuthStart);
  app.post('/api/deriv/oauth/start', rateLimit(30, 60_000), handleOAuthStart);

  app.get('/api/auth/deriv/callback', async (req: AuthedRequest, res: Response) => {
    try {
      if (!(await ensureAuthRuntimeReady(res, { isCallback: true }))) return;
      const code = typeof req.query.code === 'string' ? req.query.code : '';
      const state = typeof req.query.state === 'string' ? req.query.state : '';
      const oauthError = typeof req.query.error === 'string' ? req.query.error : '';
      const receivedParamNames = Object.keys(req.query);
      const hasLegacyTokenParam = receivedParamNames.some((k) => /^token\d*$/i.test(k));
      const origin = getRequestOrigin(req);
      const cookies = parseCookies(req);
      const browserBindSecret = cookies[OAUTH_BIND_COOKIE];
      const rawExistingSessionToken = getPresentedRawSessionToken(req) || undefined;
      const existingSessionId = rawExistingSessionToken ? sha256Hex(rawExistingSessionToken) : undefined;

      if (oauthError) {
        clearOAuthBindCookie(res, req);
        const cid = generateId('oauth');
        const oauthErrorDesc =
          typeof req.query.error_description === 'string' ? req.query.error_description.slice(0, 180) : '';
        logger.warn('Deriv OAuth callback received provider error', {
          errorCode: oauthError.slice(0, 64),
          queryParamNames: receivedParamNames,
          correlationId: cid,
        });
        store.addOAuthAttempt({
          correlationId: cid,
          action: 'connect',
          stage: 'FAILED',
          success: false,
          errorCode: oauthError.slice(0, 64),
          errorMessage: 'Deriv returned an authorization error on callback.',
          redirectUri: getDerivOAuthConfig(origin).redirectUri,
          createdAt: new Date().toISOString(),
        });
        const hint =
          'Confirm your Deriv App Registration Redirect URL matches DERIV_REDIRECT_URI and PKCE OAuth 2.0 scopes are enabled.';
        res.redirect(
          302,
          `/auth/error?code=${encodeURIComponent(oauthError.slice(0, 64))}&cid=${encodeURIComponent(cid)}${oauthErrorDesc ? `&message=${encodeURIComponent(oauthErrorDesc)}` : ''}&hint=${encodeURIComponent(hint)}`
        );
        return;
      }

      if (!code || !state) {
        clearOAuthBindCookie(res, req);
        const cid = generateId('oauth');
        const configuredRedirect = getDerivOAuthConfig(origin).redirectUri;
        // Log query parameter NAMES only (never values) to aid redirect URI / app registration debugging
        logger.warn('Deriv OAuth callback missing required authorization code/state parameters', {
          correlationId: cid,
          queryParamNames: receivedParamNames,
          hasCode: Boolean(code),
          hasState: Boolean(state),
          hasLegacyTokenParam,
        });
        const mismatchMsg = hasLegacyTokenParam && !code
          ? 'Deriv returned legacy token parameters instead of a PKCE authorization code.'
          : 'Deriv redirected back without an authorization code or state parameter. The configured redirect URI or Deriv app registration likely mismatches.';
        const hint = `Verify your Deriv App Registration Redirect URL and Vercel DERIV_REDIRECT_URI both exactly match ${configuredRedirect} and PKCE OAuth 2.0 is enabled.`;

        const acceptsJson =
          Boolean(req.headers.accept?.includes('application/json')) &&
          !req.headers.accept?.includes('text/html');
        if (acceptsJson) {
          res.status(400).json({
            error: mismatchMsg,
            code: 'MISSING_OAUTH_PARAMS',
            hint,
            correlationId: cid,
            receivedParamNames,
          });
          return;
        }
        res.redirect(
          302,
          `/auth/error?code=MISSING_PARAMS&cid=${encodeURIComponent(cid)}&message=${encodeURIComponent(mismatchMsg)}&hint=${encodeURIComponent(hint)}`
        );
        return;
      }

      const existingSession = existingSessionId
        ? await store.validateSessionAsync(existingSessionId)
        : null;
      const ipHash = req.ip ? sha256Hex(req.ip).slice(0, 32) : null;
      const uaRaw = req.headers['user-agent'];
      const userAgentHash =
        typeof uaRaw === 'string' && uaRaw ? sha256Hex(uaRaw).slice(0, 32) : null;

      const result = await exchangeDerivAuthorizationCode({
        code,
        state,
        origin,
        browserBindSecret,
        existingSessionId: existingSession?.id,
        existingRawSessionToken: rawExistingSessionToken,
        fallbackUserId: existingSession?.userId,
        ipHash,
        userAgentHash,
      });

      clearOAuthBindCookie(res, req);
      if (result.rawSessionToken) {
        setSessionCookie(res, req, result.rawSessionToken, result.session.expiresAt);
      }

      const finalDestination = sanitizeDestinationPath(
        result.destination,
        result.isNewUser || result.action === 'signup' ? '/app' : '/app/connections'
      );

      logger.info('Deriv OAuth connected successfully', {
        userId: result.userId,
        activeLoginId: result.connection.activeLoginId,
        accountType: result.connection.accountType,
        accountsCount: result.connection.accounts.length,
        correlationId: result.correlationId,
        action: result.action,
        idempotentReplay: result.idempotentReplay,
      });

      res.redirect(302, finalDestination);
    } catch (err: unknown) {
      console.error('auth error:', err);
      clearOAuthBindCookie(res, req);
      const errCode = err instanceof DerivOAuthFlowError ? err.code : 'OAUTH_CALLBACK_FAILED';
      const cid = err instanceof DerivOAuthFlowError ? err.correlationId : generateId('oauth');
      const errDetail = err instanceof Error ? err.message : 'Unknown OAuth error';
      const classified = classifyDatabaseError(err);
      const isDbErr = /prisma|postgres|database|p100|p202|relation/i.test(errDetail);
      const hint = isDbErr
        ? classified.hint
        : 'Start a fresh login from the QUANTIS Sign in page in the same browser tab and verify DERIV_REDIRECT_URI matches your Deriv app.';
      logger.error('Deriv OAuth callback verification failed', {
        code: errCode,
        correlationId: cid,
        error: errDetail,
      });
      res.redirect(
        302,
        `/auth/error?code=${encodeURIComponent(errCode)}&cid=${encodeURIComponent(cid)}&message=${encodeURIComponent(errDetail.slice(0, 220))}&hint=${encodeURIComponent(hint.slice(0, 320))}`
      );
    }
  });

  app.get('/api/deriv/connection', requireAuth, (req: AuthedRequest, res) => {
    const origin = getRequestOrigin(req);
    const cfg = getDerivOAuthConfig(origin);
    res.json({
      oauthConfigured: isDerivOAuthConfigured(),
      connection: getSafeDerivConnection(req.auth!.userId, origin),
      oauthConfig: {
        activeRedirectUri: cfg.redirectUri,
        scopes: cfg.scopes,
        droppedLegacyScopes: cfg.droppedLegacyScopes,
        tokenEndpointAuthMethod: cfg.tokenEndpointAuthMethod,
        affiliateConfigured: Boolean(cfg.affiliateToken),
      },
    });
  });

  app.post('/api/deriv/sync', requireAuth, async (req: AuthedRequest, res) => {
    try {
      invalidateDerivBalanceCache(req.auth!.userId);
      const connection = await syncDerivConnectionAccounts(req.auth!.userId);
      res.json({ connection });
    } catch (err: unknown) {
      if (err instanceof DerivApiAuthError) {
        res.status(401).json({
          error: err.message,
          code: 'REQUIRES_REAUTHORIZATION',
          connection: getSafeDerivConnection(req.auth!.userId, getRequestOrigin(req)),
        });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to sync Deriv accounts.' });
    }
  });

  app.get('/api/deriv/balance', requireAuth, rateLimit(60, 60_000), async (req: AuthedRequest, res) => {
    const userId = req.auth!.userId;
    const currentConn = getSafeDerivConnection(userId, getRequestOrigin(req));
    if (!currentConn.connected) {
      const isReauth =
        currentConn.status === 'REQUIRES_REAUTHORIZATION' || currentConn.status === 'EXPIRED';
      res.status(isReauth ? 401 : 400).json({
        error: isReauth
          ? 'Deriv authorization expired. Please reconnect Deriv.'
          : 'Deriv account is not connected.',
        code: isReauth ? 'REQUIRES_REAUTHORIZATION' : 'DERIV_NOT_CONNECTED',
      });
      return;
    }

    try {
      const { payload, cached } = await getOrFetchDerivBalance(userId, async () => {
        const fresh = await syncDerivConnectionAccounts(userId);
        return {
          balance: fresh.balance ?? null,
          currency: fresh.currency ?? null,
          activeLoginId: fresh.activeLoginId || fresh.primaryLoginId || '',
          accountType: fresh.accountType ?? null,
          accounts: fresh.accounts,
          lastSyncedAt: fresh.lastSyncedAt || new Date().toISOString(),
        };
      });
      res.json({
        balance: payload.balance,
        currency: payload.currency,
        activeLoginId: payload.activeLoginId,
        accountType: payload.accountType,
        accounts: payload.accounts,
        lastSyncedAt: payload.lastSyncedAt,
        cached,
      });
    } catch (err: unknown) {
      if (err instanceof DerivApiAuthError) {
        res.status(401).json({
          error: err.message,
          code: 'REQUIRES_REAUTHORIZATION',
        });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to fetch Deriv balance.' });
    }
  });

  app.post('/api/deriv/switch-account', requireAuth, async (req: AuthedRequest, res) => {
    const loginId = String(req.body?.loginId || '');
    if (!loginId) {
      res.status(400).json({ error: 'loginId is required.' });
      return;
    }
    try {
      invalidateDerivBalanceCache(req.auth!.userId);
      const connection = switchDerivActiveAccount(req.auth!.userId, loginId);
      await syncDerivToPrisma(req.auth!.userId);
      logger.info('Deriv active account switched', {
        userId: req.auth!.userId,
        activeLoginId: connection.activeLoginId,
        accountType: connection.accountType,
      });
      res.json({ connection });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to switch active account.' });
    }
  });

  app.post('/api/deriv/accounts/:accountId/otp', requireAuth, rateLimit(45, 60_000), async (req: AuthedRequest, res) => {
    const userId = req.auth!.userId;
    const accountId = String(req.params.accountId || '').trim();
    if (!accountId) {
      res.status(400).json({ error: 'accountId is required.' });
      return;
    }
    const conn = getSafeDerivConnection(userId, getRequestOrigin(req));
    if (!conn.connected) {
      const isReauth = conn.status === 'REQUIRES_REAUTHORIZATION' || conn.status === 'EXPIRED';
      res.status(isReauth ? 401 : 400).json({
        error: isReauth ? 'Deriv authorization expired. Reconnect Deriv.' : 'Deriv account is not connected.',
        code: isReauth ? 'REQUIRES_REAUTHORIZATION' : 'DERIV_NOT_CONNECTED',
      });
      return;
    }
    const ownedAccount = conn.accounts.find((a) => a.loginId === accountId);
    if (!ownedAccount) {
      res.status(403).json({
        error: 'Target Deriv account does not belong to your authorized session.',
        code: 'ACCOUNT_OWNERSHIP_FORBIDDEN',
      });
      return;
    }
    try {
      const wsUrl = await derivGateway.mintAuthenticatedWsUrl(userId, ownedAccount.loginId);
      store.addAuditLog({
        userId,
        actorId: userId,
        action: 'DERIV_ACCOUNT_OTP_MINTED',
        resourceType: 'deriv_account',
        resourceId: ownedAccount.loginId,
        metadata: { accountType: ownedAccount.accountType },
      });
      res.json({
        wsUrl,
        accountId: ownedAccount.loginId,
        accountType: ownedAccount.accountType,
        currency: ownedAccount.currency,
        expiresIn: 120,
      });
    } catch (err: unknown) {
      if (err instanceof DerivApiAuthError) {
        res.status(401).json({ error: err.message, code: 'REQUIRES_REAUTHORIZATION' });
        return;
      }
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to mint authenticated Deriv WebSocket URL.',
      });
    }
  });

  app.delete('/api/deriv/connection', requireAuth, async (req: AuthedRequest, res) => {
    invalidateDerivBalanceCache(req.auth!.userId);
    disconnectDerivConnection(req.auth!.userId);
    await deleteDerivFromPrisma(req.auth!.userId);
    res.json({ ok: true, connection: getSafeDerivConnection(req.auth!.userId, getRequestOrigin(req)) });
  });

  // --- Partners & Official Deriv Affiliate Attribution ---
  app.get('/api/partners/summary', requireAuth, (req: AuthedRequest, res) => {
    const origin = getRequestOrigin(req);
    const cfg = getDerivOAuthConfig(origin);
    const attribution = store.ensureUserAttribution(req.auth!.userId);
    const conn = getSafeDerivConnection(req.auth!.userId, origin);
    const allAttrs = store.listAllAttributions();
    const referredUsersCount = allAttrs.filter(
      (a) => a.referredByCode && a.referredByCode === attribution.referralCode && a.userId !== req.auth!.userId
    ).length;

    res.json({
      attribution,
      affiliateConfigured: Boolean(cfg.affiliateToken),
      referredUsersCount,
      derivConnected: conn.connected,
      activeOrigin: origin,
      referralLink: `${origin}/register?t=${encodeURIComponent(attribution.referralCode)}&utm_source=quantis_partner`,
    });
  });

  app.post('/api/partners/attribution', requireAuth, (req: AuthedRequest, res) => {
    const parsed = attributionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid attribution payload.' });
      return;
    }
    const attribution = store.ensureUserAttribution(req.auth!.userId, parsed.data);
    res.json({ attribution });
  });

  // --- Live Market Data ---
  app.get('/api/market/config', (_req, res) => {
    res.json({
      publicWsUrl: derivGateway.getPublicWsUrl(),
      gateway: derivGateway.getStatus(),
    });
  });

  app.get('/api/market/symbols', async (req, res) => {
    try {
      const q = String(req.query.q || '').trim().toLowerCase();
      const market = String(req.query.market || '').trim().toLowerCase();
      await derivGateway.ensureFreshSymbols();
      const meta = derivGateway.getActiveSymbolsMeta();
      let list = meta.symbols;
      if (market && market !== 'all') {
        list = list.filter((s) => s.market.toLowerCase() === market || s.marketDisplayName.toLowerCase() === market);
      }
      if (q) {
        list = list.filter((s) => s.symbol.toLowerCase().includes(q) || s.displayName.toLowerCase().includes(q));
      }
      res.json({
        symbols: list,
        source: meta.source,
        stale: meta.stale,
        gateway: derivGateway.getStatus(),
      });
    } catch (err: unknown) {
      logger.warn('Failed to fetch market symbols', {
        error: err instanceof Error ? err.message : 'Unknown symbols error',
      });
      res.json({
        symbols: [],
        source: 'UNAVAILABLE',
        stale: true,
        gateway: derivGateway.getStatus(),
      });
    }
  });

  app.get('/api/market/ticks', async (req, res) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.trim() : undefined;
    if (symbol) {
      derivGateway.ensureSymbolSubscribed(symbol).catch(() => {});
      const tick = (await derivGateway.getOrFetchLatestTick(symbol)) || null;
      res.json({ tick, gateway: derivGateway.getStatus() });
      return;
    }
    res.json({ ticks: derivGateway.getLatestTicks(), gateway: derivGateway.getStatus() });
  });

  app.get('/api/market/candles', async (req, res) => {
    const symbol = String(req.query.symbol || 'R_100');
    const granularity = Math.min(86400, Math.max(60, Number(req.query.granularity || 60)));
    const count = Math.min(1000, Math.max(30, Number(req.query.count || 200)));

    derivGateway.ensureSymbolSubscribed(symbol).catch(() => {});
    const result = await derivGateway.getCandles(symbol, granularity, count);
    if (result.source === 'UNAVAILABLE' || result.candles.length === 0) {
      res.json({
        symbol,
        granularity,
        source: 'UNAVAILABLE',
        message: 'Live historical candles are currently unavailable from Deriv WebSocket.',
        candles: [],
        gateway: derivGateway.getStatus(),
      });
      return;
    }

    const closes = result.candles.map((c) => c.close);
    res.json({
      symbol,
      granularity,
      source: result.source,
      candles: result.candles,
      indicators: {
        sma20: computeSMA(closes, 20),
        ema9: computeEMA(closes, 9),
        ema21: computeEMA(closes, 21),
        rsi14: computeRSI(closes, 14),
        macd: computeMACD(closes),
        bollinger: computeBollingerBands(closes, 20, 2),
        atr14: computeATR(result.candles, 14),
        stochastic: computeStochastic(result.candles, 14, 3),
        vwap: computeVWAP(result.candles),
      },
      gateway: derivGateway.getStatus(),
    });
  });

  app.get('/api/market/contracts', async (req, res) => {
    const symbol = String(req.query.symbol || 'R_100');
    const currency = String(req.query.currency || 'USD');
    const contracts = await derivGateway.getContractsFor(symbol, currency);
    res.json({ symbol, currency, contracts });
  });

  // --- Watchlists & Multi-Watchlist Groups ---
  app.get('/api/watchlist', requireAuth, (req: AuthedRequest, res) => {
    res.json({ symbols: store.getWatchlist(req.auth!.userId) });
  });

  app.put('/api/watchlist', requireAuth, (req: AuthedRequest, res) => {
    const arr = Array.isArray(req.body?.symbols) ? req.body.symbols.map(String) : [];
    const symbols = store.setWatchlist(req.auth!.userId, arr);
    res.json({ symbols });
  });

  app.get('/api/watchlists', requireAuth, (req: AuthedRequest, res) => {
    res.json({
      groups: store.getWatchlistGroups(req.auth!.userId),
      symbols: store.getWatchlist(req.auth!.userId),
    });
  });

  app.put('/api/watchlists', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({
      groups: z
        .array(
          z.object({
            id: z.string().max(64).optional(),
            name: z.string().trim().min(1).max(48),
            symbols: z.array(z.string().max(32)).max(50),
          })
        )
        .min(1)
        .max(12),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid watchlist groups payload.' });
      return;
    }
    const groups = store.saveWatchlistGroups(
      req.auth!.userId,
      parsed.data.groups.map((g) => ({
        id: g.id || generateId('wl'),
        name: g.name,
        symbols: g.symbols,
        updatedAt: new Date().toISOString(),
      }))
    );
    res.json({ groups, symbols: groups[0]?.symbols || [] });
  });

  // --- Market Intelligence, Smart Scan, Signals Lifecycle & Alerts ---
  app.get('/api/intelligence/scanner', async (req: AuthedRequest, res) => {
    const claims = await extractSessionAsync(req);
    const rawSymbols = typeof req.query.symbols === 'string' ? req.query.symbols.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    const granularity = Math.min(3600, Math.max(60, Number(req.query.granularity || 60)));
    const defaultSymbols = claims ? store.getWatchlist(claims.userId) : undefined;
    const data = await runSmartScan({
      symbols: rawSymbols && rawSymbols.length > 0 ? rawSymbols : defaultSymbols,
      granularity,
    });
    res.json(data);
  });

  app.post('/api/intelligence/smart-scan', rateLimit(25, 60_000), async (req: AuthedRequest, res) => {
    const claims = await extractSessionAsync(req);
    const symbol = typeof req.body?.symbol === 'string' ? req.body.symbol.trim() : '';
    const symbols = Array.isArray(req.body?.symbols) ? req.body.symbols.map(String) : undefined;
    const granularity = Math.min(3600, Math.max(60, Number(req.body?.granularity || 60)));
    const defaultSymbols = claims ? store.getWatchlist(claims.userId) : undefined;
    const targetList = symbol ? [symbol] : symbols && symbols.length > 0 ? symbols : defaultSymbols;
    const data = await runSmartScan({ symbols: targetList, granularity });
    res.json(data);
  });

  app.get('/api/intelligence/briefing', async (req: AuthedRequest, res) => {
    const claims = await extractSessionAsync(req);
    const briefing = await generateDailyBriefing(claims?.userId);
    res.json({ briefing });
  });

  app.get('/api/intelligence/alerts', requireAuth, (req: AuthedRequest, res) => {
    res.json({ alerts: store.listMarketAlerts(req.auth!.userId) });
  });

  app.post('/api/intelligence/alerts', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({
      symbol: z.string().trim().min(1).max(32),
      conditionType: z.enum(['PRICE_ABOVE', 'PRICE_BELOW', 'RSI_ABOVE', 'RSI_BELOW', 'VOLATILITY_SPIKE']),
      threshold: z.number().finite(),
      active: z.boolean().default(true),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid market alert payload.' });
      return;
    }
    const alert = store.saveMarketAlert({
      id: generateId('alr'),
      userId: req.auth!.userId,
      symbol: parsed.data.symbol,
      conditionType: parsed.data.conditionType,
      threshold: parsed.data.threshold,
      active: parsed.data.active,
      createdAt: new Date().toISOString(),
    });
    res.status(201).json({ alert });
  });

  app.delete('/api/intelligence/alerts/:id', requireAuth, (req: AuthedRequest, res) => {
    const ok = store.deleteMarketAlert(req.auth!.userId, String(req.params.id));
    if (!ok) return res.status(404).json({ error: 'Alert rule not found.' });
    res.json({ ok: true });
  });

  app.post('/api/intelligence/alerts/evaluate', requireAuth, async (req: AuthedRequest, res) => {
    const result = await evaluateMarketAlertsForUser(req.auth!.userId);
    res.json(result);
  });

  app.get('/api/signals', requireAuth, (_req: AuthedRequest, res) => {
    res.json({ signals: store.listSignals() });
  });

  app.post('/api/signals/evaluate', requireAuth, rateLimit(20, 60_000), async (req: AuthedRequest, res) => {
    const granularity = Math.min(3600, Math.max(60, Number(req.body?.granularity || 60)));
    const signals = await evaluateSignalsLifecycle(granularity);
    res.json({ signals });
  });

  const tradeContractSchema = z.enum([
    'CALL',
    'PUT',
    'DIGITOVER',
    'DIGITUNDER',
    'DIGITMATCH',
    'DIGITDIFF',
    'DIGITEVEN',
    'DIGITODD',
  ]);

  app.get('/api/trade/eligibility', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.auth!.userId;
    const auto = checkAutomationEligibility(userId);
    res.json({
      enableRealTrading: isRealTradingEnabled(),
      automationForReferredUsers: isAutomationForReferredUsersAllowed(),
      botExecutionAllowed: auto.allowed,
      botBlockedCode: auto.allowed ? null : auto.code,
      botBlockedReason: auto.allowed ? null : auto.reason,
      verificationStatus: auto.verificationStatus,
      signupInitiatedOnQuantis: auto.signupInitiatedOnQuantis,
      isTaggedByDeriv: auto.isTaggedByDeriv,
    });
  });

  // --- Manual Execution & Trades ---
  app.post('/api/trade/proposal', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({
      symbol: z.string().min(1),
      contractType: tradeContractSchema,
      stake: z.number().positive(),
      duration: z.number().int().positive(),
      durationUnit: z.enum(['t', 's', 'm']),
      barrier: z.string().max(16).optional(),
      currency: z.string().min(2).max(6).optional(),
      accountLoginId: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid proposal parameters.' });
      return;
    }

    if (isDigitBarrierRequired(parsed.data.contractType) && !/^[0-9]$/.test(String(parsed.data.barrier || ''))) {
      res.status(400).json({
        error: `Contract ${parsed.data.contractType} requires a single barrier digit (0-9).`,
        code: 'BARRIER_REQUIRED',
      });
      return;
    }

    const userId = req.auth!.userId;
    const conn = getSafeDerivConnection(userId, getRequestOrigin(req));
    if (!conn.connected) {
      const isReauth =
        conn.status === 'REQUIRES_REAUTHORIZATION' || conn.status === 'EXPIRED';
      res.status(isReauth ? 401 : 400).json({
        error: isReauth
          ? 'Deriv authorization expired. Please reconnect Deriv.'
          : 'Connect your Deriv account to preview live authenticated quotes.',
        code: isReauth ? 'REQUIRES_REAUTHORIZATION' : 'DERIV_NOT_CONNECTED',
      });
      return;
    }

    const account = parsed.data.accountLoginId
      ? conn.accounts.find((a) => a.loginId === parsed.data.accountLoginId)
      : conn.accounts.find((a) => a.loginId === conn.activeLoginId);

    if (!account) {
      res.status(400).json({ error: 'Target Deriv account not found on your connection.', code: 'INVALID_ACCOUNT' });
      return;
    }
    if ((account.accountType !== 'demo' && account.accountType !== 'real') || !account.currency) {
      res.status(400).json({ error: 'Account type or currency unavailable from Deriv. Sync accounts and retry.' });
      return;
    }

    try {
      const proposal = await derivGateway.getAuthenticatedPriceProposal({
        userId,
        accountLoginId: account.loginId,
        accountMode: account.accountType,
        symbol: parsed.data.symbol,
        contractType: parsed.data.contractType,
        stake: parsed.data.stake,
        duration: parsed.data.duration,
        durationUnit: parsed.data.durationUnit,
        currency: parsed.data.currency || account.currency,
        barrier: parsed.data.barrier,
      });
      res.json({ proposal });
    } catch (err: unknown) {
      if (err instanceof DerivApiAuthError) {
        res.status(401).json({ error: err.message, code: 'REQUIRES_REAUTHORIZATION' });
        return;
      }
      res.status(503).json({ error: err instanceof Error ? err.message : 'Unable to fetch proposal from Deriv.' });
    }
  });

  app.post('/api/trade/execute', requireAuth, rateLimit(30, 60_000), async (req: AuthedRequest, res) => {
    const schema = z.object({
      symbol: z.string().min(1),
      contractType: tradeContractSchema,
      stake: z.number().positive(),
      duration: z.number().int().positive(),
      durationUnit: z.enum(['t', 's', 'm']),
      barrier: z.string().max(16).optional(),
      targetDigit: z.number().int().min(0).max(9).optional(),
      confirmPhrase: z.string().max(64).optional(),
      accountLoginId: z.string().optional(),
      strategyId: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid trade execution payload.' });
      return;
    }

    if (isDigitBarrierRequired(parsed.data.contractType) && !/^[0-9]$/.test(String(parsed.data.barrier || ''))) {
      res.status(400).json({
        error: `Contract ${parsed.data.contractType} requires a single barrier digit (0-9).`,
        code: 'BARRIER_REQUIRED',
      });
      return;
    }

    const userId = req.auth!.userId;
    const conn = getSafeDerivConnection(userId);
    if (!conn.connected) {
      const isReauth =
        conn.status === 'REQUIRES_REAUTHORIZATION' || conn.status === 'EXPIRED';
      res.status(isReauth ? 401 : 400).json({
        error: isReauth
          ? 'Deriv authorization expired. Reconnect via Deriv before executing trades.'
          : 'Connect your Deriv account before executing trades.',
        code: isReauth ? 'REQUIRES_REAUTHORIZATION' : 'DERIV_NOT_CONNECTED',
      });
      return;
    }

    const account = parsed.data.accountLoginId
      ? conn.accounts.find((a) => a.loginId === parsed.data.accountLoginId)
      : conn.accounts.find((a) => a.loginId === conn.activeLoginId);

    if (!account) {
      res.status(400).json({
        error: 'Target Deriv account not found on your authorized connection.',
        code: 'INVALID_ACCOUNT',
      });
      return;
    }

    if (account.accountType === 'real') {
      if (!isRealTradingEnabled()) {
        res.status(403).json({
          error: 'Real-money trading is disabled on this environment (ENABLE_REAL_TRADING=false). Switch to DEMO to trade.',
          code: 'REAL_TRADING_DISABLED',
        });
        return;
      }
      const phrase = String(parsed.data.confirmPhrase || '').trim();
      if (phrase !== 'CONFIRM REAL TRADE' && phrase.toUpperCase() !== account.loginId.toUpperCase()) {
        res.status(400).json({
          error: `Real-account order requires typed confirmation phrase: "CONFIRM REAL TRADE" or "${account.loginId}".`,
          code: 'REAL_CONFIRMATION_REQUIRED',
        });
        return;
      }
    }

    if (
      (account.accountType !== 'demo' && account.accountType !== 'real') ||
      account.balance === null ||
      !Number.isFinite(account.balance) ||
      !account.currency
    ) {
      res.status(400).json({
        error: 'Live balance, currency, or account type is unavailable for this account. Sync accounts and retry.',
        code: 'ACCOUNT_METADATA_UNAVAILABLE',
      });
      return;
    }

    const risk = evaluateTradeRisk({
      userId,
      symbol: parsed.data.symbol,
      stake: parsed.data.stake,
      accountMode: account.accountType,
      executionSource: 'MANUAL',
      accountBalance: account.balance,
      connectionConnected: conn.connected,
    });

    if (!risk.allowed) {
      res.status(403).json({ error: risk.reason, code: risk.ruleCode });
      return;
    }

    try {
      const exec = await derivGateway.executeContractOrder({
        userId,
        accountLoginId: account.loginId,
        accountMode: account.accountType,
        symbol: parsed.data.symbol,
        contractType: parsed.data.contractType,
        stake: parsed.data.stake,
        duration: parsed.data.duration,
        durationUnit: parsed.data.durationUnit,
        currency: account.currency,
        barrier: parsed.data.barrier,
      });

      const openedAt = new Date().toISOString();
      const expiresAt = computeTradeExpiresAt(
        openedAt,
        parsed.data.duration,
        parsed.data.durationUnit,
        parsed.data.symbol
      );
      const targetDigitVal =
        parsed.data.targetDigit ??
        (parsed.data.barrier !== undefined && /^[0-9]$/.test(parsed.data.barrier)
          ? Number(parsed.data.barrier)
          : undefined);
      const trade = store.saveTrade({
        id: generateId('trd'),
        userId,
        strategyId: parsed.data.strategyId,
        accountLoginId: account.loginId,
        accountMode: account.accountType,
        symbol: parsed.data.symbol,
        contractType: parsed.data.contractType,
        contractId: exec.contractId,
        transactionRef: exec.transactionRef,
        barrier: parsed.data.barrier,
        targetDigit: targetDigitVal,
        stake: parsed.data.stake,
        buyPrice: exec.buyPrice,
        currency: account.currency,
        markupPct: exec.markupPct,
        markupEstimate: exec.markupEstimate,
        payout: exec.payout,
        profit: 0,
        entrySpot: exec.entrySpot,
        status: 'OPEN',
        executionSource: 'MANUAL',
        openedAt,
        expiresAt,
      });

      store.addNotification(
        userId,
        'TRADE_EXECUTION',
        `Trade Opened (${parsed.data.symbol})`,
        `${parsed.data.contractType} ${parsed.data.stake.toFixed(2)} ${account.currency} on ${account.loginId}.`
      );
      store.addAuditLog({
        userId,
        actorId: userId,
        action: 'MANUAL_TRADE_EXECUTED',
        resourceType: 'trade',
        resourceId: trade.id,
        metadata: {
          symbol: trade.symbol,
          contractType: trade.contractType,
          barrier: trade.barrier,
          stake: trade.stake,
          buyPrice: trade.buyPrice,
          currency: trade.currency,
          accountMode: trade.accountMode,
          markupPct: trade.markupPct,
          markupEstimate: trade.markupEstimate,
        },
      });

      invalidateDerivBalanceCache(userId);
      syncDerivConnectionAccounts(userId).catch(() => {});
      res.status(201).json({ trade });
    } catch (err: unknown) {
      if (err instanceof DerivApiAuthError) {
        res.status(401).json({ error: err.message, code: 'REQUIRES_REAUTHORIZATION' });
        return;
      }
      const message = err instanceof Error ? err.message : 'Deriv rejected trade execution.';
      const isTimeoutOrUncertain = /timed out|uncertain|closed/i.test(message);
      res.status(isTimeoutOrUncertain ? 504 : 502).json({
        error: isTimeoutOrUncertain
          ? `${message} Outcome uncertain — check your Deriv statement before retrying.`
          : message,
        uncertain: isTimeoutOrUncertain,
      });
    }
  });

  app.post('/api/trade/sell', requireAuth, async (req: AuthedRequest, res) => {
    const tradeId = String(req.body?.tradeId || '');
    const userTrades = store.listTrades(req.auth!.userId);
    const trade = userTrades.find((t) => t.id === tradeId);
    if (!trade || !trade.contractId) {
      res.status(404).json({ error: 'Open contract not found.' });
      return;
    }
    if (trade.status !== 'OPEN' && trade.status !== 'UNCERTAIN') {
      res.status(409).json({ error: 'Contract is already settled.', trade });
      return;
    }
    try {
      const sold = await derivGateway.sellOpenContract({
        userId: req.auth!.userId,
        accountLoginId: trade.accountLoginId,
        contractId: trade.contractId,
      });
      const profit = Number((sold.soldFor - trade.stake).toFixed(2));
      const settledAt = new Date().toISOString();

      const updated = store.transitionTradeStatusAtomic(trade.id, ['OPEN', 'UNCERTAIN'], (current) => ({
        ...current,
        payout: sold.soldFor,
        profit,
        status: 'SOLD',
        settledAt,
      }));

      if (!updated) {
        const latest = store.listTrades(req.auth!.userId).find((t) => t.id === trade.id);
        res.status(409).json({ error: 'Contract was already settled by the background worker.', trade: latest || trade });
        return;
      }

      const dbUpdated = await settleTradeInPrisma(updated, ['OPEN', 'UNCERTAIN']);
      if (!dbUpdated && getPrismaClient() !== null) {
        await hydrateUserFromPrisma(req.auth!.userId).catch(() => {});
        const latest = store.listTrades(req.auth!.userId).find((t) => t.id === trade.id);
        res.status(409).json({ error: 'Contract settlement already finalized.', trade: latest || updated });
        return;
      }

      if (updated.botId) {
        store.updateBotFromSettlement(req.auth!.userId, updated.botId, 'SOLD', profit);
      }

      invalidateDerivBalanceCache(req.auth!.userId);
      syncDerivConnectionAccounts(req.auth!.userId).catch(() => {});
      res.json({ trade: updated });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to close contract early.' });
    }
  });

  app.get('/api/trade/history', requireAuth, (req: AuthedRequest, res) => {
    const trades = store.listTrades(req.auth!.userId);
    res.json({ trades });
  });

  app.get('/api/trade/analytics', requireAuth, (req: AuthedRequest, res) => {
    const trades = store.listTrades(req.auth!.userId);
    const settled = trades.filter((t) => t.status === 'WON' || t.status === 'LOST' || t.status === 'SOLD');
    const wins = settled.filter((t) => t.profit > 0);
    const losses = settled.filter((t) => t.profit < 0);
    const grossProfit = wins.reduce((s, t) => s + t.profit, 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + t.profit, 0));
    const netPnl = settled.reduce((s, t) => s + t.profit, 0);

    const bySymbol: Record<string, { trades: number; netPnl: number; wins: number }> = {};
    for (const t of settled) {
      if (!bySymbol[t.symbol]) bySymbol[t.symbol] = { trades: 0, netPnl: 0, wins: 0 };
      bySymbol[t.symbol].trades += 1;
      bySymbol[t.symbol].netPnl = Number((bySymbol[t.symbol].netPnl + t.profit).toFixed(2));
      if (t.profit > 0) bySymbol[t.symbol].wins += 1;
    }

    res.json({
      totalTrades: trades.length,
      settledTrades: settled.length,
      openTrades: trades.filter((t) => t.status === 'OPEN').length,
      winRatePct: settled.length > 0 ? Number(((wins.length / settled.length) * 100).toFixed(2)) : 0,
      netPnl: Number(netPnl.toFixed(2)),
      grossProfit: Number(grossProfit.toFixed(2)),
      grossLoss: Number(grossLoss.toFixed(2)),
      profitFactor: grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(2)) : grossProfit > 0 ? 99 : 0,
      bySymbol,
    });
  });

  // --- Strategies & Strategy Lab ---
  app.get('/api/strategies/templates', (_req, res) => {
    res.json({ templates: STRATEGY_TEMPLATES });
  });

  app.get('/api/strategies', requireAuth, (req: AuthedRequest, res) => {
    res.json({ strategies: store.listStrategies(req.auth!.userId) });
  });

  app.post('/api/strategies', requireAuth, (req: AuthedRequest, res) => {
    const martingaleCheck = validateNoMartingaleConfig((req.body || {}) as Record<string, unknown>);
    if (!martingaleCheck.valid) {
      res.status(400).json({ error: martingaleCheck.reason });
      return;
    }
    const schema = z.object({
      id: z.string().optional(),
      name: z.string().trim().min(2).max(100),
      templateKey: z.string().min(2),
      description: z.string().max(400).default(''),
      dsl: z.object({
        combinator: z.enum(['AND', 'OR']),
        timeframe: z.enum(['60', '300', '900', '3600']),
        contractDirection: z.enum(['CALL', 'PUT', 'AUTO']),
        duration: z.number().int().positive(),
        durationUnit: z.enum(['t', 's', 'm']),
        entryConditions: z.array(z.any()).min(1),
        exitConditions: z.array(z.any()).default([]),
      }),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid strategy DSL.' });
      return;
    }
    const now = new Date().toISOString();
    const existing = parsed.data.id ? store.getStrategy(req.auth!.userId, parsed.data.id) : undefined;
    const saved = store.saveStrategy({
      id: existing?.id || generateId('str'),
      userId: req.auth!.userId,
      name: parsed.data.name,
      templateKey: parsed.data.templateKey as typeof STRATEGY_TEMPLATES[number]['key'],
      description: parsed.data.description,
      dsl: parsed.data.dsl,
      version: existing ? (existing.version || 1) + 1 : 1,
      parentStrategyId: existing?.parentStrategyId,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    });
    res.status(existing ? 200 : 201).json({ strategy: saved });
  });

  app.post('/api/strategies/:id/duplicate', requireAuth, (req: AuthedRequest, res) => {
    const orig = store.getStrategy(req.auth!.userId, String(req.params.id));
    if (!orig) return res.status(404).json({ error: 'Strategy not found.' });
    const nextVersion = (orig.version || 1) + 1;
    const now = new Date().toISOString();
    const clone = store.saveStrategy({
      ...orig,
      id: generateId('str'),
      name: `${orig.name.replace(/\s+v\d+$/i, '')} v${nextVersion}`,
      version: nextVersion,
      parentStrategyId: orig.parentStrategyId || orig.id,
      createdAt: now,
      updatedAt: now,
    });
    res.status(201).json({ strategy: clone });
  });

  app.delete('/api/strategies/:id', requireAuth, (req: AuthedRequest, res) => {
    const deleted = store.deleteStrategy(req.auth!.userId, String(req.params.id));
    if (!deleted) return res.status(404).json({ error: 'Strategy not found.' });
    res.json({ ok: true });
  });

  app.post('/api/lab/backtest', requireAuth, async (req: AuthedRequest, res) => {
    const sub = store.getSubscription(req.auth!.userId);
    const entitlements = getPlanEntitlements(sub.planId);

    const schema = z.object({
      symbol: z.string().default('R_100'),
      dsl: z.any(),
      initialCapital: z.number().positive().default(1000),
      stake: z.number().positive().default(10),
      payoutRate: z.number().positive().max(2).default(0.88),
      bars: z.number().int().min(30).max(5000).default(300),
      candles: z.array(z.any()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid backtest parameters.' });
      return;
    }

    const cappedBars = Math.min(parsed.data.bars, entitlements.historicalBacktestBars);
    const granularity = Number(parsed.data.dsl?.timeframe || 60);

    let candles = parsed.data.candles;
    if (!candles || candles.length === 0) {
      const live = await derivGateway.getCandles(parsed.data.symbol, granularity, cappedBars);
      if (live.source === 'UNAVAILABLE' || live.candles.length < 30) {
        res.status(503).json({
          error: 'Live historical Deriv candles are currently unavailable for backtesting. Ensure market feed connectivity and retry.',
          code: 'MARKET_DATA_UNAVAILABLE',
        });
        return;
      }
      candles = live.candles;
    }

    try {
      const report = runCausalBacktest({
        candles,
        dsl: parsed.data.dsl,
        initialCapital: parsed.data.initialCapital,
        stake: parsed.data.stake,
        payoutRate: parsed.data.payoutRate,
      });
      res.json({ report, planMaxBars: entitlements.historicalBacktestBars });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Backtest failed.' });
    }
  });

  // --- Bots ---
  app.get('/api/bots', requireAuth, (req: AuthedRequest, res) => {
    res.json({ bots: store.listBots(req.auth!.userId) });
  });

  app.post('/api/bots/validate-xml', requireAuth, (req: AuthedRequest, res) => {
    const rawXml = typeof req.body?.xml === 'string' ? req.body.xml : '';
    const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName : 'strategy.xml';
    const parsed = parseDerivXmlBot(rawXml, fileName);
    if (!parsed.valid) {
      res.status(400).json(parsed);
      return;
    }
    res.json(parsed);
  });

  app.post('/api/bots', requireAuth, (req: AuthedRequest, res) => {
    const sub = store.getSubscription(req.auth!.userId);
    const entitlements = getPlanEntitlements(sub.planId);
    const activeBotsCount = store.listBots(req.auth!.userId).filter((b) => b.state === 'RUNNING').length;
    if (activeBotsCount >= entitlements.maxActiveBots) {
      res.status(403).json({
        error: `Active bot cap (${entitlements.maxActiveBots}) reached for your ${entitlements.name} plan.`,
        code: 'PLAN_BOT_LIMIT',
      });
      return;
    }

    const digitTriggerSchema = z
      .object({
        kind: z.enum([
          'DIGIT_FREQ_BELOW',
          'DIGIT_FREQ_ABOVE',
          'EVEN_STREAK_GTE',
          'ODD_STREAK_GTE',
          'LAST_DIGIT_EQUALS',
        ]),
        digit: z.number().int().min(0).max(9).optional(),
        thresholdPct: z.number().min(0).max(100).optional(),
        minStreak: z.number().int().min(1).max(25).optional(),
        sampleWindow: z.union([z.literal(100), z.literal(200), z.literal(500), z.literal(1000)]).optional(),
      })
      .optional();

    const cfgSchema = z.object({
      name: z.string().trim().min(2).max(80),
      description: z.string().max(300).default(''),
      symbol: z.string().min(1),
      accountLoginId: z.string().min(1),
      accountMode: z.enum(['demo', 'real']),
      contractType: tradeContractSchema,
      strategyId: z.string().optional(),
      templateKey: z.string().min(2),
      dsl: z.any(),
      stake: z.number().positive(),
      maxTradesPerSession: z.number().int().min(1).max(500).default(20),
      maxDailyLoss: z.number().positive().default(100),
      maxDrawdownPct: z.number().positive().max(100).default(10),
      maxConsecutiveLosses: z.number().int().min(1).max(20).default(4),
      cooldownSeconds: z.number().int().min(1).max(3600).default(15),
      scheduleStartUtc: z.number().int().min(0).max(23).default(0),
      scheduleEndUtc: z.number().int().min(0).max(23).default(23),
      notifyOnTrade: z.boolean().default(true),
      paperMode: z.boolean().default(false),
      runnerMode: z.enum(['SERVER', 'BROWSER_OTP']).default('BROWSER_OTP'),
      barrier: z.string().max(16).optional(),
      targetDigit: z.number().int().min(0).max(9).optional(),
      digitTrigger: digitTriggerSchema,
      useMartingale: z.boolean().default(false),
      martingaleMultiplier: z.number().min(1.1).max(3).optional(),
      maxMartingaleSteps: z.number().int().min(1).max(5).optional(),
      martingaleAcknowledged: z.boolean().default(false),
      takeProfitUsd: z.number().positive().optional(),
      stopLossUsd: z.number().positive().optional(),
      xmlSourceName: z.string().max(120).optional(),
    });

    const parsed = cfgSchema.safeParse(req.body?.config || req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid bot configuration.' });
      return;
    }

    if (isDigitBarrierRequired(parsed.data.contractType) && !/^[0-9]$/.test(String(parsed.data.barrier || ''))) {
      res.status(400).json({
        error: `Contract type ${parsed.data.contractType} requires a single barrier digit (0-9).`,
      });
      return;
    }

    const mgCheck = validateBotMartingaleConfig(parsed.data as any);
    if (!mgCheck.valid) {
      res.status(400).json({ error: mgCheck.reason });
      return;
    }

    const bounds = validateBotRiskBounds(req.auth!.userId, parsed.data as any);
    if (!bounds.valid) {
      res.status(400).json({ error: bounds.reason });
      return;
    }

    const now = new Date().toISOString();
    const bot = store.saveBot({
      id: generateId('bot'),
      userId: req.auth!.userId,
      config: parsed.data as any,
      state: 'READY',
      tradesCount: 0,
      paperTradesCount: 0,
      winsCount: 0,
      lossesCount: 0,
      consecutiveLosses: 0,
      realizedPnl: 0,
      createdAt: now,
      updatedAt: now,
    });
    res.status(201).json({ bot });
  });

  app.post('/api/bots/:id/transition', requireAuth, (req: AuthedRequest, res) => {
    const targetState = String(req.body?.state || '') as BotLifecycleState;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
    const botRecord = store.getBot(req.auth!.userId, String(req.params.id));
    if (!botRecord) {
      res.status(404).json({ error: 'Bot not found.' });
      return;
    }

    if (targetState === 'RUNNING' && !botRecord.config.paperMode) {
      const autoCheck = checkAutomationEligibility(req.auth!.userId);
      if (!autoCheck.allowed) {
        res.status(403).json({
          error: autoCheck.reason,
          code: autoCheck.code,
          verificationStatus: autoCheck.verificationStatus,
        });
        return;
      }
      if (botRecord.config.accountMode === 'real' && !isRealTradingEnabled()) {
        res.status(403).json({
          error: 'Real-money automation is disabled on this environment (ENABLE_REAL_TRADING=false). Use a DEMO account.',
          code: 'REAL_TRADING_DISABLED',
        });
        return;
      }
    }

    try {
      const bot = botEngine.transitionBotState(req.auth!.userId, String(req.params.id), targetState, reason);
      res.json({ bot });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update bot state.' });
    }
  });

  app.post('/api/bots/:id/preflight', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.auth!.userId;
    const bot = store.getBot(userId, String(req.params.id));
    if (!bot) {
      res.status(404).json({ error: 'Bot not found.' });
      return;
    }

    if (!bot.config.paperMode) {
      const autoCheck = checkAutomationEligibility(userId);
      if (!autoCheck.allowed) {
        res.status(403).json({ allowed: false, code: autoCheck.code, error: autoCheck.reason });
        return;
      }
      if (bot.config.accountMode === 'real' && !isRealTradingEnabled()) {
        res.status(403).json({
          allowed: false,
          code: 'REAL_TRADING_DISABLED',
          error: 'Real-money automation is disabled (ENABLE_REAL_TRADING=false).',
        });
        return;
      }
    }

    const stake = Number(req.body?.stake ?? bot.config.stake);
    const conn = getSafeDerivConnection(userId);
    const account = conn.accounts.find((a) => a.loginId === bot.config.accountLoginId) ||
      conn.accounts.find((a) => a.loginId === conn.activeLoginId);
    const risk = evaluateTradeRisk({
      userId,
      botId: bot.id,
      symbol: bot.config.symbol,
      stake,
      accountMode: (account?.accountType || bot.config.accountMode) as 'demo' | 'real',
      executionSource: 'AUTOMATED',
      accountBalance: account?.balance ?? 0,
      connectionConnected: conn.connected,
      consecutiveLossesOverride: bot.consecutiveLosses,
    });
    if (!risk.allowed) {
      res.status(403).json({ allowed: false, code: risk.ruleCode, error: risk.reason });
      return;
    }
    res.json({ allowed: true, code: 'OK' });
  });

  app.post('/api/bots/:id/browser-trade', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.auth!.userId;
    const bot = store.getBot(userId, String(req.params.id));
    if (!bot) {
      res.status(404).json({ error: 'Bot not found.' });
      return;
    }

    const schema = z.object({
      contractId: z.string().min(1),
      transactionRef: z.string().optional(),
      accountLoginId: z.string().min(1),
      accountMode: z.enum(['demo', 'real']),
      symbol: z.string().min(1),
      contractType: tradeContractSchema,
      barrier: z.string().max(16).optional(),
      stake: z.number().positive(),
      buyPrice: z.number().nonnegative().optional(),
      payout: z.number().nonnegative(),
      profit: z.number().optional(),
      entrySpot: z.number().optional(),
      exitSpot: z.number().optional(),
      currency: z.string().min(2).max(6),
      status: z.enum(['OPEN', 'WON', 'LOST', 'SOLD', 'UNCERTAIN']),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid browser bot trade payload.' });
      return;
    }

    const existing = store
      .listTrades(userId)
      .find((t) => t.contractId === parsed.data.contractId && t.botId === bot.id);

    const now = new Date().toISOString();
    const isSettled =
      parsed.data.status === 'WON' || parsed.data.status === 'LOST' || parsed.data.status === 'SOLD';

    const saved = store.saveTrade({
      id: existing?.id || generateId('trd'),
      userId,
      botId: bot.id,
      strategyId: bot.config.strategyId,
      accountLoginId: parsed.data.accountLoginId,
      accountMode: parsed.data.accountMode,
      symbol: parsed.data.symbol,
      contractType: parsed.data.contractType,
      contractId: parsed.data.contractId,
      transactionRef: parsed.data.transactionRef,
      barrier: parsed.data.barrier,
      targetDigit:
        parsed.data.barrier !== undefined && /^[0-9]$/.test(parsed.data.barrier)
          ? Number(parsed.data.barrier)
          : undefined,
      stake: parsed.data.stake,
      buyPrice: parsed.data.buyPrice ?? parsed.data.stake,
      currency: parsed.data.currency,
      payout: parsed.data.payout,
      profit: parsed.data.profit ?? 0,
      entrySpot: parsed.data.entrySpot,
      exitSpot: parsed.data.exitSpot,
      status: parsed.data.status,
      executionSource: 'AUTOMATED',
      openedAt: existing?.openedAt || now,
      expiresAt: computeTradeExpiresAt(
        existing?.openedAt || now,
        bot.config.dsl?.duration || 1,
        bot.config.dsl?.durationUnit || 't',
        parsed.data.symbol
      ),
      settledAt: isSettled ? now : existing?.settledAt,
      reconciledAt: isSettled ? now : existing?.reconciledAt,
    });

    if (!existing) {
      store.incrementBotTradesCount(userId, bot.id);
    }
    if (
      isSettled &&
      (!existing || (existing.status !== 'WON' && existing.status !== 'LOST' && existing.status !== 'SOLD'))
    ) {
      store.updateBotFromSettlement(
        userId,
        bot.id,
        parsed.data.status as 'WON' | 'LOST' | 'SOLD',
        parsed.data.profit ?? 0
      );
    }

    res.status(existing ? 200 : 201).json({ trade: saved, bot: store.getBot(userId, bot.id) });
  });

  app.delete('/api/bots/:id', requireAuth, (req: AuthedRequest, res) => {
    const deleted = store.deleteBot(req.auth!.userId, String(req.params.id));
    if (!deleted) return res.status(404).json({ error: 'Bot not found.' });
    res.json({ ok: true });
  });

  // --- Risk Engine ---
  app.get('/api/risk/limits', requireAuth, (req: AuthedRequest, res) => {
    res.json({ limits: store.getRiskLimit(req.auth!.userId) });
  });

  app.put('/api/risk/limits', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({
      maxStakePerTrade: z.number().positive().max(10000),
      maxDailyLoss: z.number().positive().max(100000),
      maxDrawdownPct: z.number().positive().max(100),
      maxOpenExposure: z.number().positive().max(100000),
      maxConcurrentTrades: z.number().int().min(1).max(25),
      maxConsecutiveLosses: z.number().int().min(1).max(25),
      cooldownSeconds: z.number().int().min(5).max(3600),
      scheduleStartUtc: z.number().int().min(0).max(23),
      scheduleEndUtc: z.number().int().min(0).max(23),
      realAutomationEnabled: z.boolean(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid risk limit parameters.' });
      return;
    }
    const current = store.getRiskLimit(req.auth!.userId);
    const saved = store.saveRiskLimit({
      ...current,
      ...parsed.data,
      userId: req.auth!.userId,
      updatedAt: new Date().toISOString(),
    });
    store.addAuditLog({
      userId: req.auth!.userId,
      actorId: req.auth!.userId,
      action: 'RISK_LIMITS_UPDATED',
      resourceType: 'risk_limits',
      resourceId: req.auth!.userId,
    });
    res.json({ limits: saved });
  });

  app.post('/api/risk/emergency-stop', requireAuth, (req: AuthedRequest, res) => {
    const reason = String(req.body?.reason || 'Manual emergency stop triggered by user.');
    const limits = activateEmergencyStop(req.auth!.userId, reason);
    res.json({ limits });
  });

  app.post('/api/risk/reset-emergency-stop', requireAuth, (req: AuthedRequest, res) => {
    const current = store.getRiskLimit(req.auth!.userId);
    const updated = store.saveRiskLimit({
      ...current,
      emergencyStopActive: false,
      updatedAt: new Date().toISOString(),
    });
    store.addAuditLog({
      userId: req.auth!.userId,
      actorId: req.auth!.userId,
      action: 'EMERGENCY_STOP_RESET',
      resourceType: 'risk_limits',
      resourceId: req.auth!.userId,
    });
    res.json({ limits: updated });
  });

  app.get('/api/risk/events', requireAuth, (req: AuthedRequest, res) => {
    res.json({ events: store.listRiskEvents(req.auth!.userId) });
  });

  // --- Deriv Wallet REST v1, Cashier Handoff & Optional Transfers ---
  app.get('/api/wallet/summary', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.auth!.userId;
    const accounts = getWalletSummaryForUser(userId);
    const cashierLinks = getCashierLinks();
    const conn = getSafeDerivConnection(userId, getRequestOrigin(req));
    const paymentScopeGranted = conn.scopes.includes('payment');
    const forceRefresh = req.query.refresh === '1';

    let wallets: Awaited<ReturnType<typeof fetchDerivWallets>>['wallets'] = [];
    let walletsCached = false;
    let walletsError: string | null = null;

    if (conn.connected && paymentScopeGranted) {
      try {
        const wRes = await fetchDerivWallets(userId, { forceRefresh });
        wallets = wRes.wallets;
        walletsCached = wRes.cached;
      } catch (err: unknown) {
        if (err instanceof DerivApiAuthError) {
          walletsError = 'REQUIRES_REAUTHORIZATION';
        } else {
          walletsError = err instanceof Error ? err.message : 'Unable to fetch Deriv wallets.';
        }
      }
    } else if (conn.status === 'REQUIRES_REAUTHORIZATION' || conn.status === 'EXPIRED') {
      walletsError = 'REQUIRES_REAUTHORIZATION';
    }

    res.json({
      accounts,
      cashierLinks,
      wallets,
      walletsCached,
      walletsError,
      paymentScopeGranted,
      transfersEnabled: isWalletTransfersEnabled(),
    });
  });

  app.get('/api/wallet/transactions', requireAuth, async (req: AuthedRequest, res) => {
    const walletType = typeof req.query.walletType === 'string' ? req.query.walletType : 'main';
    const currency = typeof req.query.currency === 'string' ? req.query.currency : undefined;
    const startDateTime = typeof req.query.startDateTime === 'string' ? req.query.startDateTime : undefined;
    const endDateTime = typeof req.query.endDateTime === 'string' ? req.query.endDateTime : undefined;
    const perPageRaw = req.query.perPage !== undefined ? Number(req.query.perPage) : undefined;
    const pageCursor = typeof req.query.pageCursor === 'string' ? req.query.pageCursor : undefined;
    const forceRefresh = req.query.refresh === '1';

    try {
      const result = await fetchDerivWalletTransactions(req.auth!.userId, {
        walletType,
        currency,
        startDateTime,
        endDateTime,
        perPage: Number.isFinite(perPageRaw) ? perPageRaw : undefined,
        pageCursor,
        forceRefresh,
      });
      res.json(result);
    } catch (err: unknown) {
      if (err instanceof DerivApiAuthError) {
        res.status(401).json({ error: err.message, code: 'REQUIRES_REAUTHORIZATION' });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to load wallet transactions.' });
    }
  });

  app.get('/api/wallet/export', requireAuth, async (req: AuthedRequest, res) => {
    const walletType = typeof req.query.walletType === 'string' ? req.query.walletType : 'main';
    try {
      const csv = await exportTransactionsCsv(req.auth!.userId, walletType);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="quantis-wallet-${walletType}.csv"`);
      res.send(csv);
    } catch (err: unknown) {
      if (err instanceof DerivApiAuthError) {
        res.status(401).json({ error: err.message, code: 'REQUIRES_REAUTHORIZATION' });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to export wallet transactions.' });
    }
  });

  app.get('/api/wallet/exchange-rate', requireAuth, async (req: AuthedRequest, res) => {
    if (!isWalletTransfersEnabled()) {
      res.status(403).json({ error: 'Own-account wallet transfers are disabled on this deployment.' });
      return;
    }
    const sourceCurrency = String(req.query.sourceCurrency || '').trim();
    const destinationCurrency = String(req.query.destinationCurrency || '').trim();
    if (!sourceCurrency || !destinationCurrency) {
      res.status(400).json({ error: 'sourceCurrency and destinationCurrency are required.' });
      return;
    }
    try {
      const rate = await fetchDerivExchangeRate(req.auth!.userId, {
        sourceCurrency,
        destinationCurrency,
      });
      res.json(rate);
    } catch (err: unknown) {
      if (err instanceof DerivApiAuthError) {
        res.status(401).json({ error: err.message, code: 'REQUIRES_REAUTHORIZATION' });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to fetch exchange rate.' });
    }
  });

  const transferPayloadSchema = z.object({
    requestId: z.string().min(4).max(120).optional(),
    fromAccount: z.string().min(1).max(64),
    toAccount: z.string().min(1).max(64),
    amount: z.union([z.number().positive(), z.string().regex(/^\d+(\.\d+)?$/)]),
    currency: z.string().min(2).max(10),
    destinationCurrency: z.string().min(2).max(10).optional(),
    rateToken: z.string().min(1).optional(),
    platformTransfer: z.boolean().optional(),
  });

  app.post('/api/wallet/transfers/validate', requireAuth, async (req: AuthedRequest, res) => {
    if (!isWalletTransfersEnabled()) {
      res.status(403).json({ error: 'Own-account wallet transfers are disabled on this deployment.' });
      return;
    }
    const parsed = transferPayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid transfer validation payload.' });
      return;
    }
    if (parsed.data.amount === undefined) {
      res.status(400).json({ error: 'Transfer amount is required.' });
      return;
    }
    const transferPayload = {
      ...parsed.data,
      amount: parsed.data.amount,
    };
    try {
      const result = await validateDerivTransfer(req.auth!.userId, transferPayload);
      res.json(result);
    } catch (err: unknown) {
      if (err instanceof DerivApiAuthError) {
        res.status(401).json({ error: err.message, code: 'REQUIRES_REAUTHORIZATION' });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Transfer validation failed.' });
    }
  });

  app.post('/api/wallet/transfers', requireAuth, rateLimit(20, 60_000), async (req: AuthedRequest, res) => {
    if (!isWalletTransfersEnabled()) {
      res.status(403).json({ error: 'Own-account wallet transfers are disabled on this deployment.' });
      return;
    }
    const parsed = transferPayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid transfer payload.' });
      return;
    }
    if (parsed.data.amount === undefined) {
      res.status(400).json({ error: 'Transfer amount is required.' });
      return;
    }
    const transferPayload = {
      ...parsed.data,
      amount: parsed.data.amount,
    };
    try {
      const result = await executeDerivTransfer(req.auth!.userId, transferPayload);
      res.status(201).json(result);
    } catch (err: unknown) {
      if (err instanceof DerivApiAuthError) {
        res.status(401).json({ error: err.message, code: 'REQUIRES_REAUTHORIZATION' });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Transfer execution failed.' });
    }
  });

  // --- Journal ---
  app.get('/api/journal', requireAuth, (req: AuthedRequest, res) => {
    res.json({ entries: store.listJournalEntries(req.auth!.userId) });
  });

  app.post('/api/journal', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({
      id: z.string().optional(),
      tradeId: z.string().optional(),
      title: z.string().trim().min(2).max(160),
      notes: z.string().max(4000).default(''),
      strategyTag: z.string().max(60).default('General'),
      marketObservation: z.string().max(2000).default(''),
      reflection: z.string().max(2000).default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid journal entry.' });
      return;
    }
    const now = new Date().toISOString();
    const entry = store.saveJournalEntry({
      id: parsed.data.id || generateId('jrn'),
      userId: req.auth!.userId,
      tradeId: parsed.data.tradeId,
      title: parsed.data.title,
      notes: parsed.data.notes,
      strategyTag: parsed.data.strategyTag,
      marketObservation: parsed.data.marketObservation,
      reflection: parsed.data.reflection,
      createdAt: now,
      updatedAt: now,
    });
    res.status(201).json({ entry });
  });

  app.delete('/api/journal/:id', requireAuth, (req: AuthedRequest, res) => {
    const ok = store.deleteJournalEntry(req.auth!.userId, String(req.params.id));
    if (!ok) return res.status(404).json({ error: 'Journal entry not found.' });
    res.json({ ok: true });
  });

  // --- Notifications ---
  app.get('/api/notifications', requireAuth, (req: AuthedRequest, res) => {
    res.json({ notifications: store.listNotifications(req.auth!.userId) });
  });

  app.post('/api/notifications/:id/read', requireAuth, (req: AuthedRequest, res) => {
    const ok = store.markNotificationRead(req.auth!.userId, String(req.params.id));
    if (!ok) return res.status(404).json({ error: 'Notification not found.' });
    res.json({ ok: true });
  });

  app.post('/api/notifications/read-all', requireAuth, (req: AuthedRequest, res) => {
    store.markAllNotificationsRead(req.auth!.userId);
    res.json({ ok: true });
  });

  // --- Billing & Subscriptions ---
  app.get('/api/billing/plans', (_req, res) => {
    res.json({
      plans: Object.values(PLAN_ENTITLEMENTS),
      stripeConfigured: Boolean(process.env.STRIPE_SECRET_KEY),
    });
  });

  app.get('/api/billing/subscription', requireAuth, (req: AuthedRequest, res) => {
    const sub = store.getSubscription(req.auth!.userId);
    res.json({ subscription: { ...sub, entitlements: getPlanEntitlements(sub.planId) } });
  });

  app.post('/api/billing/select-plan', requireAuth, (req: AuthedRequest, res) => {
    const planId = String(req.body?.planId || '') as PlanId;
    if (!(planId in PLAN_ENTITLEMENTS)) {
      res.status(400).json({ error: 'Unknown subscription tier.' });
      return;
    }
    if (planId !== 'free' && !process.env.STRIPE_SECRET_KEY) {
      res.status(503).json({
        error: 'Paid plan checkout requires STRIPE_SECRET_KEY configuration on the server.',
        code: 'BILLING_PROVIDER_UNCONFIGURED',
      });
      return;
    }
    const sub = store.setSubscription({
      userId: req.auth!.userId,
      planId,
      status: 'ACTIVE',
      updatedAt: new Date().toISOString(),
    });
    res.json({ subscription: { ...sub, entitlements: getPlanEntitlements(sub.planId) } });
  });

  // --- Support Tickets ---
  const resolveSenderLabel = (userId: string): string => {
    const u = store.findUserById(userId);
    const conn = getSafeDerivConnection(userId);
    return u?.fullName || conn.activeLoginId || userId;
  };

  app.get('/api/support/tickets', requireAuth, (req: AuthedRequest, res) => {
    res.json({ tickets: store.listSupportTickets(req.auth!.userId) });
  });

  app.post('/api/support/tickets', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({
      subject: z.string().trim().min(3).max(160),
      category: z.string().trim().min(2).max(60).default('General'),
      priority: z.enum(['LOW', 'NORMAL', 'HIGH']).default('NORMAL'),
      message: z.string().trim().min(5).max(4000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid ticket submission.' });
      return;
    }
    const now = new Date().toISOString();
    const ticket = store.saveSupportTicket({
      id: generateId('tkt'),
      userId: req.auth!.userId,
      subject: parsed.data.subject,
      category: parsed.data.category,
      priority: parsed.data.priority,
      status: 'OPEN',
      messages: [
        {
          id: generateId('msg'),
          senderRole: req.auth!.role,
          senderLabel: resolveSenderLabel(req.auth!.userId),
          body: parsed.data.message,
          createdAt: now,
        },
      ],
      createdAt: now,
      updatedAt: now,
    });
    res.status(201).json({ ticket });
  });

  app.post('/api/support/tickets/:id/reply', requireAuth, (req: AuthedRequest, res) => {
    const ticket = store.listSupportTickets(req.auth!.userId).find((t) => t.id === req.params.id);
    if (!ticket) return res.status(404).json({ error: 'Support ticket not found.' });
    const body = String(req.body?.message || '').trim();
    if (body.length < 2) return res.status(400).json({ error: 'Reply cannot be empty.' });
    const now = new Date().toISOString();
    const updated = store.saveSupportTicket({
      ...ticket,
      messages: [
        ...ticket.messages,
        {
          id: generateId('msg'),
          senderRole: req.auth!.role,
          senderLabel: resolveSenderLabel(req.auth!.userId),
          body,
          createdAt: now,
        },
      ],
      updatedAt: now,
    });
    res.json({ ticket: updated });
  });

  // --- AI Quantitative Intelligence Assistant ---
  app.get('/api/ai/status', requireAuth, (req: AuthedRequest, res) => {
    const sub = store.getSubscription(req.auth!.userId);
    const entitlements = getPlanEntitlements(sub.planId);
    const used = store.getAiUsage(req.auth!.userId);
    res.json({
      configured: isAiConfigured(),
      dailyQuota: entitlements.aiDailyQuota,
      usedToday: used,
      remainingQuota: Math.max(0, entitlements.aiDailyQuota - used),
    });
  });

  app.post('/api/ai/query', requireAuth, rateLimit(20, 60_000), async (req: AuthedRequest, res) => {
    const prompt = String(req.body?.prompt || '').trim();
    const symbol = typeof req.body?.symbol === 'string' ? req.body.symbol : undefined;
    const context =
      req.body?.context && typeof req.body.context === 'object'
        ? {
            route: typeof req.body.context.route === 'string' ? req.body.context.route.slice(0, 120) : undefined,
            pageTitle: typeof req.body.context.pageTitle === 'string' ? req.body.context.pageTitle.slice(0, 80) : undefined,
          }
        : undefined;

    if (prompt.length < 2 || prompt.length > 2000) {
      res.status(400).json({ error: 'Prompt must be between 2 and 2000 characters.' });
      return;
    }
    try {
      const result = await runQuantisAiQuery({ userId: req.auth!.userId, prompt, symbol, context });
      res.json(result);
    } catch (err: unknown) {
      const status = (err as { statusCode?: number }).statusCode || 500;
      const code = (err as { code?: string }).code || 'AI_ERROR';
      res.status(status).json({ error: err instanceof Error ? err.message : 'AI request failed.', code });
    }
  });

  app.post('/api/ai/journal-coach', requireAuth, rateLimit(12, 60_000), async (req: AuthedRequest, res) => {
    const coach = await runJournalCoach(req.auth!.userId);
    res.json(coach);
  });

  // --- Admin Operations Console (Strict RBAC) ---
  const adminGuard = requireRoles(['SUPPORT', 'MODERATOR', 'ADMIN', 'SUPER_ADMIN']);

  app.get('/api/admin/overview', adminGuard, async (_req, res) => {
    const users = store.listUsers();
    const connections = store.listAllDerivConnections();
    const bots = store.listBots();
    const trades = store.listTrades();
    const tickets = store.listSupportTickets();
    const db = await checkDatabaseReadiness();

    res.json({
      stats: {
        totalUsers: users.length,
        activeUsers: users.filter((u) => u.status === 'ACTIVE').length,
        connectedDerivAccounts: connections.filter((c) => c.status === 'CONNECTED').length,
        runningBots: bots.filter((b) => b.state === 'RUNNING').length,
        riskLockedBots: bots.filter((b) => b.state === 'RISK_LOCKED').length,
        totalTrades: trades.length,
        realTradesCount: trades.filter((t) => t.accountMode === 'real' && t.status !== 'FAILED').length,
        configuredMarkupPct: getConfiguredMarkupPct(),
        schemaMismatchesCount: getSchemaMismatchDiagnostics().totalMismatches,
        openSupportTickets: tickets.filter((t) => t.status === 'OPEN' || t.status === 'IN_PROGRESS').length,
      },
      database: db,
      feed: derivGateway.getStatus(),
    });
  });

  app.get('/api/admin/users', adminGuard, (_req, res) => {
    const subs = store.listAllSubscriptions();
    const conns = store.listAllDerivConnections();
    const users = store.listUsers().map((u) => {
      const sub = subs.find((s) => s.userId === u.id);
      const conn = conns.find((c) => c.userId === u.id);
      return {
        ...sanitizeUser(u),
        planId: sub?.planId || 'free',
        derivStatus: conn?.status || 'DISCONNECTED',
        derivAccountsCount: conn?.accounts.length || 0,
      };
    });
    res.json({ users });
  });

  app.patch('/api/admin/users/:id/status', requireRoles(['ADMIN', 'SUPER_ADMIN']), (req: AuthedRequest, res) => {
    const target = store.findUserById(String(req.params.id));
    if (!target) return res.status(404).json({ error: 'User not found.' });
    const status = String(req.body?.status || '') as UserStatus;
    if (!['ACTIVE', 'SUSPENDED'].includes(status)) {
      res.status(400).json({ error: 'Status must be ACTIVE or SUSPENDED.' });
      return;
    }
    const updated = store.upsertUser({ ...target, status, updatedAt: new Date().toISOString() });
    store.addAuditLog({
      userId: target.id,
      actorId: req.auth!.userId,
      action: `ADMIN_USER_STATUS_${status}`,
      resourceType: 'user',
      resourceId: target.id,
    });
    res.json({ user: sanitizeUser(updated) });
  });

  app.patch('/api/admin/users/:id/role', requireRoles(['SUPER_ADMIN']), (req: AuthedRequest, res) => {
    const target = store.findUserById(String(req.params.id));
    if (!target) return res.status(404).json({ error: 'User not found.' });
    const role = String(req.body?.role || '') as UserRole;
    if (!['USER', 'SUPPORT', 'MODERATOR', 'ADMIN', 'SUPER_ADMIN'].includes(role)) {
      res.status(400).json({ error: 'Invalid role.' });
      return;
    }
    const updated = store.upsertUser({ ...target, role, updatedAt: new Date().toISOString() });
    store.addAuditLog({
      userId: target.id,
      actorId: req.auth!.userId,
      action: `ADMIN_ROLE_ASSIGNED_${role}`,
      resourceType: 'user',
      resourceId: target.id,
    });
    res.json({ user: sanitizeUser(updated) });
  });

  app.get('/api/admin/connections', adminGuard, (_req, res) => {
    const connections = store.listAllDerivConnections().map((c) => ({
      userId: c.userId,
      primaryLoginId: c.primaryLoginId,
      activeLoginId: c.activeLoginId,
      status: c.status,
      scopes: c.scopes,
      accounts: c.accounts,
      lastSyncedAt: c.lastSyncedAt,
    }));
    res.json({ connections });
  });

  app.get('/api/admin/bots', adminGuard, (_req, res) => {
    res.json({ bots: store.listBots() });
  });

  app.post('/api/admin/bots/:id/halt', requireRoles(['ADMIN', 'SUPER_ADMIN', 'MODERATOR']), (req: AuthedRequest, res) => {
    const bot = store.listBots().find((b) => b.id === req.params.id);
    if (!bot) return res.status(404).json({ error: 'Bot not found.' });
    const updated = store.saveBot({
      ...bot,
      state: 'RISK_LOCKED',
      haltReason: String(req.body?.reason || 'Halted by platform administrator.'),
      updatedAt: new Date().toISOString(),
    });
    store.addNotification(bot.userId, 'BOT_STATUS', `Bot Halted by Admin (${bot.config.name})`, updated.haltReason || 'Risk review.');
    store.addAuditLog({
      userId: bot.userId,
      actorId: req.auth!.userId,
      action: 'ADMIN_BOT_HALTED',
      resourceType: 'bot',
      resourceId: bot.id,
    });
    res.json({ bot: updated });
  });

  app.get('/api/admin/subscriptions', adminGuard, (_req, res) => {
    res.json({ subscriptions: store.listAllSubscriptions() });
  });

  // --- Admin App Markup & Commissions Analytics ---
  app.get('/api/admin/commissions', adminGuard, async (req, res) => {
    const fromDate = typeof req.query.from === 'string' && req.query.from.trim() ? req.query.from.trim().slice(0, 10) : undefined;
    const toDate = typeof req.query.to === 'string' && req.query.to.trim() ? req.query.to.trim().slice(0, 10) : undefined;
    const statistics = await store.listMarkupStatisticsAsync(fromDate, toDate);
    const report = buildCommissionsReport({
      trades: store.listTrades(),
      statistics,
      fromDate,
      toDate,
    });
    res.json(report);
  });

  app.post('/api/admin/commissions/reconcile', requireRoles(['ADMIN', 'SUPER_ADMIN']), async (req: AuthedRequest, res) => {
    const fromDate = typeof req.body?.from === 'string' && req.body.from.trim() ? req.body.from.trim().slice(0, 10) : undefined;
    const toDate = typeof req.body?.to === 'string' && req.body.to.trim() ? req.body.to.trim().slice(0, 10) : undefined;
    const adminConn = store.getDerivConnection(req.auth!.userId);
    const adminAccessToken =
      adminConn?.accessToken && adminConn.scopes.includes('application_read')
        ? adminConn.accessToken
        : undefined;

    try {
      const outcome = await reconcileMarkupStatistics({
        fromDate,
        toDate,
        adminAccessToken,
      });
      res.json(outcome);
    } catch (err: unknown) {
      res.status(502).json({
        reconciled: false,
        error: err instanceof Error ? err.message : 'Unable to reconcile Deriv markup statistics.',
      });
    }
  });

  app.get('/api/admin/commissions/export', adminGuard, async (req, res) => {
    const fromDate = typeof req.query.from === 'string' && req.query.from.trim() ? req.query.from.trim().slice(0, 10) : undefined;
    const toDate = typeof req.query.to === 'string' && req.query.to.trim() ? req.query.to.trim().slice(0, 10) : undefined;
    const statistics = await store.listMarkupStatisticsAsync(fromDate, toDate);
    const report = buildCommissionsReport({
      trades: store.listTrades(),
      statistics,
      fromDate,
      toDate,
    });
    const csv = exportCommissionsCsv(report);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="quantis-commissions-report.csv"');
    res.send(csv);
  });

  app.get('/api/admin/partner-overview', adminGuard, async (req, res) => {
    const cfg = getDerivOAuthConfig();
    const pat = process.env.DERIV_OWNER_PAT?.trim();
    const startDate =
      typeof req.query.start_date === 'string' && req.query.start_date.trim()
        ? req.query.start_date.trim().slice(0, 10)
        : new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10);
    const endDate =
      typeof req.query.end_date === 'string' && req.query.end_date.trim()
        ? req.query.end_date.trim().slice(0, 10)
        : new Date().toISOString().slice(0, 10);

    const attrs = store.listAllAttributions();
    const localSummary = {
      signupsInitiated: attrs.filter((a) => a.signupInitiatedOnQuantis).length,
      verifiedTagged: attrs.filter((a) => a.verificationStatus === 'VERIFIED_TAGGED').length,
      notTagged: attrs.filter((a) => a.verificationStatus === 'NOT_TAGGED').length,
      unverified: attrs.filter((a) => !a.verificationStatus || a.verificationStatus === 'UNVERIFIED').length,
    };

    if (!pat || !cfg.clientId) {
      res.json({
        connected: false,
        status: 'PARTNER REPORTING NOT CONNECTED',
        reason: 'DERIV_OWNER_PAT and DERIV_CLIENT_ID must be configured to query live Deriv partner analytics.',
        overview: null,
        localSummary,
      });
      return;
    }

    try {
      const overviewUrl = new URL(`${cfg.apiRootUrl}/partners/analytics/v1/overview`);
      overviewUrl.searchParams.set('start_date', startDate);
      overviewUrl.searchParams.set('end_date', endDate);
      const ovResp = await fetch(overviewUrl.toString(), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${pat}`,
          'Deriv-App-ID': cfg.clientId,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(5000),
      });
      if (!ovResp.ok) {
        const errDetail = await ovResp.text().catch(() => '');
        res.json({
          connected: false,
          status: 'PARTNER REPORTING NOT CONNECTED',
          reason: `Deriv partner overview returned HTTP ${ovResp.status}: ${errDetail.slice(0, 160) || ovResp.statusText}`,
          overview: null,
          localSummary,
        });
        return;
      }
      const rawJson = (await ovResp.json()) as unknown;
      const parsed = PartnerAnalyticsOverviewEnvelopeSchema.safeParse(rawJson);
      res.json({
        connected: true,
        status: 'CONNECTED',
        overview: parsed.success ? parsed.data.data : rawJson,
        localSummary,
      });
    } catch (err: unknown) {
      res.json({
        connected: false,
        status: 'PARTNER REPORTING NOT CONNECTED',
        reason: err instanceof Error ? err.message : 'Unable to reach Deriv partner reporting API.',
        overview: null,
        localSummary,
      });
    }
  });

  app.post('/api/admin/partner-tags/check', requireRoles(['ADMIN', 'SUPER_ADMIN']), async (req: AuthedRequest, res) => {
    const cfg = getDerivOAuthConfig();
    const pat = process.env.DERIV_OWNER_PAT?.trim();
    if (!pat || !cfg.clientId) {
      res.json({
        connected: false,
        status: 'PARTNER REPORTING NOT CONNECTED',
        reason: 'DERIV_OWNER_PAT and DERIV_CLIENT_ID are required to verify client tags with Deriv.',
        checkedCount: 0,
        results: [],
      });
      return;
    }

    const requestedIds = Array.isArray(req.body?.loginIds)
      ? (req.body.loginIds as unknown[])
          .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          .map((x) => x.trim())
      : [];

    const conns = store.listAllDerivConnections();
    const defaultLoginIds = conns.flatMap((c) => c.accounts.map((a) => a.loginId));
    const loginIds = Array.from(new Set(requestedIds.length > 0 ? requestedIds : defaultLoginIds)).slice(0, 100);

    if (loginIds.length === 0) {
      res.json({
        connected: true,
        status: 'CONNECTED',
        checkedCount: 0,
        results: [],
      });
      return;
    }

    try {
      const resp = await fetch(`${cfg.apiRootUrl}/partners/client-tags/check`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${pat}`,
          'Deriv-App-ID': cfg.clientId,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ account_ids: loginIds }),
        signal: AbortSignal.timeout(6000),
      });

      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        res.json({
          connected: false,
          status: 'PARTNER REPORTING NOT CONNECTED',
          reason: `Deriv client-tags/check returned HTTP ${resp.status}: ${errText.slice(0, 180) || resp.statusText}`,
          checkedCount: 0,
          results: [],
        });
        return;
      }

      const payload = (await resp.json()) as unknown;
      const parsed = parsePartnerClientTagsPayload(payload);
      const checkedAt = new Date().toISOString();

      for (const row of parsed) {
        const ownerId = store.findUserIdByDerivAccounts([row.accountId]);
        if (ownerId) {
          const verificationStatus =
            row.isTagged === true
              ? 'VERIFIED_TAGGED'
              : row.isTagged === false
                ? 'NOT_TAGGED'
                : 'UNKNOWN';
          store.updateAttributionVerification(ownerId, {
            verificationStatus,
            isTaggedByDeriv: row.isTagged,
            checkedAt,
          });
        }
      }

      res.json({
        connected: true,
        status: 'CONNECTED',
        checkedCount: parsed.length,
        checkedAt,
        results: parsed,
      });
    } catch (err: unknown) {
      res.json({
        connected: false,
        status: 'PARTNER REPORTING NOT CONNECTED',
        reason: err instanceof Error ? err.message : 'Unable to reach Deriv client-tags API.',
        checkedCount: 0,
        results: [],
      });
    }
  });

  app.get('/api/admin/audit', adminGuard, (_req, res) => {
    res.json({ logs: store.listAuditLogs() });
  });

  app.get('/api/admin/support', adminGuard, (_req, res) => {
    res.json({ tickets: store.listSupportTickets() });
  });

  app.post('/api/admin/support/:id/reply', adminGuard, (req: AuthedRequest, res) => {
    const ticket = store.listSupportTickets().find((t) => t.id === req.params.id);
    if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });
    const body = String(req.body?.message || '').trim();
    if (!body) return res.status(400).json({ error: 'Message required.' });
    const now = new Date().toISOString();
    const updated = store.saveSupportTicket({
      ...ticket,
      status: req.body?.status || 'IN_PROGRESS',
      messages: [
        ...ticket.messages,
        {
          id: generateId('msg'),
          senderRole: req.auth!.role,
          senderLabel: resolveSenderLabel(req.auth!.userId),
          body,
          createdAt: now,
        },
      ],
      updatedAt: now,
    });
    res.json({ ticket: updated });
  });

  app.get('/api/admin/system', adminGuard, async (_req, res) => {
    const db = await checkDatabaseReadiness();
    const notif = getNotificationDeliveryStatus();
    res.json({
      runtime: {
        nodeVersion: process.version,
        uptimeSeconds: Math.floor(process.uptime()),
        env: process.env.NODE_ENV || 'development',
      },
      database: db,
      integrations: {
        derivOAuthConfigured: isDerivOAuthConfigured(),
        aiConfigured: isAiConfigured(),
        stripeConfigured: Boolean(process.env.STRIPE_SECRET_KEY),
        emailConfigured: notif.emailConfigured,
        telegramConfigured: notif.telegramConfigured,
        ownerPatConfigured: Boolean(process.env.DERIV_OWNER_PAT?.trim()),
        walletTransfersEnabled: isWalletTransfersEnabled(),
        configuredMarkupPct: getConfiguredMarkupPct(),
      },
      feed: derivGateway.getStatus(),
      schemaMismatches: getSchemaMismatchDiagnostics(),
    });
  });

  app.get('/api/admin/diagnostics', adminGuard, async (_req, res) => {
    const users = store.listUsers();
    const bots = store.listBots();
    const attributions = store.listAllAttributions();
    const attempts = await store.listOAuthAttemptsAsync(50);
    const totalAiUsedToday = users.reduce((sum, u) => sum + store.getAiUsage(u.id), 0);

    res.json({
      oauthAttempts: attempts,
      schemaMismatches: getSchemaMismatchDiagnostics(),
      attributionsSummary: {
        totalAttributedUsers: attributions.length,
        partnerSignupsInitiated: attributions.filter((a) => a.derivPartnerReferral?.status === 'INITIATED').length,
        partnerSignupsConnected: attributions.filter((a) => a.derivPartnerReferral?.status === 'CONNECTED').length,
      },
      botHealth: {
        total: bots.length,
        running: bots.filter((b) => b.state === 'RUNNING').length,
        riskLocked: bots.filter((b) => b.state === 'RISK_LOCKED').length,
        requiresReauth: bots.filter((b) => b.state === 'REQUIRES_REAUTHORIZATION').length,
        paperModeBots: bots.filter((b) => Boolean(b.config.paperMode)).length,
      },
      aiUsageToday: totalAiUsedToday,
    });
  });

  // API JSON 404
  app.use('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Express JSON error boundary (prevents unhandled middleware/route errors from dropping connections)
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const classified = classifyDatabaseError(err);
    const errMsg = err instanceof Error ? err.message : 'Unknown error';
    logger.error('Unhandled Express API error', {
      method: req.method,
      path: req.path,
      error: errMsg,
    });
    if (res.headersSent) return;
    res.status(500).json({
      error: 'Internal server error.',
      detail: errMsg,
      code: 'INTERNAL_SERVER_ERROR',
      hint: req.path.startsWith('/api/auth') || req.path.startsWith('/api/deriv')
        ? classified.hint
        : 'Inspect /api/health diagnostics or retry the request.',
    });
  });

  // Frontend Vite Dev Middleware OR Production Static Dist Serving
  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.join(process.cwd(), 'dist');

  if (!isProd && !process.env.VERCEL) {
    const vitePkg = 'vite';
    const { createServer: createViteServer } = await import(/* @vite-ignore */ vitePkg);
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (!process.env.VERCEL && fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return app;
}

let serverlessReadinessPromise: Promise<void> | null = null;

export async function syncServerlessReadinessOnce(): Promise<void> {
  if (serverlessReadinessPromise) return serverlessReadinessPromise;
  serverlessReadinessPromise = (async () => {
    runtimeReadiness.hydrationAttempted = true;
    try {
      const db = await checkDatabaseReadiness();
      runtimeReadiness.dbConnected = db.connected;
      if (!db.connected) {
        runtimeReadiness.hydrationComplete = false;
        runtimeReadiness.lastError = db.detail || 'PostgreSQL unavailable.';
        return;
      }
      const mig = await verifyMigrationsAppliedInPrisma();
      runtimeReadiness.migrationsVerified = mig.applied;
      if (!mig.applied) {
        runtimeReadiness.hydrationComplete = false;
        runtimeReadiness.lastError = mig.reason || 'Prisma migrations not applied.';
        return;
      }
      await store.hydrateSignalsFromPrisma().catch(() => {});
      runtimeReadiness.hydrationComplete = true;
      runtimeReadiness.lastError = null;
    } catch (err: unknown) {
      runtimeReadiness.hydrationComplete = false;
      runtimeReadiness.lastError = err instanceof Error ? err.message : 'Readiness probe failed.';
    } finally {
      if (!runtimeReadiness.hydrationComplete) {
        serverlessReadinessPromise = null;
      }
    }
  })();
  return serverlessReadinessPromise;
}

async function hydratePersistentRuntimeState() {
  const isStrictProd = process.env.NODE_ENV === 'production';
  runtimeReadiness.hydrationAttempted = true;

  const db = await checkDatabaseReadiness();
  runtimeReadiness.dbConnected = db.connected;
  if (!db.connected) {
    runtimeReadiness.hydrationComplete = false;
    runtimeReadiness.lastError = db.detail || 'PostgreSQL unavailable.';
    if (isStrictProd) {
      logger.error('Startup hydration aborted: PostgreSQL unavailable', { detail: db.detail });
      throw new Error(`Startup hydration failed: ${db.detail || 'PostgreSQL unavailable.'}`);
    }
    logger.info('PostgreSQL unavailable in non-production mode; continuing with local transactional persistence', {
      detail: db.detail,
    });
    return;
  }

  const mig = await verifyMigrationsAppliedInPrisma();
  runtimeReadiness.migrationsVerified = mig.applied;
  if (!mig.applied) {
    runtimeReadiness.hydrationComplete = false;
    runtimeReadiness.lastError = mig.reason || 'Prisma migrations not applied.';
    if (isStrictProd) {
      logger.error('Startup migration check failed', { reason: mig.reason });
      throw new Error(`Startup migration check failed: ${mig.reason}`);
    }
    logger.info('Startup migration check skipped in non-production mode', { reason: mig.reason });
  }

  const hydrated = await fetchActiveWorkspacesFromPrisma();
  store.hydrateActiveWorkspacesFromPersistence(hydrated.workspaces, hydrated.derivConnections);
  await store.hydrateSignalsFromPrisma();

  runtimeReadiness.hydrationComplete = true;
  runtimeReadiness.hydratedUsers = hydrated.counts.hydratedUsers;
  runtimeReadiness.openTrades = hydrated.counts.openTrades;
  runtimeReadiness.runningBots = hydrated.counts.runningBots;
  runtimeReadiness.lastError = null;

  logger.info('Hydrated active worker workspaces from PostgreSQL', hydrated.counts);
}

async function startServer() {
  assertProductionEnvValidOrExit();

  const port = Number(process.env.PORT || 3000);
  await hydratePersistentRuntimeState();

  const app = await createApp();
  const server = http.createServer(app);

  let signalEvalRunning = false;
  let alertEvalRunning = false;
  let cleanupRunning = false;
  let markupReconcileRunning = false;
  let signalTimer: ReturnType<typeof setInterval> | null = null;
  let alertTimer: ReturnType<typeof setInterval> | null = null;
  let cleanupTimer: ReturnType<typeof setInterval> | null = null;
  let markupReconcileTimer: ReturnType<typeof setInterval> | null = null;
  let loopsActive = false;

  const startLeaderLoops = () => {
    if (loopsActive) return;
    loopsActive = true;
    logger.info('Starting active QUANTIS worker loops and Deriv gateway');

    derivGateway.connect().catch(() => {});
    botEngine.startLoop(8000);
    tradeSettler.startLoop(2500);

    signalTimer = setInterval(async () => {
      if (signalEvalRunning) return;
      signalEvalRunning = true;
      try {
        await evaluateSignalsLifecycle(60);
      } catch {
        // non-blocking worker tick
      } finally {
        signalEvalRunning = false;
      }
    }, 60_000);

    alertTimer = setInterval(async () => {
      if (alertEvalRunning) return;
      alertEvalRunning = true;
      try {
        const userIds = Array.from(new Set(store.listMarketAlerts().filter((a) => a.active).map((a) => a.userId)));
        for (const uid of userIds) {
          await evaluateMarketAlertsForUser(uid);
        }
      } catch {
        // non-blocking worker tick
      } finally {
        alertEvalRunning = false;
      }
    }, 30_000);

    cleanupTimer = setInterval(async () => {
      if (cleanupRunning) return;
      cleanupRunning = true;
      try {
        await cleanupExpiredPersistenceRowsInPrisma();
      } catch {
        // non-blocking cleanup tick
      } finally {
        cleanupRunning = false;
      }
    }, 10 * 60_000);
    cleanupTimer.unref?.();

    if (process.env.DERIV_OWNER_PAT?.trim()) {
      markupReconcileTimer = setInterval(async () => {
        if (markupReconcileRunning) return;
        markupReconcileRunning = true;
        try {
          await reconcileMarkupStatistics();
        } catch {
          // non-blocking markup reconciliation tick
        } finally {
          markupReconcileRunning = false;
        }
      }, 60 * 60_000);
      markupReconcileTimer.unref?.();
    }
  };

  const stopLeaderLoops = () => {
    if (!loopsActive) return;
    loopsActive = false;
    if (signalTimer) {
      clearInterval(signalTimer);
      signalTimer = null;
    }
    if (alertTimer) {
      clearInterval(alertTimer);
      alertTimer = null;
    }
    if (cleanupTimer) {
      clearInterval(cleanupTimer);
      cleanupTimer = null;
    }
    if (markupReconcileTimer) {
      clearInterval(markupReconcileTimer);
      markupReconcileTimer = null;
    }
    botEngine.stopLoop();
    tradeSettler.stopLoop();
    derivGateway.disconnect();
  };

  server.listen(port, '0.0.0.0', () => {
    console.log(`[QUANTIS] Server listening on http://0.0.0.0:${port}`);
    const useLeaderLock =
      leaderLock.hasConnectionUrl() && (process.env.NODE_ENV === 'production' || runtimeReadiness.dbConnected);
    if (useLeaderLock) {
      void leaderLock.start({
        onAcquire: () => startLeaderLoops(),
        onLose: () => stopLeaderLoops(),
      });
    } else {
      startLeaderLoops();
    }
  });

  const shutdown = () => {
    stopLeaderLoops();
    void leaderLock
      .stop()
      .catch(() => {})
      .finally(() => {
        server.close(() => process.exit(0));
      });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

const isDirectRun =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  (process.argv[1]?.endsWith('server.ts') || process.argv[1]?.endsWith('server.cjs'));

export { derivGateway, hydratePersistentRuntimeState, runtimeReadiness, validateProductionEnv };

if (isDirectRun && !process.env.VERCEL) {
  startServer().catch((err) => {
    console.error('[QUANTIS] Failed to start server:', err);
    process.exit(1);
  });
}
