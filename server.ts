import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { z } from 'zod';
import crypto from 'crypto';
import type { BotLifecycleState, PlanId, UserRole, UserStatus } from './src/shared/types.ts';
import {
  decryptSensitive,
  encryptSensitive,
  generateId,
  generateTotpSecret,
  hashPassword,
  signGenericToken,
  signSessionToken,
  verifyGenericToken,
  verifyPassword,
  verifySessionToken,
  verifyTotpCode,
  type SessionClaims,
} from './src/server/services/crypto.ts';
import { getPlanEntitlements, PLAN_ENTITLEMENTS } from './src/server/services/entitlements.ts';
import { checkDatabaseReadiness, store, type StoredAuthUser } from './src/server/store/persistence.ts';
import { getPrismaClient } from './src/lib/db/client.ts';
import {
  checkDistributedRateLimitInPrisma,
  cleanupExpiredPersistenceRowsInPrisma,
  computeTradeExpiresAt,
  fetchActiveWorkspacesFromPrisma,
  settleTradeInPrisma,
  verifyMigrationsAppliedInPrisma,
} from './src/lib/db/prismaRepo.ts';
import { leaderLock } from './src/server/services/leaderLock.ts';
import { assertProductionEnvValidOrExit, validateProductionEnv } from './src/server/services/prodConfig.ts';
import {
  deleteDerivFromPrisma,
  disconnectDerivConnection,
  exchangeDerivAuthorizationCode,
  getDerivOAuthConfig,
  getSafeDerivConnection,
  hydrateUserFromPrisma,
  initiateDerivOAuth,
  initiateDerivOAuthAsync,
  isDerivOAuthConfigured,
  renderOAuthPopupHtml,
  switchDerivActiveAccount,
  syncDerivConnectionAccounts,
  syncDerivToPrisma,
} from './src/server/deriv/oauth.ts';
import {
  getCachedDerivBalance,
  invalidateDerivBalanceCache,
  setCachedDerivBalance,
} from './src/server/deriv/balanceCache.ts';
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
  validateBotRiskBounds,
  validateNoMartingaleConfig,
} from './src/server/services/riskEngine.ts';
import { runCausalBacktest, STRATEGY_TEMPLATES } from './src/server/services/backtestEngine.ts';
import { botEngine } from './src/server/workers/botEngine.ts';
import {
  createFinancialRequest,
  exportTransactionsCsv,
  getEligibleFundingMethods,
  getWalletSummaryForUser,
  resolveCashierHandoffUrl,
  transitionFinancialTxStatus,
} from './src/server/services/financialLedger.ts';
import { isAiConfigured, runJournalCoach, runQuantisAiQuery } from './src/server/services/aiAssistant.ts';
import { getNotificationDeliveryStatus } from './src/server/services/notifications.ts';
import {
  evaluateMarketAlertsForUser,
  evaluateSignalsLifecycle,
  generateDailyBriefing,
  runSmartScan,
} from './src/server/services/marketIntelligence.ts';

interface AuthedRequest extends Request {
  auth?: SessionClaims;
}

const SESSION_COOKIE = 'quantis_session';
const OAUTH_TX_COOKIE = 'quantis_oauth_tx';
const RATE_BUCKETS = new Map<string, { count: number; resetAt: number }>();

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

function getRateLimitKey(req: AuthedRequest): string {
  const claims = req.auth || extractSession(req);
  if (claims?.userId) {
    return `user:${claims.userId}:${req.path}`;
  }
  return `ip:${req.ip || 'unknown'}:${req.path}`;
}

async function isWithinRateLimit(key: string, maxHits: number, windowMs: number): Promise<boolean> {
  const distResult = await checkDistributedRateLimitInPrisma(key, maxHits, windowMs).catch(() => null);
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
    if ((process.env.VITEST || process.env.NODE_ENV === 'test') && process.env.ENABLE_RATE_LIMIT_TEST !== 'true') {
      return next();
    }
    const key = getRateLimitKey(req);
    const allowed = await isWithinRateLimit(key, maxHits, windowMs);
    if (!allowed) {
      res.status(429).json({ error: 'Too many requests. Please wait a moment and retry.', code: 'RATE_LIMITED' });
      return;
    }
    next();
  };
}

function getAllowedAppOrigins(): string[] {
  const candidates = [
    process.env.APP_URL,
    process.env.NEXT_PUBLIC_SITE_URL,
    process.env.FRONTEND_ORIGIN,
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

function buildCookieAttrs(req: Request, name: string, value: string, maxAgeSeconds: number): string {
  const isHttps =
    req.secure ||
    (typeof req.headers['x-forwarded-proto'] === 'string' && req.headers['x-forwarded-proto'].includes('https'));
  const allowIframeCookies = process.env.ENABLE_IFRAME_COOKIES === 'true' && isHttps;
  return [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSeconds}`,
    allowIframeCookies ? 'SameSite=None' : 'SameSite=Lax',
    ...(isHttps ? ['Secure'] : []),
    ...(allowIframeCookies ? ['Partitioned'] : []),
  ].join('; ');
}

function setSessionCookie(res: Response, req: Request, token: string): void {
  res.append('Set-Cookie', buildCookieAttrs(req, SESSION_COOKIE, token, 60 * 60 * 24 * 7));
}

function clearSessionCookie(res: Response, req: Request): void {
  res.append('Set-Cookie', buildCookieAttrs(req, SESSION_COOKIE, '', 0));
}

function setOAuthTxCookie(res: Response, req: Request, token: string): void {
  res.append('Set-Cookie', buildCookieAttrs(req, OAUTH_TX_COOKIE, token, 60 * 10));
}

function clearOAuthTxCookie(res: Response, req: Request): void {
  res.append('Set-Cookie', buildCookieAttrs(req, OAUTH_TX_COOKIE, '', 0));
}

function extractSession(req: AuthedRequest): SessionClaims | null {
  const authHeader = req.headers.authorization;
  let token = '';
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  } else {
    const cookies = parseCookies(req);
    token = cookies[SESSION_COOKIE] || '';
  }
  if (!token) return null;
  const claims = verifySessionToken(token);
  if (!claims) return null;
  if (store.isSessionRevoked(claims.sid)) return null;
  const user = store.findUserById(claims.userId);
  if (!user || user.status === 'SUSPENDED' || user.status === 'DELETED') return null;
  return claims;
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const claims = extractSession(req);
  if (!claims) {
    res.status(401).json({ error: 'Authentication required.', code: 'UNAUTHORIZED' });
    return;
  }
  req.auth = claims;
  next();
}

function requireRoles(roles: UserRole[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    const claims = extractSession(req);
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
  };
}

function sanitizeUser(u: StoredAuthUser) {
  return {
    id: u.id,
    email: u.email,
    fullName: u.fullName,
    role: u.role,
    status: u.status,
    emailVerified: u.emailVerified,
    mfaEnabled: u.mfaEnabled,
    country: u.country,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
    lastLoginAt: u.lastLoginAt,
  };
}

function buildUserSessionBundle(user: StoredAuthUser) {
  const sid = generateId('sid');
  const csrfToken = generateId('csrf');
  const claims: SessionClaims = {
    sid,
    userId: user.id,
    email: user.email,
    role: user.role,
    mfaVerified: true,
    csrfToken,
    iat: Date.now(),
    exp: Date.now() + 1000 * 60 * 60 * 24 * 7,
  };
  const accessToken = signSessionToken(claims);
  return { accessToken, claims };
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
      !firstProxyDebugLogged &&
      !process.env.VITEST &&
      process.env.NODE_ENV !== 'test'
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

  // Cold-start serverless session, revocation, and Deriv workspace hydration from PostgreSQL (Prisma)
  app.use(async (req, _res, next) => {
    try {
      const authHeader = req.headers.authorization;
      const token = authHeader?.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : parseCookies(req)[SESSION_COOKIE] || '';
      if (token) {
        const claims = verifySessionToken(token);
        if (claims) {
          if (await store.isSessionRevokedAsync(claims.sid)) {
            store.revokeSession(claims.sid);
          } else if (!store.findUserById(claims.userId)) {
            await hydrateUserFromPrisma(claims.userId);
          }
        }
      }
    } catch {
      // Non-blocking fallback
    }
    next();
  });

  // CSRF validation on cookie-authenticated state-changing API routes
  const CSRF_EXEMPT_PATHS = new Set([
    '/api/auth/login',
    '/api/auth/register',
    '/api/auth/verify-email',
    '/api/auth/forgot-password',
    '/api/auth/reset-password',
    '/api/deriv/oauth/start',
    '/api/auth/deriv/login',
    '/api/auth/url',
    '/api/intelligence/smart-scan',
  ]);

  app.use('/api', (req: AuthedRequest, res, next) => {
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

    const claims = extractSession(req);
    if (!claims) {
      return next();
    }

    const requestOrigin = getRequestOrigin(req);
    const allowedOrigins = new Set<string>([requestOrigin, ...getAllowedAppOrigins()]);
    const originHeader = req.headers.origin;
    const refererHeader = req.headers.referer;

    if (originHeader && !allowedOrigins.has(originHeader)) {
      res.status(403).json({ error: 'Cross-site request blocked.', code: 'CSRF_ORIGIN_MISMATCH' });
      return;
    }
    if (!originHeader && refererHeader) {
      try {
        const refOrigin = new URL(refererHeader).origin;
        if (!allowedOrigins.has(refOrigin)) {
          res.status(403).json({ error: 'Cross-site referer blocked.', code: 'CSRF_REFERER_MISMATCH' });
          return;
        }
      } catch {
        res.status(403).json({ error: 'Invalid referer header.', code: 'CSRF_REFERER_INVALID' });
        return;
      }
    }

    const csrfHeader = String(req.headers['x-csrf-token'] || '');
    const a = Buffer.from(csrfHeader);
    const b = Buffer.from(claims.csrfToken || '');
    if (!csrfHeader || !claims.csrfToken || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      res.status(403).json({ error: 'Invalid or missing CSRF token.', code: 'CSRF_INVALID' });
      return;
    }

    next();
  });

  // --- Health & Readiness ---
  app.get('/api/health', async (_req, res) => {
    const db = await checkDatabaseReadiness();
    const feedStatus = derivGateway.getStatus();
    const notifStatus = getNotificationDeliveryStatus();
    const openTrades = store.listTrades().filter((t) => t.status === 'OPEN' || t.status === 'UNCERTAIN').length;
    const runningBots = store.listBots().filter((b) => b.state === 'RUNNING').length;
    res.json({
      status: 'ok',
      platform: 'QUANTIS',
      timestamp: new Date().toISOString(),
      database: db,
      leader: leaderLock.hasConnectionUrl() ? leaderLock.isLeader() : true,
      hydrated: runtimeReadiness.hydrationComplete,
      hydratedUsers: runtimeReadiness.hydratedUsers,
      openTrades,
      runningBots,
      migrationsVerified: runtimeReadiness.migrationsVerified,
      integrations: {
        derivOAuthConfigured: isDerivOAuthConfigured(),
        derivMarketFeed: feedStatus,
        aiAssistantConfigured: isAiConfigured(),
        stripeBillingConfigured: Boolean(process.env.STRIPE_SECRET_KEY),
        emailDeliveryConfigured: notifStatus.emailConfigured,
        telegramConfigured: notifStatus.telegramConfigured,
      },
    });
  });

  app.get('/api/ready', async (_req, res) => {
    const db = await checkDatabaseReadiness();
    const leader = leaderLock.hasConnectionUrl() ? leaderLock.isLeader() : true;
    const ready = Boolean(db.connected && runtimeReadiness.hydrationComplete && leader);
    res.status(ready ? 200 : 503).json({
      ready,
      status: ready ? 'ready' : 'not_ready',
      databaseConnected: db.connected,
      hydrated: runtimeReadiness.hydrationComplete,
      migrationsVerified: runtimeReadiness.migrationsVerified,
      leader,
      hydratedUsers: runtimeReadiness.hydratedUsers,
      detail: db.detail,
    });
  });

  // --- Auth & Account Security ---
  const attributionSchema = z
    .object({
      affiliate_token: z.string().max(120).optional(),
      t: z.string().max(120).optional(),
      sidi: z.string().max(120).optional(),
      ca: z.string().max(120).optional(),
      utm_source: z.string().max(120).optional(),
      utm_medium: z.string().max(120).optional(),
      utm_campaign: z.string().max(120).optional(),
      landingPath: z.string().max(300).optional(),
      capturedAt: z.string().max(64).optional(),
    })
    .optional();

  const registerSchema = z.object({
    email: z.string().email().max(180),
    password: z
      .string()
      .min(8, 'Password must be at least 8 characters.')
      .max(128)
      .regex(/[A-Za-z]/, 'Password must contain at least one letter.')
      .regex(/[0-9]/, 'Password must contain at least one number.'),
    fullName: z.string().trim().min(2).max(120),
    country: z.string().trim().min(2).max(6).optional(),
    attribution: attributionSchema,
  });

  app.post('/api/auth/register', rateLimit(15, 60_000), async (req, res) => {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration payload.' });
      return;
    }

    const email = parsed.data.email.trim().toLowerCase();
    if (await store.findUserByEmailAsync(email)) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    const adminAllowList = (process.env.ADMIN_EMAILS || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const role: UserRole = adminAllowList.includes(email) ? 'SUPER_ADMIN' : 'USER';
    const now = new Date().toISOString();
    const userId = generateId('usr');
    const verificationToken = signGenericToken({ purpose: 'verify_email', userId }, 24 * 60 * 60 * 1000);

    const newUser: StoredAuthUser = {
      id: userId,
      email,
      fullName: parsed.data.fullName,
      role,
      status: 'ACTIVE',
      emailVerified: false,
      mfaEnabled: false,
      country: (parsed.data.country || 'KE').toUpperCase(),
      passwordHash: hashPassword(parsed.data.password),
      emailVerificationTokenHash: generateId('ev'),
      createdAt: now,
      updatedAt: now,
      lastLoginAt: now,
    };

    await store.upsertUserAsync(newUser);
    store.ensureUserAttribution(userId, parsed.data.attribution);
    store.addAuditLog({
      userId,
      actorId: userId,
      action: 'USER_REGISTERED',
      resourceType: 'user',
      resourceId: userId,
      ipAddress: req.ip,
    });

    const { accessToken, claims } = buildUserSessionBundle(newUser);
    setSessionCookie(res, req, accessToken);

    res.status(201).json({
      user: sanitizeUser(newUser),
      accessToken,
      csrfToken: claims.csrfToken,
      verificationRequired: true,
      verificationHint: process.env.RESEND_API_KEY
        ? 'Verification instructions sent to your email.'
        : 'Email verification is pending.',
      verificationToken: process.env.NODE_ENV !== 'production' ? verificationToken : undefined,
    });
  });

  const loginSchema = z.object({
    email: z.string().email(),
    password: z.string().min(1),
    mfaCode: z.string().optional(),
  });

  app.post('/api/auth/login', rateLimit(20, 60_000), async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid email and password are required.' });
      return;
    }

    const rateLimitEnabled =
      (!process.env.VITEST && process.env.NODE_ENV !== 'test') || process.env.ENABLE_RATE_LIMIT_TEST === 'true';
    if (rateLimitEnabled) {
      const normalizedEmail = parsed.data.email.trim().toLowerCase();
      const emailAllowed = await isWithinRateLimit(`login_email:${normalizedEmail}`, 25, 5 * 60_000);
      if (!emailAllowed) {
        res.status(429).json({ error: 'Too many login attempts for this account. Please wait and retry.', code: 'RATE_LIMITED' });
        return;
      }
    }

    const user = await store.findUserByEmailAsync(parsed.data.email);
    if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }
    if (user.status === 'SUSPENDED') {
      res.status(403).json({ error: 'This account is suspended. Contact QUANTIS support.' });
      return;
    }

    if (user.mfaEnabled && user.mfaSecretEncrypted) {
      if (!parsed.data.mfaCode) {
        const challengeToken = signGenericToken({ purpose: 'mfa_login', userId: user.id }, 5 * 60 * 1000);
        res.status(200).json({ requiresMfa: true, mfaChallengeToken: challengeToken });
        return;
      }
      let decryptedSecret = '';
      try {
        decryptedSecret = user.mfaSecretEncrypted.startsWith('q2:')
          ? decryptSensitive(user.mfaSecretEncrypted)
          : user.mfaSecretEncrypted;
      } catch {
        decryptedSecret = '';
      }
      if (!decryptedSecret || !verifyTotpCode(decryptedSecret, parsed.data.mfaCode)) {
        res.status(401).json({ error: 'Invalid two-factor authentication code.' });
        return;
      }
    }

    const updated: StoredAuthUser = { ...user, lastLoginAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    await store.upsertUserAsync(updated);

    const { accessToken, claims } = buildUserSessionBundle(updated);
    setSessionCookie(res, req, accessToken);

    store.addAuditLog({
      userId: updated.id,
      actorId: updated.id,
      action: 'USER_LOGIN',
      resourceType: 'session',
      ipAddress: req.ip,
    });

    res.json({
      user: sanitizeUser(updated),
      accessToken,
      csrfToken: claims.csrfToken,
    });
  });

  app.post('/api/auth/logout', (req: AuthedRequest, res) => {
    const claims = extractSession(req);
    if (claims) {
      store.revokeSession(claims.sid);
      store.addAuditLog({
        userId: claims.userId,
        actorId: claims.userId,
        action: 'USER_LOGOUT',
        resourceType: 'session',
      });
    }
    clearSessionCookie(res, req);
    res.json({ ok: true });
  });

  app.get('/api/auth/session', (req: AuthedRequest, res) => {
    const claims = extractSession(req);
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
    });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    const user = store.findUserById(req.auth!.userId);
    if (!user) {
      res.status(404).json({ error: 'Account not found.' });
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
    });
  });

  app.post('/api/auth/verify-email', (req, res) => {
    const token = String(req.body?.token || '');
    const verified = verifyGenericToken<{ purpose?: string; userId?: string }>(token);
    if (!verified || verified.purpose !== 'verify_email' || !verified.userId) {
      res.status(400).json({ error: 'Verification token is invalid or expired.' });
      return;
    }
    const user = store.findUserById(verified.userId);
    if (!user) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    const next = { ...user, emailVerified: true, updatedAt: new Date().toISOString() };
    store.upsertUser(next);
    res.json({ ok: true, user: sanitizeUser(next) });
  });

  app.post('/api/auth/forgot-password', rateLimit(10, 60_000), async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const user = await store.findUserByEmailAsync(email);
    let devResetToken: string | undefined;
    if (user) {
      devResetToken = signGenericToken({ purpose: 'reset_password', userId: user.id }, 30 * 60 * 1000);
      store.addAuditLog({
        userId: user.id,
        actorId: user.id,
        action: 'PASSWORD_RESET_REQUESTED',
        resourceType: 'user',
        resourceId: user.id,
      });
    }
    res.json({
      ok: true,
      message: 'If an account matches that email, password reset instructions have been issued.',
      resetToken: process.env.NODE_ENV !== 'production' ? devResetToken : undefined,
    });
  });

  app.post('/api/auth/reset-password', (req, res) => {
    const token = String(req.body?.token || '');
    const newPassword = String(req.body?.newPassword || '');
    if (newPassword.length < 8 || !/[A-Za-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
      res.status(400).json({ error: 'New password must be at least 8 characters and include letters and numbers.' });
      return;
    }
    const verified = verifyGenericToken<{ purpose?: string; userId?: string }>(token);
    if (!verified || verified.purpose !== 'reset_password' || !verified.userId) {
      res.status(400).json({ error: 'Reset token is invalid or expired.' });
      return;
    }
    const user = store.findUserById(verified.userId);
    if (!user) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    store.upsertUser({
      ...user,
      passwordHash: hashPassword(newPassword),
      updatedAt: new Date().toISOString(),
    });
    res.json({ ok: true, message: 'Password updated successfully.' });
  });

  app.post('/api/auth/mfa/setup', requireAuth, async (req: AuthedRequest, res) => {
    const user = store.findUserById(req.auth!.userId);
    if (!user) return res.status(404).json({ error: 'Account not found.' });
    if (user.mfaEnabled) {
      const password = String(req.body?.password || '');
      if (!verifyPassword(password, user.passwordHash)) {
        res.status(401).json({ error: 'Current password confirmation is required to rotate active MFA.' });
        return;
      }
    }
    const secret = generateTotpSecret();
    const issuer = 'QUANTIS';
    const accountLabel = user.email || user.id;
    const otpauthUrl = `otpauth://totp/${issuer}:${encodeURIComponent(accountLabel)}?secret=${secret}&issuer=${issuer}`;
    await store.upsertUserAsync({
      ...user,
      mfaSecretEncrypted: encryptSensitive(secret),
      updatedAt: new Date().toISOString(),
    });
    res.json({ secret, otpauthUrl });
  });

  app.post('/api/auth/mfa/enable', requireAuth, async (req: AuthedRequest, res) => {
    const user = store.findUserById(req.auth!.userId);
    const code = String(req.body?.code || '');
    if (!user || !user.mfaSecretEncrypted) {
      res.status(400).json({ error: 'Initialize MFA setup first.' });
      return;
    }
    let plainSecret = '';
    try {
      plainSecret = user.mfaSecretEncrypted.startsWith('q2:')
        ? decryptSensitive(user.mfaSecretEncrypted)
        : user.mfaSecretEncrypted;
    } catch {
      res.status(400).json({ error: 'MFA setup state could not be decrypted. Please restart MFA setup.' });
      return;
    }
    if (!verifyTotpCode(plainSecret, code)) {
      res.status(400).json({ error: 'Invalid authenticator code.' });
      return;
    }
    const next = { ...user, mfaEnabled: true, updatedAt: new Date().toISOString() };
    await store.upsertUserAsync(next);
    store.addNotification(user.id, 'SECURITY_ALERT', 'Two-Factor Authentication Enabled', 'TOTP MFA is now active on your account.');
    res.json({ ok: true, user: sanitizeUser(next) });
  });

  app.post('/api/auth/mfa/disable', requireAuth, async (req: AuthedRequest, res) => {
    const user = store.findUserById(req.auth!.userId);
    const password = String(req.body?.password || '');
    if (!user || !verifyPassword(password, user.passwordHash)) {
      res.status(401).json({ error: 'Current password confirmation required.' });
      return;
    }
    const next = { ...user, mfaEnabled: false, mfaSecretEncrypted: undefined, updatedAt: new Date().toISOString() };
    await store.upsertUserAsync(next);
    res.json({ ok: true, user: sanitizeUser(next) });
  });

  app.patch('/api/auth/profile', requireAuth, (req: AuthedRequest, res) => {
    const user = store.findUserById(req.auth!.userId);
    if (!user) return res.status(404).json({ error: 'Account not found.' });
    const fullName = typeof req.body?.fullName === 'string' && req.body.fullName.trim().length >= 2 ? req.body.fullName.trim() : user.fullName;
    const country = typeof req.body?.country === 'string' && req.body.country.trim().length >= 2 ? req.body.country.trim().toUpperCase().slice(0, 4) : user.country;
    const next = { ...user, fullName, country, updatedAt: new Date().toISOString() };
    store.upsertUser(next);
    res.json({ user: sanitizeUser(next) });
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
    const user = store.findUserById(req.auth!.userId);
    const password = String(req.body?.password || '');
    if (!user || !verifyPassword(password, user.passwordHash)) {
      res.status(401).json({ error: 'Valid password confirmation is required to delete your account.' });
      return;
    }
    store.revokeSession(req.auth!.sid);
    await store.deleteUserDataAsync(user.id);
    clearSessionCookie(res, req);
    res.json({ ok: true });
  });

  // --- Deriv OAuth 2.0 + Account Management + Partner Attribution ---
  const handleOAuthStart = async (req: AuthedRequest, res: Response) => {
    const claims = extractSession(req);
    const origin = getRequestOrigin(req);
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const destination =
      typeof req.query.destination === 'string'
        ? req.query.destination
        : typeof body.destination === 'string'
          ? body.destination
          : '/app/connections';
    const rawAction = req.query.action || body.action;
    const action: 'connect' | 'signup' = rawAction === 'signup' ? 'signup' : 'connect';
    const callbackPath =
      typeof req.query.callbackPath === 'string'
        ? req.query.callbackPath
        : typeof body.callbackPath === 'string'
          ? body.callbackPath
          : undefined;

    const attribution = {
      affiliate_token:
        typeof req.query.affiliate_token === 'string'
          ? req.query.affiliate_token
          : typeof (body.attribution as any)?.affiliate_token === 'string'
            ? (body.attribution as any).affiliate_token
            : undefined,
      t:
        typeof req.query.t === 'string'
          ? req.query.t
          : typeof (body.attribution as any)?.t === 'string'
            ? (body.attribution as any).t
            : undefined,
      sidi:
        typeof req.query.sidi === 'string'
          ? req.query.sidi
          : typeof (body.attribution as any)?.sidi === 'string'
            ? (body.attribution as any).sidi
            : undefined,
      ca:
        typeof req.query.ca === 'string'
          ? req.query.ca
          : typeof (body.attribution as any)?.ca === 'string'
            ? (body.attribution as any).ca
            : undefined,
      utm_source:
        typeof req.query.utm_source === 'string'
          ? req.query.utm_source
          : typeof (body.attribution as any)?.utm_source === 'string'
            ? (body.attribution as any).utm_source
            : undefined,
      utm_medium:
        typeof req.query.utm_medium === 'string'
          ? req.query.utm_medium
          : typeof (body.attribution as any)?.utm_medium === 'string'
            ? (body.attribution as any).utm_medium
            : undefined,
      utm_campaign:
        typeof req.query.utm_campaign === 'string'
          ? req.query.utm_campaign
          : typeof (body.attribution as any)?.utm_campaign === 'string'
            ? (body.attribution as any).utm_campaign
            : undefined,
    };

    const init = await initiateDerivOAuthAsync({
      origin,
      userId: claims?.userId,
      action,
      destination,
      callbackPath,
      attribution,
    });

    if (!init.configured || !init.authorizationUrl) {
      res.status(init.configured ? 400 : 503).json({
        configured: init.configured,
        error: init.error || 'Deriv OAuth client ID is not configured.',
        redirectUri: init.redirectUri,
        correlationId: init.correlationId,
      });
      return;
    }

    if (init.txCookieToken) {
      setOAuthTxCookie(res, req, init.txCookieToken);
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
  };

  app.get('/api/deriv/oauth/start', rateLimit(30, 60_000), handleOAuthStart);
  app.post('/api/deriv/oauth/start', rateLimit(30, 60_000), handleOAuthStart);
  app.get('/api/auth/deriv/login', rateLimit(30, 60_000), handleOAuthStart);
  app.post('/api/auth/deriv/login', rateLimit(30, 60_000), handleOAuthStart);
  app.get('/api/auth/url', rateLimit(30, 60_000), handleOAuthStart);
  app.get('/auth/deriv/start', rateLimit(30, 60_000), handleOAuthStart);

  const handleOAuthCallback = async (req: AuthedRequest, res: Response) => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const oauthError = typeof req.query.error === 'string' ? req.query.error : '';
    const oauthErrorDesc = typeof req.query.error_description === 'string' ? req.query.error_description : '';
    const origin = getRequestOrigin(req);
    const cookies = parseCookies(req);
    const cookieTxToken = cookies[OAUTH_TX_COOKIE];

    clearOAuthTxCookie(res, req);

    if (oauthError) {
      res
        .status(200)
        .type('html')
        .send(
          renderOAuthPopupHtml({
            success: false,
            message: oauthErrorDesc || `Deriv authorization cancelled (${oauthError}).`,
            destination: '/app/connections',
            targetOrigin: origin,
          })
        );
      return;
    }

    if (!code || !state) {
      res
        .status(200)
        .type('html')
        .send(
          renderOAuthPopupHtml({
            success: false,
            message: 'Missing Deriv authorization code or state parameter. Please initiate connection again from QUANTIS.',
            destination: '/app/connections',
            targetOrigin: origin,
          })
        );
      return;
    }

    try {
      const claims = extractSession(req);
      const result = await exchangeDerivAuthorizationCode({
        code,
        state,
        origin,
        fallbackUserId: claims?.userId,
        cookieTxToken,
      });

      if (!claims || claims.userId !== result.userId) {
        const { accessToken } = buildUserSessionBundle(result.user);
        setSessionCookie(res, req, accessToken);
      }

      const finalDestination =
        result.destination || (result.isNewUser || result.action === 'signup' ? '/app' : '/app/connections');

      logger.info('Deriv OAuth connected successfully', {
        userId: result.userId,
        activeLoginId: result.connection.activeLoginId,
        accountType: result.connection.accountType,
        accountsCount: result.connection.accounts.length,
        correlationId: result.correlationId,
        action: result.action,
      });

      res
        .status(200)
        .type('html')
        .send(
          renderOAuthPopupHtml({
            success: true,
            message: `Connected ${result.connection.accounts.length} Deriv account(s). Active: ${result.connection.activeLoginId || 'Verified'}.`,
            destination: finalDestination,
            activeLoginId: result.connection.activeLoginId,
            correlationId: result.correlationId,
            targetOrigin: result.origin || origin,
          })
        );
    } catch (err: unknown) {
      logger.error('Deriv OAuth callback verification failed', {
        error: err instanceof Error ? err.message : 'Unknown OAuth error',
      });
      res
        .status(200)
        .type('html')
        .send(
          renderOAuthPopupHtml({
            success: false,
            message: err instanceof Error ? err.message : 'Deriv OAuth verification failed.',
            destination: '/app/connections',
            targetOrigin: origin,
          })
        );
    }
  };

  app.get('/api/auth/deriv/callback', handleOAuthCallback);
  app.get('/api/deriv/callback', handleOAuthCallback);
  app.get('/auth/deriv/callback', handleOAuthCallback);
  app.get('/callback', handleOAuthCallback);
  app.get('/auth/callback', (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (req.query.code || req.query.state || req.query.error) {
      return handleOAuthCallback(req, res);
    }
    if (process.env.VERCEL) {
      res.redirect('/app/connections');
      return;
    }
    return next();
  });

  app.get('/api/deriv/connection', requireAuth, (req: AuthedRequest, res) => {
    const origin = getRequestOrigin(req);
    const cfg = getDerivOAuthConfig(origin);
    res.json({
      oauthConfigured: isDerivOAuthConfigured(),
      connection: getSafeDerivConnection(req.auth!.userId, origin),
      oauthConfig: {
        activeRedirectUri: cfg.redirectUri,
        registeredCallbacks: cfg.registeredCallbacks,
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
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to sync Deriv accounts.' });
    }
  });

  app.get('/api/deriv/balance', requireAuth, rateLimit(60, 60_000), async (req: AuthedRequest, res) => {
    const userId = req.auth!.userId;
    const cached = getCachedDerivBalance(userId);
    if (cached) {
      res.json({
        balance: cached.balance,
        currency: cached.currency,
        activeLoginId: cached.activeLoginId,
        accountType: cached.accountType,
        accounts: cached.accounts,
        lastSyncedAt: cached.lastSyncedAt,
        cached: true,
      });
      return;
    }

    const currentConn = getSafeDerivConnection(userId, getRequestOrigin(req));
    if (!currentConn.connected) {
      res.status(400).json({ error: 'Deriv account is not connected.', code: 'DERIV_NOT_CONNECTED' });
      return;
    }

    try {
      const fresh = await syncDerivConnectionAccounts(userId);
      const payload = {
        balance: Number(fresh.balance ?? 0),
        currency: fresh.currency || 'USD',
        activeLoginId: fresh.activeLoginId || fresh.primaryLoginId || '',
        accountType: fresh.accountType || 'real',
        accounts: fresh.accounts,
        lastSyncedAt: fresh.lastSyncedAt || new Date().toISOString(),
      };
      setCachedDerivBalance(userId, payload);
      res.json({ ...payload, cached: false });
    } catch (err: unknown) {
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
  });

  app.get('/api/market/ticks', (req, res) => {
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol : undefined;
    if (symbol) {
      derivGateway.ensureSymbolSubscribed(symbol).catch(() => {});
      res.json({ tick: derivGateway.getTick(symbol) || null, gateway: derivGateway.getStatus() });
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
    const claims = extractSession(req);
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
    const claims = extractSession(req);
    const symbol = typeof req.body?.symbol === 'string' ? req.body.symbol.trim() : '';
    const symbols = Array.isArray(req.body?.symbols) ? req.body.symbols.map(String) : undefined;
    const granularity = Math.min(3600, Math.max(60, Number(req.body?.granularity || 60)));
    const defaultSymbols = claims ? store.getWatchlist(claims.userId) : undefined;
    const targetList = symbol ? [symbol] : symbols && symbols.length > 0 ? symbols : defaultSymbols;
    const data = await runSmartScan({ symbols: targetList, granularity });
    res.json(data);
  });

  app.get('/api/intelligence/briefing', async (req: AuthedRequest, res) => {
    const claims = extractSession(req);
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

  // --- Manual Execution & Trades ---
  app.post('/api/trade/proposal', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({
      symbol: z.string().min(1),
      contractType: z.enum(['CALL', 'PUT']),
      stake: z.number().positive(),
      duration: z.number().int().positive(),
      durationUnit: z.enum(['t', 's', 'm']),
      currency: z.string().min(2).max(6).default('USD'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid proposal parameters.' });
      return;
    }
    try {
      const proposal = await derivGateway.getPriceProposal(parsed.data);
      res.json({ proposal });
    } catch (err: unknown) {
      res.status(503).json({ error: err instanceof Error ? err.message : 'Unable to fetch proposal from Deriv.' });
    }
  });

  app.post('/api/trade/execute', requireAuth, rateLimit(30, 60_000), async (req: AuthedRequest, res) => {
    const schema = z.object({
      symbol: z.string().min(1),
      contractType: z.enum(['CALL', 'PUT']),
      stake: z.number().positive(),
      duration: z.number().int().positive(),
      durationUnit: z.enum(['t', 's', 'm']),
      accountLoginId: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid trade execution payload.' });
      return;
    }

    const userId = req.auth!.userId;
    const conn = getSafeDerivConnection(userId);
    if (!conn.connected) {
      res.status(400).json({ error: 'Connect your Deriv account before executing trades.', code: 'DERIV_NOT_CONNECTED' });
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
        symbol: parsed.data.symbol,
        contractType: parsed.data.contractType,
        stake: parsed.data.stake,
        duration: parsed.data.duration,
        durationUnit: parsed.data.durationUnit,
        currency: account.currency,
      });

      const openedAt = new Date().toISOString();
      const expiresAt = computeTradeExpiresAt(
        openedAt,
        parsed.data.duration,
        parsed.data.durationUnit,
        parsed.data.symbol
      );
      const trade = store.saveTrade({
        id: generateId('trd'),
        userId,
        accountLoginId: account.loginId,
        accountMode: account.accountType,
        symbol: parsed.data.symbol,
        contractType: parsed.data.contractType,
        contractId: exec.contractId,
        transactionRef: exec.transactionRef,
        stake: exec.buyPrice,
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
        metadata: { symbol: trade.symbol, stake: trade.stake, accountMode: trade.accountMode },
      });

      invalidateDerivBalanceCache(userId);
      syncDerivConnectionAccounts(userId).catch(() => {});
      res.status(201).json({ trade });
    } catch (err: unknown) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Deriv rejected trade execution.' });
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

  app.post('/api/bots', requireAuth, (req: AuthedRequest, res) => {
    const martingale = validateNoMartingaleConfig((req.body?.config || req.body || {}) as Record<string, unknown>);
    if (!martingale.valid) {
      res.status(400).json({ error: martingale.reason });
      return;
    }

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

    const cfgSchema = z.object({
      name: z.string().trim().min(2).max(80),
      description: z.string().max(300).default(''),
      symbol: z.string().min(1),
      accountLoginId: z.string().min(1),
      accountMode: z.enum(['demo', 'real']),
      contractType: z.enum(['CALL', 'PUT']),
      strategyId: z.string().optional(),
      templateKey: z.string().min(2),
      dsl: z.any(),
      stake: z.number().positive(),
      maxTradesPerSession: z.number().int().min(1).max(500).default(20),
      maxDailyLoss: z.number().positive().default(100),
      maxDrawdownPct: z.number().positive().max(100).default(10),
      maxConsecutiveLosses: z.number().int().min(1).max(20).default(4),
      cooldownSeconds: z.number().int().min(5).max(3600).default(60),
      scheduleStartUtc: z.number().int().min(0).max(23).default(0),
      scheduleEndUtc: z.number().int().min(0).max(23).default(23),
      notifyOnTrade: z.boolean().default(true),
      paperMode: z.boolean().default(false),
    });

    const parsed = cfgSchema.safeParse(req.body?.config || req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid bot configuration.' });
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
    try {
      const bot = botEngine.transitionBotState(req.auth!.userId, String(req.params.id), targetState, reason);
      res.json({ bot });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update bot state.' });
    }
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

  // --- Financial Wallet, Deposits, Withdrawals, Transfers, Statements ---
  app.get('/api/wallet/summary', requireAuth, (req: AuthedRequest, res) => {
    const user = store.findUserById(req.auth!.userId);
    const accounts = getWalletSummaryForUser(req.auth!.userId);
    const activeCurrency = accounts[0]?.currency || 'USD';
    const eligibleMethods = getEligibleFundingMethods(user?.country || 'KE', activeCurrency);
    const cashierUrls: Record<string, { deposit: string; withdrawal: string; transfer: string }> = {};
    for (const acc of accounts) {
      cashierUrls[acc.accountLoginId] = {
        deposit: resolveCashierHandoffUrl(acc.accountLoginId, 'deposit'),
        withdrawal: resolveCashierHandoffUrl(acc.accountLoginId, 'withdrawal'),
        transfer: resolveCashierHandoffUrl(acc.accountLoginId, 'transfer'),
      };
    }
    res.json({
      accounts,
      eligibleMethods,
      cashierUrls,
      country: user?.country || 'KE',
    });
  });

  const walletOpSchema = z.object({
    accountLoginId: z.string().min(1),
    method: z.string().min(2),
    currency: z.string().min(2).max(6).default('USD'),
    amount: z.number().positive(),
    idempotencyKey: z.string().min(6).max(120),
    note: z.string().max(240).optional(),
  });

  app.post('/api/wallet/deposit', requireAuth, (req: AuthedRequest, res) => {
    const parsed = walletOpSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid deposit request.' });
      return;
    }
    try {
      const result = createFinancialRequest({
        userId: req.auth!.userId,
        txType: 'DEPOSIT',
        ...parsed.data,
      });
      res.status(result.deduplicated ? 200 : 201).json(result);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to initiate deposit.' });
    }
  });

  app.post('/api/wallet/withdraw', requireAuth, (req: AuthedRequest, res) => {
    const parsed = walletOpSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid withdrawal request.' });
      return;
    }
    try {
      const result = createFinancialRequest({
        userId: req.auth!.userId,
        txType: 'WITHDRAWAL',
        ...parsed.data,
      });
      res.status(result.deduplicated ? 200 : 201).json(result);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to initiate withdrawal.' });
    }
  });

  app.post('/api/wallet/transfer', requireAuth, (req: AuthedRequest, res) => {
    const parsed = walletOpSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid transfer request.' });
      return;
    }
    try {
      const result = createFinancialRequest({
        userId: req.auth!.userId,
        txType: 'TRANSFER',
        ...parsed.data,
      });
      res.status(result.deduplicated ? 200 : 201).json(result);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to initiate transfer.' });
    }
  });

  app.get('/api/transactions', requireAuth, (req: AuthedRequest, res) => {
    let items = store.listFinancialTransactions(req.auth!.userId);
    if (typeof req.query.txType === 'string' && req.query.txType !== 'ALL') {
      items = items.filter((t) => t.txType === req.query.txType);
    }
    if (typeof req.query.status === 'string' && req.query.status !== 'ALL') {
      items = items.filter((t) => t.status === req.query.status);
    }
    res.json({ transactions: items });
  });

  app.get('/api/statements/export', requireAuth, (req: AuthedRequest, res) => {
    const csv = exportTransactionsCsv(req.auth!.userId);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="quantis-statement.csv"');
    res.send(csv);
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
          senderEmail: req.auth!.email || req.auth!.userId,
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
          senderEmail: req.auth!.email || req.auth!.userId,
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
    const txs = store.listFinancialTransactions();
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
        pendingFinancialTx: txs.filter((t) => t.status === 'PENDING' || t.status === 'PROCESSING').length,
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

  app.get('/api/admin/transactions', adminGuard, (_req, res) => {
    res.json({ transactions: store.listFinancialTransactions() });
  });

  app.post('/api/admin/transactions/:id/status', requireRoles(['ADMIN', 'SUPER_ADMIN']), (req: AuthedRequest, res) => {
    try {
      const tx = transitionFinancialTxStatus({
        txId: String(req.params.id),
        actorId: req.auth!.userId,
        newStatus: req.body?.status,
        providerReference: req.body?.providerReference,
      });
      res.json({ transaction: tx });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to transition transaction.' });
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
          senderEmail: req.auth!.email || req.auth!.userId,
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
      },
      feed: derivGateway.getStatus(),
    });
  });

  app.get('/api/admin/diagnostics', adminGuard, (_req, res) => {
    const users = store.listUsers();
    const bots = store.listBots();
    const attributions = store.listAllAttributions();
    const attempts = store.listOAuthAttempts().slice(0, 50);
    const totalAiUsedToday = users.reduce((sum, u) => sum + store.getAiUsage(u.id), 0);

    res.json({
      oauthAttempts: attempts,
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

  // Frontend Vite Dev Middleware OR Production Static Dist Serving
  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.join(process.cwd(), 'dist');

  if (!isProd && !process.env.VITEST) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return app;
}

async function hydratePersistentRuntimeState() {
  const isStrictProd = process.env.NODE_ENV === 'production' && !process.env.VITEST;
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
  let signalTimer: ReturnType<typeof setInterval> | null = null;
  let alertTimer: ReturnType<typeof setInterval> | null = null;
  let cleanupTimer: ReturnType<typeof setInterval> | null = null;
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

if (isDirectRun && !process.env.VERCEL && !process.env.VITEST) {
  startServer().catch((err) => {
    console.error('[QUANTIS] Failed to start server:', err);
    process.exit(1);
  });
}
