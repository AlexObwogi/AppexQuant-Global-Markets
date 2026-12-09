var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf, __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: !0 });
}, __copyProps = (to, from, except, desc) => {
  if (from && typeof from == "object" || typeof from == "function")
    for (let key of __getOwnPropNames(from))
      !__hasOwnProp.call(to, key) && key !== except && __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: !0 }) : target,
  mod
)), __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: !0 }), mod);

// api/_handler.ts
var handler_exports = {};
__export(handler_exports, {
  default: () => handler,
  normalizeVercelApiRequestUrl: () => normalizeVercelApiRequestUrl
});
module.exports = __toCommonJS(handler_exports);

// server.ts
var import_config = require("dotenv/config"), import_express = __toESM(require("express"), 1), import_http = __toESM(require("http"), 1), import_path2 = __toESM(require("path"), 1), import_fs2 = __toESM(require("fs"), 1), import_zod2 = require("zod");

// src/server/services/crypto.ts
var import_crypto = __toESM(require("crypto"), 1), ephemeralSigningSecret = null;
function getSecretKey(envVar) {
  let configured = process.env[envVar];
  if (configured && configured.trim().length >= 32)
    return configured.trim();
  if (!0)
    throw new Error(
      `[QUANTIS Crypto] Fatal configuration error: ${envVar} must be set and at least 32 characters in production.`
    );
  if (!ephemeralSigningSecret) {
    let seed = process.env.TOKEN_ENCRYPTION_KEY || process.env.SESSION_SECRET;
    seed && seed.trim().length >= 16 ? ephemeralSigningSecret = import_crypto.default.createHash("sha256").update(seed.trim()).digest("hex") : ephemeralSigningSecret = import_crypto.default.randomBytes(32).toString("hex");
  }
  return ephemeralSigningSecret;
}
function deriveKey(context, length = 32) {
  let masterSecret = getSecretKey("SESSION_SECRET"), salt = Buffer.from("quantis-hkdf-salt-v1"), info = Buffer.from(context);
  try {
    return Buffer.from(import_crypto.default.hkdfSync("sha256", masterSecret, salt, info, length));
  } catch {
    return import_crypto.default.createHash("sha256").update(`${masterSecret}:${context}`).digest();
  }
}
function deriveKeyFromConfiguredTokenKey(rawKey) {
  let trimmed = rawKey.trim();
  return /^[0-9a-f]{64}$/i.test(trimmed) ? Buffer.from(trimmed, "hex") : import_crypto.default.createHash("sha256").update(trimmed, "utf8").digest();
}
function getEncryptionKey() {
  let explicitTokenKey = process.env.TOKEN_ENCRYPTION_KEY?.trim();
  return explicitTokenKey && explicitTokenKey.length >= 32 ? deriveKeyFromConfiguredTokenKey(explicitTokenKey) : deriveKey("quantis:token-encryption:v1", 32);
}
function getLegacyEncryptionKey() {
  return import_crypto.default.createHash("sha256").update(getSecretKey("SESSION_SECRET")).digest();
}
function encryptSensitive(plaintext) {
  if (!plaintext) return "";
  let iv = import_crypto.default.randomBytes(12), cipher = import_crypto.default.createCipheriv("aes-256-gcm", getEncryptionKey(), iv), encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]), tag = cipher.getAuthTag();
  return `q2:${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}
function decryptSensitive(ciphertext) {
  if (!ciphertext) return "";
  let parts = ciphertext.split(":");
  if (parts.length !== 4 || parts[0] !== "q2")
    throw new Error("Invalid encrypted payload format");
  let iv = Buffer.from(parts[1], "hex"), tag = Buffer.from(parts[2], "hex"), data = Buffer.from(parts[3], "hex"), candidateKeys = [getEncryptionKey()], explicitTokenKey = process.env.TOKEN_ENCRYPTION_KEY?.trim();
  if (explicitTokenKey && explicitTokenKey.length >= 32)
    try {
      candidateKeys.push(deriveKey("quantis:token-encryption:v1", 32));
    } catch {
    }
  try {
    candidateKeys.push(getLegacyEncryptionKey());
  } catch {
  }
  let lastErr;
  for (let key of candidateKeys)
    try {
      let decipher = import_crypto.default.createDecipheriv("aes-256-gcm", key, iv);
      return decipher.setAuthTag(tag), Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
    } catch (err) {
      lastErr = err;
    }
  throw lastErr instanceof Error ? lastErr : new Error("Unable to decrypt sensitive payload");
}
function sha256Hex(value) {
  return import_crypto.default.createHash("sha256").update(value, "utf8").digest("hex");
}
function timingSafeEqualStrings(a, b) {
  let bufA = Buffer.from(a, "utf8"), bufB = Buffer.from(b, "utf8");
  return bufA.length !== bufB.length ? !1 : import_crypto.default.timingSafeEqual(bufA, bufB);
}
function generateOpaqueToken(bytes = 32) {
  return import_crypto.default.randomBytes(bytes).toString("base64url");
}
function generateId(prefix) {
  return `${prefix}_${import_crypto.default.randomBytes(8).toString("hex")}`;
}

// src/server/services/entitlements.ts
var PLAN_ENTITLEMENTS = {
  free: {
    planId: "free",
    name: "Free",
    targetAudience: "For individuals evaluating quantitative tools and demo execution",
    maxActiveBots: 1,
    strategyLabAccess: !0,
    historicalBacktestBars: 300,
    aiDailyQuota: 10,
    advancedAnalytics: !1,
    maxDerivConnections: 1,
    csvExportLimitPerDay: 3,
    priceMonthlyUsd: 0
  },
  starter: {
    planId: "starter",
    name: "Starter",
    targetAudience: "For systematic discretionary traders moving to structured rules",
    maxActiveBots: 3,
    strategyLabAccess: !0,
    historicalBacktestBars: 1e3,
    aiDailyQuota: 40,
    advancedAnalytics: !0,
    maxDerivConnections: 2,
    csvExportLimitPerDay: 15,
    priceMonthlyUsd: null
  },
  pro: {
    planId: "pro",
    name: "Pro",
    targetAudience: "For multi-market operators running concurrent automated strategies",
    maxActiveBots: 10,
    strategyLabAccess: !0,
    historicalBacktestBars: 3e3,
    aiDailyQuota: 150,
    advancedAnalytics: !0,
    maxDerivConnections: 5,
    csvExportLimitPerDay: 50,
    priceMonthlyUsd: null
  },
  quant: {
    planId: "quant",
    name: "Quant",
    targetAudience: "For full-time quantitative researchers requiring deep backtesting",
    maxActiveBots: 25,
    strategyLabAccess: !0,
    historicalBacktestBars: 5e3,
    aiDailyQuota: 500,
    advancedAnalytics: !0,
    maxDerivConnections: 10,
    csvExportLimitPerDay: 200,
    priceMonthlyUsd: null
  },
  enterprise: {
    planId: "enterprise",
    name: "Enterprise",
    targetAudience: "For desks requiring custom limits, SLA monitoring, and dedicated workers",
    maxActiveBots: 100,
    strategyLabAccess: !0,
    historicalBacktestBars: 1e4,
    aiDailyQuota: 5e3,
    advancedAnalytics: !0,
    maxDerivConnections: 50,
    csvExportLimitPerDay: 1e3,
    priceMonthlyUsd: null
  }
};
function getPlanEntitlements(planId) {
  return planId && planId in PLAN_ENTITLEMENTS ? PLAN_ENTITLEMENTS[planId] : PLAN_ENTITLEMENTS.free;
}

// src/server/store/persistence.ts
var import_fs = __toESM(require("fs"), 1), import_path = __toESM(require("path"), 1), import_pg = __toESM(require("pg"), 1);

// src/lib/db/client.ts
var import_client = require("@prisma/client");

// src/server/services/logger.ts
var SENSITIVE_KEYS = /* @__PURE__ */ new Set([
  "password",
  "passwordhash",
  "token",
  "access_token",
  "refreshtoken",
  "refresh_token",
  "encryptedtoken",
  "encryptedaccesstoken",
  "authorization",
  "cookie",
  "set-cookie",
  "codeverifier",
  "code_verifier",
  "codechallenge",
  "code_challenge",
  "mfasecret",
  "mfasecretencrypted",
  "secret",
  "session",
  "quantis_session",
  "quantis_oauth_tx"
]);
function sanitizeLogValue(val, depth = 0) {
  if (depth > 4) return "[Nested]";
  if (val == null) return val;
  if (typeof val == "string")
    return val.length > 500 ? `${val.slice(0, 500)}...[truncated]` : val;
  if (typeof val == "number" || typeof val == "boolean") return val;
  if (Array.isArray(val))
    return val.map((item) => sanitizeLogValue(item, depth + 1));
  if (typeof val == "object") {
    let clean = {};
    for (let [k, v] of Object.entries(val)) {
      let lower = k.toLowerCase().replace(/[-_]/g, "");
      SENSITIVE_KEYS.has(lower) || SENSITIVE_KEYS.has(k.toLowerCase()) ? clean[k] = "[REDACTED]" : clean[k] = sanitizeLogValue(v, depth + 1);
    }
    return clean;
  }
  return String(val);
}
var StructuredLogger = class {
  format(level, message, meta) {
    let entry = {
      timestamp: (/* @__PURE__ */ new Date()).toISOString(),
      level: level.toUpperCase(),
      message,
      ...meta ? sanitizeLogValue(meta) : {}
    };
    return JSON.stringify(entry);
  }
  info(message, meta) {
    console.log(this.format("info", message, meta));
  }
  warn(message, meta) {
    console.warn(this.format("warn", message, meta));
  }
  error(message, meta) {
    console.error(this.format("error", message, meta));
  }
  debug(message, meta) {
    process.env.DEBUG && console.debug(this.format("debug", message, meta));
  }
}, logger = new StructuredLogger();
function requestLoggingMiddleware(req, res, next) {
  let start = Date.now(), path3 = req.path;
  if (path3.startsWith("/assets") || path3 === "/favicon.ico")
    return next();
  res.on("finish", () => {
    let durationMs = Date.now() - start, statusCode = res.statusCode, isError = statusCode >= 400, meta = {
      method: req.method,
      path: path3,
      statusCode,
      durationMs,
      ip: req.ip,
      userAgent: req.headers["user-agent"]?.slice(0, 100)
    };
    isError ? logger.warn(`HTTP ${req.method} ${path3} returned ${statusCode} (${durationMs}ms)`, meta) : logger.info(`HTTP ${req.method} ${path3} ${statusCode} (${durationMs}ms)`, meta);
  }), next();
}

// src/lib/db/client.ts
var CONNECTIVITY_COOLDOWN_MS = 6e4, globalPrisma = null, dbStatus = "UNKNOWN", nextProbeAt = 0, lastWarnAt = 0, inFlightProbe = null;
function isPrismaConnectivityError(errOrMessage) {
  let msg = typeof errOrMessage == "string" ? errOrMessage : errOrMessage instanceof Error ? errOrMessage.message : String(errOrMessage || ""), code = typeof errOrMessage == "object" && errOrMessage !== null && "code" in errOrMessage ? String(errOrMessage.code || "") : "";
  return code === "P1001" || code === "P1002" || code === "P1008" || code === "P1017" ? !0 : /Can't reach database server|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|ENOTFOUND|Connection terminated|Server has closed the connection|Timed out fetching a new connection/i.test(
    msg
  );
}
function tripConnectivityBreaker(reason) {
  let now = Date.now();
  if (dbStatus = "UNREACHABLE", nextProbeAt = now + CONNECTIVITY_COOLDOWN_MS, now - lastWarnAt >= CONNECTIVITY_COOLDOWN_MS) {
    lastWarnAt = now;
    let isProduction = !process.env.VITEST;
    logger.warn(
      isProduction ? "PostgreSQL database unreachable in production; DB calls gated until reconnect probe succeeds" : "PostgreSQL database unreachable; using local transactional persistence until next health probe",
      {
        retryInSeconds: Math.round(CONNECTIVITY_COOLDOWN_MS / 1e3),
        reason: reason.split(`
`).pop()?.trim() || reason.slice(0, 180)
      }
    );
  }
}
function ensureRawPrismaInstance() {
  if (globalPrisma) return globalPrisma;
  let dbUrl = process.env.DATABASE_URL?.trim();
  if (!dbUrl) return null;
  try {
    let client = new import_client.PrismaClient({
      datasources: {
        db: { url: dbUrl }
      },
      log: [{ level: "error", emit: "event" }]
    });
    return client.$on("error", (event) => {
      if (isPrismaConnectivityError(event.message)) {
        tripConnectivityBreaker(event.message);
        return;
      }
      logger.error("Prisma engine error", { error: event.message });
    }), globalPrisma = client, globalPrisma;
  } catch (err) {
    return logger.error("Failed to instantiate Prisma client", {
      error: err instanceof Error ? err.message : "Unknown error"
    }), null;
  }
}
async function probePrismaConnectivity() {
  let client = ensureRawPrismaInstance();
  return client ? inFlightProbe || (inFlightProbe = (async () => {
    try {
      return await Promise.race([
        client.$queryRaw`SELECT 1`,
        new Promise(
          (_, reject) => setTimeout(() => reject(new Error("Can't reach database server (probe timeout)")), 2500)
        )
      ]), dbStatus = "HEALTHY", nextProbeAt = 0, !0;
    } catch (err) {
      return isPrismaConnectivityError(err) ? tripConnectivityBreaker(err instanceof Error ? err.message : "Connectivity probe failed") : (logger.warn("PostgreSQL connectivity probe failed", {
        error: err instanceof Error ? err.message : "Unknown DB probe error"
      }), dbStatus = "UNREACHABLE", nextProbeAt = Date.now() + CONNECTIVITY_COOLDOWN_MS), !1;
    } finally {
      inFlightProbe = null;
    }
  })(), inFlightProbe) : (dbStatus = "UNREACHABLE", !1);
}
function reportPrismaError(message, err, meta = {}) {
  if (isPrismaConnectivityError(err)) {
    tripConnectivityBreaker(err instanceof Error ? err.message : String(err));
    return;
  }
  logger.error(message, {
    ...meta,
    error: err instanceof Error ? err.message : "Unknown DB error"
  });
}
function getPrismaClient() {
  let client = ensureRawPrismaInstance();
  return client ? dbStatus === "UNREACHABLE" ? (Date.now() >= nextProbeAt && (nextProbeAt = Date.now() + CONNECTIVITY_COOLDOWN_MS, probePrismaConnectivity()), null) : client : null;
}

// src/lib/db/prismaRepo.ts
var import_client2 = require("@prisma/client");
function sanitizeStoredUserText(value, kind) {
  if (!value) return null;
  let trimmed = value.trim();
  return !trimmed || kind === "fullName" && trimmed === "Trader" || kind === "country" && trimmed.toUpperCase() === "GLOBAL" || kind === "email" && /^deriv_.*@deriv\.quantis\.app$/i.test(trimmed) ? null : trimmed;
}
async function syncUserToPrisma(user) {
  let prisma = getPrismaClient();
  if (prisma)
    try {
      let cleanCountry = sanitizeStoredUserText(user.country, "country");
      await prisma.profile.upsert({
        where: { id: user.id },
        create: {
          id: user.id,
          derivSub: user.derivSub ?? null,
          email: sanitizeStoredUserText(user.email, "email"),
          fullName: sanitizeStoredUserText(user.fullName, "fullName"),
          role: user.role || "USER",
          status: user.status || "ACTIVE",
          country: cleanCountry ? cleanCountry.slice(0, 8) : null,
          createdAt: new Date(user.createdAt),
          lastLoginAt: user.lastLoginAt ? new Date(user.lastLoginAt) : null
        },
        update: {
          ...user.derivSub !== void 0 ? { derivSub: user.derivSub } : {},
          email: sanitizeStoredUserText(user.email, "email"),
          fullName: sanitizeStoredUserText(user.fullName, "fullName"),
          role: user.role || "USER",
          status: user.status || "ACTIVE",
          country: cleanCountry ? cleanCountry.slice(0, 8) : null,
          lastLoginAt: user.lastLoginAt ? new Date(user.lastLoginAt) : void 0
        }
      });
    } catch (err) {
      reportPrismaError("Failed to persist user profile to Prisma", err, { userId: user.id });
    }
}
async function savePreferencesToPrisma(prefs) {
  let prisma = getPrismaClient();
  if (prisma)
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
          notifySignals: prefs.notifySignals ?? !0,
          emailNotifications: prefs.emailNotifications,
          telegramChatId: prefs.telegramChatId ?? null,
          quietHoursEnabled: !!prefs.quietHoursEnabled,
          quietStartUtc: prefs.quietStartUtc ?? null,
          quietEndUtc: prefs.quietEndUtc ?? null,
          digestFrequency: prefs.digestFrequency ?? null,
          dashboardWidgets: prefs.dashboardWidgets ? prefs.dashboardWidgets : import_client2.Prisma.JsonNull,
          onboardingCompletedSteps: prefs.onboardingCompletedSteps ? prefs.onboardingCompletedSteps : import_client2.Prisma.JsonNull,
          onboardingDismissed: !!prefs.onboardingDismissed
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
          notifySignals: prefs.notifySignals ?? !0,
          emailNotifications: prefs.emailNotifications,
          telegramChatId: prefs.telegramChatId ?? null,
          quietHoursEnabled: !!prefs.quietHoursEnabled,
          quietStartUtc: prefs.quietStartUtc ?? null,
          quietEndUtc: prefs.quietEndUtc ?? null,
          digestFrequency: prefs.digestFrequency ?? null,
          dashboardWidgets: prefs.dashboardWidgets ? prefs.dashboardWidgets : import_client2.Prisma.JsonNull,
          onboardingCompletedSteps: prefs.onboardingCompletedSteps ? prefs.onboardingCompletedSteps : import_client2.Prisma.JsonNull,
          onboardingDismissed: !!prefs.onboardingDismissed
        }
      });
    } catch (err) {
      reportPrismaError("Failed to persist preferences to Prisma", err, { userId: prefs.userId });
    }
}
async function saveSubscriptionToPrisma(sub) {
  let prisma = getPrismaClient();
  if (prisma)
    try {
      let existing = await prisma.subscription.findFirst({ where: { userId: sub.userId } });
      existing ? await prisma.subscription.update({
        where: { id: existing.id },
        data: {
          planId: sub.planId,
          status: sub.status,
          providerRef: sub.providerRef ?? null
        }
      }) : await prisma.subscription.create({
        data: {
          userId: sub.userId,
          planId: sub.planId,
          status: sub.status,
          providerRef: sub.providerRef ?? null
        }
      });
    } catch (err) {
      reportPrismaError("Failed to persist subscription to Prisma", err, { userId: sub.userId });
    }
}
async function createSessionInPrisma(session) {
  let prisma = getPrismaClient();
  if (prisma)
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
          revokedAt: session.revokedAt ? new Date(session.revokedAt) : null
        }
      });
    } catch (err) {
      reportPrismaError("Failed to create session in Prisma", err, { userId: session.userId });
    }
}
async function getSessionInPrisma(sid) {
  let prisma = getPrismaClient();
  if (!prisma) return null;
  try {
    let row = await prisma.session.findUnique({ where: { id: sid } });
    return row ? {
      id: row.id,
      userId: row.userId,
      csrfToken: row.csrfToken,
      createdAt: row.createdAt.toISOString(),
      lastSeenAt: row.lastSeenAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      ipHash: row.ipHash,
      userAgentHash: row.userAgentHash,
      revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null
    } : null;
  } catch (err) {
    return reportPrismaError("Failed reading session from Prisma", err), null;
  }
}
async function touchSessionInPrisma(sid, lastSeenAt) {
  let prisma = getPrismaClient();
  if (prisma)
    try {
      await prisma.session.updateMany({
        where: { id: sid, revokedAt: null },
        data: { lastSeenAt }
      });
    } catch (err) {
      reportPrismaError("Failed updating session lastSeenAt in Prisma", err);
    }
}
async function revokeSessionInPrisma(sid) {
  let prisma = getPrismaClient();
  if (prisma)
    try {
      let now = /* @__PURE__ */ new Date();
      await Promise.all([
        prisma.session.updateMany({
          where: { id: sid, revokedAt: null },
          data: { revokedAt: now }
        }),
        prisma.revokedSession.upsert({
          where: { sid },
          create: { sid, revokedAt: now },
          update: { revokedAt: now }
        })
      ]);
    } catch (err) {
      reportPrismaError("Failed to revoke session in Prisma", err);
    }
}
async function revokeUserSessionsInPrisma(userId) {
  let prisma = getPrismaClient();
  if (prisma)
    try {
      await prisma.session.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: /* @__PURE__ */ new Date() }
      });
    } catch (err) {
      reportPrismaError("Failed revoking user sessions in Prisma", err, { userId });
    }
}
async function isSessionRevokedInPrisma(sid) {
  let prisma = getPrismaClient();
  if (!prisma) return !1;
  try {
    let [revokedRow, sessionRow] = await Promise.all([
      prisma.revokedSession.findUnique({ where: { sid } }),
      prisma.session.findUnique({ where: { id: sid }, select: { revokedAt: !0, expiresAt: !0 } })
    ]);
    return !!(revokedRow || sessionRow && (sessionRow.revokedAt !== null || sessionRow.expiresAt.getTime() <= Date.now()));
  } catch (err) {
    return reportPrismaError("Failed checking revoked session in Prisma", err), !1;
  }
}
function mapPrismaOAuthTx(row) {
  return {
    stateHash: row.stateHash,
    correlationId: row.correlationId,
    codeVerifier: row.codeVerifier,
    redirectUri: row.redirectUri,
    origin: row.origin ?? void 0,
    action: row.action === "signup" ? "signup" : "connect",
    destination: row.destination,
    userId: row.userId ?? void 0,
    browserBindHash: row.browserBindHash ?? void 0,
    status: row.status || "PENDING",
    sessionId: row.sessionId ?? void 0,
    attribution: row.attribution ?? void 0,
    createdAt: row.createdAt.getTime(),
    expiresAt: row.expiresAt.getTime(),
    completedAt: row.completedAt ? row.completedAt.getTime() : void 0
  };
}
async function saveOAuthTransactionInPrisma(tx) {
  let prisma = getPrismaClient();
  if (prisma)
    try {
      let now = Date.now();
      await prisma.oAuthTransaction.deleteMany({
        where: {
          expiresAt: { lt: new Date(now) }
        }
      }).catch(() => {
      }), await prisma.oAuthTransaction.upsert({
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
          status: tx.status || "PENDING",
          sessionId: tx.sessionId ?? null,
          attribution: tx.attribution ? tx.attribution : import_client2.Prisma.JsonNull,
          createdAt: new Date(tx.createdAt),
          expiresAt: new Date(tx.expiresAt || tx.createdAt + 600 * 1e3),
          completedAt: tx.completedAt ? new Date(tx.completedAt) : null
        },
        update: {
          codeVerifier: tx.codeVerifier,
          redirectUri: tx.redirectUri,
          origin: tx.origin ?? null,
          destination: tx.destination,
          userId: tx.userId ?? null,
          browserBindHash: tx.browserBindHash ?? null,
          status: tx.status || "PENDING",
          sessionId: tx.sessionId ?? null,
          expiresAt: new Date(tx.expiresAt || tx.createdAt + 600 * 1e3),
          completedAt: tx.completedAt ? new Date(tx.completedAt) : null
        }
      });
    } catch (err) {
      reportPrismaError("Failed to persist OAuth transaction to Prisma", err, { correlationId: tx.correlationId });
    }
}
async function claimOAuthTransactionInPrisma(stateHash) {
  let prisma = getPrismaClient();
  if (!prisma) return null;
  try {
    return await prisma.$transaction(async (trx) => {
      let existing = await trx.oAuthTransaction.findUnique({ where: { stateHash } });
      if (!existing)
        return { outcome: "NOT_FOUND" };
      let mapped = mapPrismaOAuthTx(existing);
      return existing.status === "SUCCESS" ? { outcome: "ALREADY_SUCCESS", tx: mapped } : existing.status !== "PENDING" ? { outcome: "REPLAY_BLOCKED", tx: mapped } : existing.expiresAt.getTime() < Date.now() ? (await trx.oAuthTransaction.update({
        where: { stateHash },
        data: { status: "FAILED", completedAt: /* @__PURE__ */ new Date() }
      }), { outcome: "EXPIRED", tx: { ...mapped, status: "FAILED" } }) : (await trx.oAuthTransaction.updateMany({
        where: { stateHash, status: "PENDING" },
        data: { status: "PROCESSING" }
      })).count !== 1 ? { outcome: "REPLAY_BLOCKED", tx: mapped } : { outcome: "CLAIMED", tx: { ...mapped, status: "PROCESSING" } };
    });
  } catch (err) {
    return reportPrismaError("Failed to claim OAuth transaction in Prisma", err), null;
  }
}
async function completeOAuthTransactionInPrisma(stateHash, outcome) {
  let prisma = getPrismaClient();
  if (prisma)
    try {
      let now = /* @__PURE__ */ new Date(), replayExpiresAt = outcome.status === "SUCCESS" ? new Date(now.getTime() + 120 * 1e3) : now;
      await prisma.oAuthTransaction.updateMany({
        where: { stateHash },
        data: {
          status: outcome.status,
          sessionId: outcome.sessionId ?? null,
          ...outcome.userId ? { userId: outcome.userId } : {},
          completedAt: now,
          expiresAt: replayExpiresAt
        }
      });
    } catch (err) {
      reportPrismaError("Failed completing OAuth transaction in Prisma", err);
    }
}
async function isOAuthNonceConsumedInPrisma(nonce) {
  let prisma = getPrismaClient();
  if (!prisma) return !1;
  try {
    let row = await prisma.consumedOAuthNonce.findUnique({ where: { nonce } });
    return row ? row.expiresAt.getTime() < Date.now() ? (await prisma.consumedOAuthNonce.delete({ where: { nonce } }).catch(() => {
    }), !1) : !0 : !1;
  } catch (err) {
    return reportPrismaError("Failed checking OAuth nonce in Prisma", err), !1;
  }
}
async function markOAuthNonceConsumedInPrisma(nonce, ttlMs) {
  let prisma = getPrismaClient();
  if (!prisma) return !0;
  try {
    let now = /* @__PURE__ */ new Date(), exp = new Date(Date.now() + ttlMs);
    await prisma.consumedOAuthNonce.deleteMany({ where: { expiresAt: { lt: now } } }).catch(() => {
    });
    let existing = await prisma.consumedOAuthNonce.findUnique({ where: { nonce } });
    return existing && existing.expiresAt > now ? !1 : (await prisma.consumedOAuthNonce.upsert({
      where: { nonce },
      create: { nonce, expiresAt: exp },
      update: { expiresAt: exp }
    }), !0);
  } catch (err) {
    return reportPrismaError("Failed to mark OAuth nonce consumed in Prisma", err), !1;
  }
}
async function saveOAuthAttemptInPrisma(attempt) {
  let prisma = getPrismaClient();
  if (prisma)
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
          createdAt: new Date(attempt.createdAt)
        }
      });
    } catch (err) {
      reportPrismaError("Failed to save OAuth attempt to Prisma", err);
    }
}
async function fetchLatestOAuthAttemptsFromPrisma(limit = 50) {
  let prisma = getPrismaClient();
  if (!prisma) return [];
  try {
    return (await prisma.oAuthAttempt.findMany({
      orderBy: { createdAt: "desc" },
      take: Math.min(200, Math.max(1, limit))
    })).map((r) => ({
      correlationId: r.correlationId,
      userId: r.userId ?? void 0,
      action: r.action === "signup" ? "signup" : "connect",
      stage: r.stage,
      success: r.success,
      errorCode: r.errorCode ?? void 0,
      errorMessage: r.errorMessage ?? void 0,
      redirectUri: r.redirectUri,
      createdAt: r.createdAt.toISOString()
    }));
  } catch (err) {
    return reportPrismaError("Failed fetching OAuth attempts from Prisma", err), [];
  }
}
async function saveAttributionToPrisma(record) {
  let prisma = getPrismaClient();
  if (prisma)
    try {
      await prisma.userAttribution.upsert({
        where: { userId: record.userId },
        create: {
          userId: record.userId,
          firstTouch: record.firstTouch,
          referralCode: record.referralCode,
          referredByCode: record.referredByCode ?? null,
          signupInitiatedOnQuantis: !!record.signupInitiatedOnQuantis,
          verificationStatus: record.verificationStatus || "UNVERIFIED",
          isTaggedByDeriv: record.isTaggedByDeriv ?? null,
          checkedAt: record.checkedAt ? new Date(record.checkedAt) : null,
          derivPartnerReferral: record.derivPartnerReferral ? record.derivPartnerReferral : import_client2.Prisma.JsonNull
        },
        update: {
          firstTouch: record.firstTouch,
          referredByCode: record.referredByCode ?? null,
          ...record.signupInitiatedOnQuantis !== void 0 ? { signupInitiatedOnQuantis: !!record.signupInitiatedOnQuantis } : {},
          ...record.verificationStatus ? { verificationStatus: record.verificationStatus } : {},
          ...record.isTaggedByDeriv !== void 0 ? { isTaggedByDeriv: record.isTaggedByDeriv } : {},
          ...record.checkedAt !== void 0 ? { checkedAt: record.checkedAt ? new Date(record.checkedAt) : null } : {},
          derivPartnerReferral: record.derivPartnerReferral ? record.derivPartnerReferral : import_client2.Prisma.JsonNull
        }
      });
    } catch (err) {
      reportPrismaError("Failed to persist attribution to Prisma", err, { userId: record.userId });
    }
}
async function saveWatchlistToPrisma(userId, symbols, groups) {
  let prisma = getPrismaClient();
  if (prisma)
    try {
      await prisma.watchlist.upsert({
        where: { userId },
        create: {
          userId,
          symbols: symbols,
          groups: groups
        },
        update: {
          symbols: symbols,
          groups: groups
        }
      });
    } catch (err) {
      reportPrismaError("Failed to persist watchlist to Prisma", err, { userId });
    }
}
async function saveMarketAlertToPrisma(alert) {
  let prisma = getPrismaClient();
  if (prisma)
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
          createdAt: new Date(alert.createdAt)
        },
        update: {
          symbol: alert.symbol,
          conditionType: alert.conditionType,
          threshold: alert.threshold,
          active: alert.active,
          lastTriggeredAt: alert.lastTriggeredAt ? new Date(alert.lastTriggeredAt) : null
        }
      });
    } catch (err) {
      reportPrismaError("Failed to persist market alert to Prisma", err, { alertId: alert.id });
    }
}
async function deleteMarketAlertFromPrisma(userId, id) {
  let prisma = getPrismaClient();
  if (prisma)
    try {
      await prisma.marketAlertRule.deleteMany({ where: { id, userId } });
    } catch (err) {
      reportPrismaError("Failed to delete market alert from Prisma", err, { alertId: id });
    }
}
async function saveSignalToPrisma(sig) {
  let prisma = getPrismaClient();
  if (prisma)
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
          indicators: sig.indicators,
          detectedAt: new Date(sig.detectedAt),
          updatedAt: new Date(sig.updatedAt),
          expiresAt: new Date(sig.expiresAt)
        },
        update: {
          direction: sig.direction,
          classification: sig.classification,
          state: sig.state,
          ruleName: sig.ruleName,
          rationale: sig.rationale,
          entryPrice: sig.entryPrice ?? null,
          invalidationLevel: sig.invalidationLevel ?? null,
          indicators: sig.indicators,
          updatedAt: new Date(sig.updatedAt),
          expiresAt: new Date(sig.expiresAt)
        }
      });
    } catch (err) {
      reportPrismaError("Failed to persist signal to Prisma", err, { signalId: sig.id });
    }
}
async function saveStrategyToPrisma(strategy) {
  let prisma = getPrismaClient();
  if (prisma)
    try {
      await prisma.strategy.upsert({
        where: { id: strategy.id },
        create: {
          id: strategy.id,
          userId: strategy.userId,
          name: strategy.name,
          templateKey: strategy.templateKey,
          description: strategy.description,
          dslDefinition: strategy.dsl,
          version: strategy.version ?? 1,
          parentStrategyId: strategy.parentStrategyId ?? null,
          createdAt: new Date(strategy.createdAt)
        },
        update: {
          name: strategy.name,
          templateKey: strategy.templateKey,
          description: strategy.description,
          dslDefinition: strategy.dsl,
          version: strategy.version ?? 1,
          parentStrategyId: strategy.parentStrategyId ?? null
        }
      });
    } catch (err) {
      reportPrismaError("Failed to persist strategy to Prisma", err, { strategyId: strategy.id });
    }
}
async function deleteStrategyFromPrisma(userId, id) {
  let prisma = getPrismaClient();
  if (prisma)
    try {
      await prisma.strategy.deleteMany({ where: { id, userId } });
    } catch (err) {
      reportPrismaError("Failed to delete strategy from Prisma", err, { strategyId: id });
    }
}
async function saveBotToPrisma(bot) {
  let prisma = getPrismaClient();
  if (prisma)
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
          state: bot.state,
          haltReason: bot.haltReason ?? null,
          tradesCount: bot.tradesCount,
          paperTradesCount: bot.paperTradesCount ?? 0,
          winsCount: bot.winsCount,
          lossesCount: bot.lossesCount,
          consecutiveLosses: bot.consecutiveLosses,
          realizedPnl: bot.realizedPnl,
          lastExecutionAt: bot.lastExecutionAt ? new Date(bot.lastExecutionAt) : null,
          runnerMode: bot.config.runnerMode ?? null,
          digitConfig: bot.config.digitTrigger ? bot.config.digitTrigger : import_client2.Prisma.JsonNull,
          config: bot.config,
          createdAt: new Date(bot.createdAt)
        },
        update: {
          name: bot.config.name,
          strategyId: bot.config.strategyId ?? null,
          symbol: bot.config.symbol,
          accountLoginId: bot.config.accountLoginId,
          accountMode: bot.config.accountMode,
          contractType: bot.config.contractType,
          stake: bot.config.stake,
          state: bot.state,
          haltReason: bot.haltReason ?? null,
          tradesCount: bot.tradesCount,
          paperTradesCount: bot.paperTradesCount ?? 0,
          winsCount: bot.winsCount,
          lossesCount: bot.lossesCount,
          consecutiveLosses: bot.consecutiveLosses,
          realizedPnl: bot.realizedPnl,
          lastExecutionAt: bot.lastExecutionAt ? new Date(bot.lastExecutionAt) : null,
          runnerMode: bot.config.runnerMode ?? null,
          digitConfig: bot.config.digitTrigger ? bot.config.digitTrigger : import_client2.Prisma.JsonNull,
          config: bot.config
        }
      });
    } catch (err) {
      reportPrismaError("Failed to persist bot to Prisma", err, { botId: bot.id });
    }
}
async function deleteBotFromPrisma(userId, id) {
  let prisma = getPrismaClient();
  if (prisma)
    try {
      await prisma.bot.deleteMany({ where: { id, userId } });
    } catch (err) {
      reportPrismaError("Failed to delete bot from Prisma", err, { botId: id });
    }
}
async function saveRiskLimitToPrisma(limit) {
  let prisma = getPrismaClient();
  if (prisma)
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
          emergencyStopActive: limit.emergencyStopActive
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
          emergencyStopActive: limit.emergencyStopActive
        }
      });
    } catch (err) {
      reportPrismaError("Failed to persist risk limits to Prisma", err, { userId: limit.userId });
    }
}
async function saveRiskEventToPrisma(ev) {
  let prisma = getPrismaClient();
  if (prisma)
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
          createdAt: new Date(ev.createdAt)
        },
        update: {}
      });
    } catch (err) {
      reportPrismaError("Failed to persist risk event to Prisma", err);
    }
}
function computeTradeExpiresAt(openedAt, duration, durationUnit, symbol) {
  let openedMs = openedAt instanceof Date ? openedAt.getTime() : new Date(openedAt).getTime(), safeBase = Number.isFinite(openedMs) ? openedMs : Date.now(), safeDur = Math.max(1, Number.isFinite(duration) ? Math.floor(duration) : 1), deltaMs;
  if (durationUnit === "m")
    deltaMs = safeDur * 6e4;
  else if (durationUnit === "s")
    deltaMs = safeDur * 1e3;
  else {
    let msPerTick = symbol?.toUpperCase().startsWith("1HZ") ? 1e3 : 2e3;
    deltaMs = Math.max(2e3, safeDur * msPerTick);
  }
  return new Date(safeBase + deltaMs).toISOString();
}
async function saveTradeToPrisma(trade) {
  let prisma = getPrismaClient();
  if (prisma)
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
          reconciledAt: trade.reconciledAt ? new Date(trade.reconciledAt) : null
        },
        update: {
          payout: trade.payout,
          profit: trade.profit,
          barrier: trade.barrier ?? void 0,
          targetDigit: trade.targetDigit ?? void 0,
          buyPrice: trade.buyPrice ?? void 0,
          currency: trade.currency ?? void 0,
          markupPct: trade.markupPct ?? void 0,
          markupEstimate: trade.markupEstimate ?? void 0,
          exitSpot: trade.exitSpot ?? null,
          status: trade.status,
          expiresAt: trade.expiresAt ? new Date(trade.expiresAt) : void 0,
          settledAt: trade.settledAt ? new Date(trade.settledAt) : null,
          reconciledAt: trade.reconciledAt ? new Date(trade.reconciledAt) : void 0
        }
      });
    } catch (err) {
      reportPrismaError("Failed to persist trade to Prisma", err, { tradeId: trade.id });
    }
}
async function settleTradeInPrisma(trade, expectedStatuses) {
  let prisma = getPrismaClient();
  if (!prisma) return !0;
  try {
    return (await prisma.trade.updateMany({
      where: {
        id: trade.id,
        status: { in: expectedStatuses }
      },
      data: {
        status: trade.status,
        payout: trade.payout,
        profit: trade.profit,
        ...trade.markupEstimate !== void 0 ? { markupEstimate: trade.markupEstimate } : {},
        exitSpot: trade.exitSpot ?? null,
        settledAt: trade.settledAt ? new Date(trade.settledAt) : null,
        reconciledAt: trade.reconciledAt ? new Date(trade.reconciledAt) : /* @__PURE__ */ new Date()
      }
    })).count === 1;
  } catch (err) {
    return reportPrismaError("Failed atomic trade settlement update in Prisma", err, { tradeId: trade.id }), !1;
  }
}
async function saveNotificationToPrisma(notif) {
  let prisma = getPrismaClient();
  if (prisma)
    try {
      await prisma.notification.create({
        data: {
          id: notif.id,
          userId: notif.userId,
          category: notif.category,
          title: notif.title,
          message: notif.message,
          read: notif.read,
          createdAt: new Date(notif.createdAt)
        }
      });
    } catch (err) {
      reportPrismaError("Failed to persist notification to Prisma", err);
    }
}
async function markNotificationReadInPrisma(userId, id) {
  let prisma = getPrismaClient();
  if (prisma)
    try {
      id ? await prisma.notification.updateMany({ where: { id, userId }, data: { read: !0 } }) : await prisma.notification.updateMany({ where: { userId }, data: { read: !0 } });
    } catch (err) {
      reportPrismaError("Failed to update notification read flag in Prisma", err);
    }
}
async function saveJournalEntryToPrisma(entry) {
  let prisma = getPrismaClient();
  if (prisma)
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
          updatedAt: new Date(entry.updatedAt)
        },
        update: {
          title: entry.title,
          notes: entry.notes,
          strategyTag: entry.strategyTag,
          marketObservation: entry.marketObservation,
          reflection: entry.reflection,
          updatedAt: new Date(entry.updatedAt)
        }
      });
    } catch (err) {
      reportPrismaError("Failed to persist journal entry to Prisma", err, { entryId: entry.id });
    }
}
async function deleteJournalEntryFromPrisma(userId, id) {
  let prisma = getPrismaClient();
  if (prisma)
    try {
      await prisma.journalEntry.deleteMany({ where: { id, userId } });
    } catch (err) {
      reportPrismaError("Failed to delete journal entry from Prisma", err, { entryId: id });
    }
}
async function saveSupportTicketToPrisma(ticket) {
  let prisma = getPrismaClient();
  if (prisma)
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
          messages: ticket.messages,
          createdAt: new Date(ticket.createdAt)
        },
        update: {
          status: ticket.status,
          messages: ticket.messages
        }
      });
    } catch (err) {
      reportPrismaError("Failed to persist support ticket to Prisma", err, { ticketId: ticket.id });
    }
}
async function saveAuditLogToPrisma(entry) {
  let prisma = getPrismaClient();
  if (prisma)
    try {
      await prisma.auditLog.create({
        data: {
          id: entry.id,
          userId: entry.userId ?? null,
          actorId: entry.actorId,
          action: entry.action,
          resourceType: entry.resourceType,
          resourceId: entry.resourceId ?? null,
          metadata: entry.metadata ? entry.metadata : import_client2.Prisma.JsonNull,
          ipAddress: entry.ipAddress ?? null,
          createdAt: new Date(entry.createdAt)
        }
      });
    } catch (err) {
      reportPrismaError("Failed to persist audit log to Prisma", err);
    }
}
async function incrementAiUsageInPrisma(userId, day, count) {
  let prisma = getPrismaClient();
  if (prisma)
    try {
      let id = `${userId}:${day}`;
      await prisma.aiUsageDaily.upsert({
        where: { id },
        create: { id, userId, day, count },
        update: { count }
      });
    } catch (err) {
      reportPrismaError("Failed to persist AI usage quota to Prisma", err, { userId });
    }
}
var lastRateLimitFallbackWarnAt = 0;
async function checkDistributedRateLimitInPrisma(key, maxHits, windowMs) {
  let prisma = getPrismaClient();
  if (!prisma) return null;
  try {
    let nextReset = new Date(Date.now() + windowMs), rows = await prisma.$queryRaw`
      INSERT INTO rate_limit_buckets ("key", "count", "reset_at")
      VALUES (${key}, 1, ${nextReset})
      ON CONFLICT ("key") DO UPDATE
      SET
        "count" = CASE WHEN rate_limit_buckets."reset_at" <= NOW() THEN 1 ELSE rate_limit_buckets."count" + 1 END,
        "reset_at" = CASE WHEN rate_limit_buckets."reset_at" <= NOW() THEN ${nextReset} ELSE rate_limit_buckets."reset_at" END
      RETURNING "count", "reset_at"
    `;
    return Number(rows?.[0]?.count ?? 0) <= maxHits;
  } catch (err) {
    let now = Date.now();
    return now - lastRateLimitFallbackWarnAt >= 6e4 && (lastRateLimitFallbackWarnAt = now, logger.warn("Distributed PostgreSQL rate limiter failed open to in-memory fallback", {
      error: err instanceof Error ? err.message : "Unknown rate limit DB error"
    })), reportPrismaError("Failed distributed rate limit check in Prisma", err), null;
  }
}
async function deleteAllUserDataFromPrisma(userId) {
  let prisma = getPrismaClient();
  if (prisma)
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
        prisma.profile.deleteMany({ where: { id: userId } })
      ]);
    } catch (err) {
      reportPrismaError("Failed to delete user data from Prisma", err, { userId });
    }
}
async function fetchFullWorkspaceFromPrisma(userId) {
  let prisma = getPrismaClient();
  if (!prisma) return null;
  try {
    let profile = await prisma.profile.findUnique({
      where: { id: userId },
      include: {
        preferences: !0,
        subscriptions: !0,
        riskLimit: !0,
        strategies: { orderBy: { createdAt: "desc" } },
        bots: { orderBy: { createdAt: "desc" } },
        notifications: { orderBy: { createdAt: "desc" }, take: 200 },
        supportTickets: { orderBy: { updatedAt: "desc" } }
      }
    });
    if (!profile || profile.status === "DELETED") return null;
    let [
      trades,
      journalEntries,
      riskEvents,
      marketAlerts,
      watchlist,
      attribution
    ] = await Promise.all([
      prisma.trade.findMany({ where: { userId }, orderBy: { openedAt: "desc" }, take: 500 }),
      prisma.journalEntry.findMany({ where: { userId }, orderBy: { updatedAt: "desc" } }),
      prisma.riskEvent.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 200 }),
      prisma.marketAlertRule.findMany({ where: { userId }, orderBy: { createdAt: "desc" } }),
      prisma.watchlist.findUnique({ where: { userId } }),
      prisma.userAttribution.findUnique({ where: { userId } })
    ]), user = {
      id: profile.id,
      derivSub: profile.derivSub ?? null,
      email: sanitizeStoredUserText(profile.email, "email"),
      fullName: sanitizeStoredUserText(profile.fullName, "fullName"),
      role: profile.role,
      status: profile.status,
      country: sanitizeStoredUserText(profile.country, "country"),
      createdAt: profile.createdAt.toISOString(),
      updatedAt: profile.updatedAt.toISOString(),
      lastLoginAt: profile.lastLoginAt?.toISOString()
    }, preferences = profile.preferences ? {
      userId: profile.preferences.userId,
      theme: profile.preferences.theme || "system",
      defaultSymbol: profile.preferences.defaultSymbol,
      defaultTimeframe: profile.preferences.defaultTimeframe,
      notifyTrades: profile.preferences.notifyTrades,
      notifyBots: profile.preferences.notifyBots,
      notifyRisk: profile.preferences.notifyRisk,
      notifyFinancial: profile.preferences.notifyFinancial,
      notifySecurity: profile.preferences.notifySecurity,
      notifySignals: profile.preferences.notifySignals,
      emailNotifications: profile.preferences.emailNotifications,
      telegramChatId: profile.preferences.telegramChatId ?? void 0,
      quietHoursEnabled: profile.preferences.quietHoursEnabled,
      quietStartUtc: profile.preferences.quietStartUtc ?? void 0,
      quietEndUtc: profile.preferences.quietEndUtc ?? void 0,
      digestFrequency: profile.preferences.digestFrequency ?? void 0,
      dashboardWidgets: Array.isArray(profile.preferences.dashboardWidgets) ? profile.preferences.dashboardWidgets : void 0,
      onboardingCompletedSteps: Array.isArray(profile.preferences.onboardingCompletedSteps) ? profile.preferences.onboardingCompletedSteps : void 0,
      onboardingDismissed: profile.preferences.onboardingDismissed
    } : void 0, latestSub = profile.subscriptions[0], subscription = latestSub ? {
      userId,
      planId: latestSub.planId || "free",
      status: latestSub.status || "ACTIVE",
      providerRef: latestSub.providerRef ?? void 0,
      updatedAt: latestSub.updatedAt.toISOString()
    } : void 0, riskLimit = profile.riskLimit ? {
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
      updatedAt: profile.riskLimit.updatedAt.toISOString()
    } : void 0;
    return {
      user,
      preferences,
      subscription,
      riskLimit,
      strategies: profile.strategies.map((s) => ({
        id: s.id,
        userId: s.userId,
        name: s.name,
        templateKey: s.templateKey,
        description: s.description,
        dsl: s.dslDefinition,
        version: s.version,
        parentStrategyId: s.parentStrategyId ?? void 0,
        createdAt: s.createdAt.toISOString(),
        updatedAt: s.updatedAt.toISOString()
      })),
      bots: profile.bots.map((b) => ({
        id: b.id,
        userId: b.userId,
        config: b.config,
        state: b.state,
        haltReason: b.haltReason ?? void 0,
        tradesCount: b.tradesCount,
        paperTradesCount: b.paperTradesCount,
        winsCount: b.winsCount,
        lossesCount: b.lossesCount,
        consecutiveLosses: b.consecutiveLosses,
        realizedPnl: Number(b.realizedPnl),
        lastExecutionAt: b.lastExecutionAt?.toISOString(),
        createdAt: b.createdAt.toISOString(),
        updatedAt: b.updatedAt.toISOString()
      })),
      trades: trades.map((t) => ({
        id: t.id,
        userId: t.userId,
        botId: t.botId ?? void 0,
        strategyId: t.strategyId ?? void 0,
        accountLoginId: t.accountLoginId,
        accountMode: t.accountMode === "real" ? "real" : "demo",
        symbol: t.symbol,
        contractType: t.contractType,
        contractId: t.contractId ?? void 0,
        transactionRef: t.transactionRef ?? void 0,
        barrier: t.barrier ?? void 0,
        targetDigit: t.targetDigit ?? void 0,
        stake: Number(t.stake),
        buyPrice: t.buyPrice !== null ? Number(t.buyPrice) : void 0,
        currency: t.currency ?? void 0,
        markupPct: t.markupPct !== null ? Number(t.markupPct) : void 0,
        markupEstimate: t.markupEstimate !== null ? Number(t.markupEstimate) : void 0,
        payout: Number(t.payout),
        profit: Number(t.profit),
        entrySpot: t.entrySpot !== null ? Number(t.entrySpot) : void 0,
        exitSpot: t.exitSpot !== null ? Number(t.exitSpot) : void 0,
        status: t.status,
        executionSource: t.executionSource,
        openedAt: t.openedAt.toISOString(),
        expiresAt: t.expiresAt?.toISOString(),
        settledAt: t.settledAt?.toISOString(),
        reconciledAt: t.reconciledAt?.toISOString()
      })),
      notifications: profile.notifications.map((n) => ({
        id: n.id,
        userId: n.userId,
        category: n.category,
        title: n.title,
        message: n.message,
        read: n.read,
        createdAt: n.createdAt.toISOString()
      })),
      journalEntries: journalEntries.map((j) => ({
        id: j.id,
        userId: j.userId,
        tradeId: j.tradeId ?? void 0,
        title: j.title,
        notes: j.notes,
        strategyTag: j.strategyTag,
        marketObservation: j.marketObservation,
        reflection: j.reflection,
        createdAt: j.createdAt.toISOString(),
        updatedAt: j.updatedAt.toISOString()
      })),
      supportTickets: profile.supportTickets.map((t) => {
        let rawMsgs = Array.isArray(t.messages) ? t.messages : [];
        return {
          id: t.id,
          userId: t.userId,
          subject: t.subject,
          category: t.category,
          priority: t.priority,
          status: t.status,
          messages: rawMsgs.map((m) => ({
            id: String(m.id || ""),
            senderRole: String(m.senderRole || "USER"),
            senderLabel: String(m.senderLabel || m.senderEmail || "User"),
            body: String(m.body || ""),
            createdAt: String(m.createdAt || (/* @__PURE__ */ new Date()).toISOString())
          })),
          createdAt: t.createdAt.toISOString(),
          updatedAt: t.updatedAt.toISOString()
        };
      }),
      riskEvents: riskEvents.map((e) => ({
        id: e.id,
        userId: e.userId,
        botId: e.botId ?? void 0,
        decision: e.decision,
        ruleCode: e.ruleCode,
        reason: e.reason,
        symbol: e.symbol ?? void 0,
        stake: e.stake !== null ? Number(e.stake) : void 0,
        createdAt: e.createdAt.toISOString()
      })),
      marketAlerts: marketAlerts.map((a) => ({
        id: a.id,
        userId: a.userId,
        symbol: a.symbol,
        conditionType: a.conditionType,
        threshold: Number(a.threshold),
        active: a.active,
        lastTriggeredAt: a.lastTriggeredAt?.toISOString(),
        createdAt: a.createdAt.toISOString()
      })),
      watchlistSymbols: watchlist && Array.isArray(watchlist.symbols) ? watchlist.symbols : void 0,
      watchlistGroups: watchlist && Array.isArray(watchlist.groups) ? watchlist.groups : void 0,
      attribution: attribution ? {
        userId: attribution.userId,
        firstTouch: attribution.firstTouch || {},
        referralCode: attribution.referralCode,
        referredByCode: attribution.referredByCode ?? void 0,
        signupInitiatedOnQuantis: attribution.signupInitiatedOnQuantis,
        verificationStatus: attribution.verificationStatus || "UNVERIFIED",
        isTaggedByDeriv: attribution.isTaggedByDeriv ?? null,
        checkedAt: attribution.checkedAt?.toISOString(),
        derivPartnerReferral: attribution.derivPartnerReferral ?? void 0
      } : void 0
    };
  } catch (err) {
    return reportPrismaError("Failed to fetch full workspace from Prisma", err, { userId }), null;
  }
}
async function findUserIdByDerivSubInPrisma(derivSub) {
  let prisma = getPrismaClient();
  if (!prisma) return null;
  try {
    let clean = derivSub.trim();
    return clean ? (await prisma.profile.findFirst({
      where: { derivSub: clean, status: { not: "DELETED" } },
      select: { id: !0 }
    }))?.id ?? null : null;
  } catch (err) {
    return reportPrismaError("Failed looking up user by derivSub in Prisma", err), null;
  }
}
async function findUserIdByEmailInPrisma(email) {
  let prisma = getPrismaClient();
  if (!prisma) return null;
  try {
    let clean = email.trim().toLowerCase();
    return clean ? (await prisma.profile.findFirst({
      where: { email: clean, status: { not: "DELETED" } },
      select: { id: !0 }
    }))?.id ?? null : null;
  } catch (err) {
    return reportPrismaError("Failed looking up user by email in Prisma", err), null;
  }
}
async function findAllUserIdsByDerivAccountsInPrisma(loginIds) {
  let prisma = getPrismaClient();
  if (!prisma) return [];
  try {
    let normalized = Array.from(new Set(loginIds.map((id) => id.trim()).filter(Boolean)));
    if (normalized.length === 0) return [];
    let [accounts, conns] = await Promise.all([
      prisma.derivAccount.findMany({
        where: { loginId: { in: normalized }, profile: { status: { not: "DELETED" } } },
        select: { userId: !0 },
        distinct: ["userId"]
      }),
      prisma.derivConnection.findMany({
        where: { primaryLoginId: { in: normalized }, profile: { status: { not: "DELETED" } } },
        select: { userId: !0 },
        distinct: ["userId"]
      })
    ]);
    return Array.from(/* @__PURE__ */ new Set([...accounts.map((a) => a.userId), ...conns.map((c) => c.userId)]));
  } catch (err) {
    return reportPrismaError("Failed looking up all users by Deriv accounts in Prisma", err), [];
  }
}
async function fetchActiveWorkspacesFromPrisma() {
  let prisma = getPrismaClient();
  if (!prisma)
    throw new Error("PostgreSQL Prisma client is unavailable for startup workspace hydration.");
  let [botUsers, tradeUsers, connUsers, alertUsers] = await Promise.all([
    prisma.bot.findMany({
      where: { state: { in: ["RUNNING", "READY", "REQUIRES_REAUTHORIZATION"] } },
      select: { userId: !0 },
      distinct: ["userId"]
    }),
    prisma.trade.findMany({
      where: { status: { in: ["OPEN", "UNCERTAIN"] } },
      select: { userId: !0 },
      distinct: ["userId"]
    }),
    prisma.derivConnection.findMany({
      where: { status: { in: ["CONNECTED", "CONNECTING", "RECONNECTING"] } },
      select: { userId: !0 },
      distinct: ["userId"]
    }),
    prisma.marketAlertRule.findMany({
      where: { active: !0 },
      select: { userId: !0 },
      distinct: ["userId"]
    })
  ]), userIds = Array.from(
    /* @__PURE__ */ new Set([
      ...botUsers.map((b) => b.userId),
      ...tradeUsers.map((t) => t.userId),
      ...connUsers.map((c) => c.userId),
      ...alertUsers.map((a) => a.userId)
    ])
  );
  if (userIds.length === 0)
    return {
      workspaces: [],
      derivConnections: [],
      counts: { hydratedUsers: 0, openTrades: 0, runningBots: 0 }
    };
  let recentCutoff = new Date(Date.now() - 30 * 864e5), [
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
    attributionRows
  ] = await Promise.all([
    prisma.profile.findMany({ where: { id: { in: userIds }, status: { not: "DELETED" } } }),
    prisma.userPreference.findMany({ where: { userId: { in: userIds } } }),
    prisma.subscription.findMany({ where: { userId: { in: userIds } }, orderBy: { updatedAt: "desc" } }),
    prisma.riskLimit.findMany({ where: { userId: { in: userIds } } }),
    prisma.derivConnection.findMany({ where: { userId: { in: userIds } }, orderBy: { lastSyncedAt: "desc" } }),
    prisma.derivAccount.findMany({ where: { userId: { in: userIds } } }),
    prisma.strategy.findMany({ where: { userId: { in: userIds } }, orderBy: { createdAt: "desc" } }),
    prisma.bot.findMany({ where: { userId: { in: userIds } }, orderBy: { createdAt: "desc" } }),
    prisma.trade.findMany({
      where: {
        userId: { in: userIds },
        OR: [{ status: { in: ["OPEN", "UNCERTAIN"] } }, { openedAt: { gte: recentCutoff } }]
      },
      orderBy: { openedAt: "desc" }
    }),
    prisma.notification.findMany({
      where: { userId: { in: userIds } },
      orderBy: { createdAt: "desc" },
      take: 2500
    }),
    prisma.journalEntry.findMany({ where: { userId: { in: userIds } }, orderBy: { updatedAt: "desc" } }),
    prisma.supportTicket.findMany({ where: { userId: { in: userIds } }, orderBy: { updatedAt: "desc" } }),
    prisma.riskEvent.findMany({ where: { userId: { in: userIds } }, orderBy: { createdAt: "desc" }, take: 2500 }),
    prisma.marketAlertRule.findMany({ where: { userId: { in: userIds } }, orderBy: { createdAt: "desc" } }),
    prisma.watchlist.findMany({ where: { userId: { in: userIds } } }),
    prisma.userAttribution.findMany({ where: { userId: { in: userIds } } })
  ]), groupMany = (rows) => {
    let map = /* @__PURE__ */ new Map();
    for (let r of rows) {
      let list = map.get(r.userId);
      list ? list.push(r) : map.set(r.userId, [r]);
    }
    return map;
  }, prefsByUser = new Map(preferences.map((p) => [p.userId, p])), subsByUser = groupMany(subscriptions), riskByUser = new Map(riskLimits.map((r) => [r.userId, r])), connsByUser = groupMany(derivConnectionsRows), accountsByUser = groupMany(derivAccountsRows), strategiesByUser = groupMany(strategiesRows), botsByUser = groupMany(botsRows), tradesByUser = groupMany(tradesRows), notifsByUser = groupMany(notificationsRows), journalByUser = groupMany(journalRows), ticketsByUser = groupMany(supportTicketRows), riskEventsByUser = groupMany(riskEventRows), alertsByUser = groupMany(marketAlertRows), watchlistByUser = new Map(watchlistRows.map((w) => [w.userId, w])), attrByUser = new Map(attributionRows.map((a) => [a.userId, a])), workspaces = [], derivConnections = [], openTradesCount = 0, runningBotsCount = 0;
  for (let profile of profiles) {
    let uid = profile.id, pref = prefsByUser.get(uid), latestSub = subsByUser.get(uid)?.[0], rLimit = riskByUser.get(uid), wl = watchlistByUser.get(uid), attr = attrByUser.get(uid), userTrades = (tradesByUser.get(uid) || []).map((t) => ({
      id: t.id,
      userId: t.userId,
      botId: t.botId ?? void 0,
      strategyId: t.strategyId ?? void 0,
      accountLoginId: t.accountLoginId,
      accountMode: t.accountMode === "real" ? "real" : "demo",
      symbol: t.symbol,
      contractType: t.contractType,
      contractId: t.contractId ?? void 0,
      transactionRef: t.transactionRef ?? void 0,
      barrier: t.barrier ?? void 0,
      targetDigit: t.targetDigit ?? void 0,
      stake: Number(t.stake),
      buyPrice: t.buyPrice !== null ? Number(t.buyPrice) : void 0,
      currency: t.currency ?? void 0,
      markupPct: t.markupPct !== null ? Number(t.markupPct) : void 0,
      markupEstimate: t.markupEstimate !== null ? Number(t.markupEstimate) : void 0,
      payout: Number(t.payout),
      profit: Number(t.profit),
      entrySpot: t.entrySpot !== null ? Number(t.entrySpot) : void 0,
      exitSpot: t.exitSpot !== null ? Number(t.exitSpot) : void 0,
      status: t.status,
      executionSource: t.executionSource,
      openedAt: t.openedAt.toISOString(),
      expiresAt: t.expiresAt?.toISOString(),
      settledAt: t.settledAt?.toISOString(),
      reconciledAt: t.reconciledAt?.toISOString()
    }));
    openTradesCount += userTrades.filter((t) => t.status === "OPEN" || t.status === "UNCERTAIN").length;
    let userBots = (botsByUser.get(uid) || []).map((b) => ({
      id: b.id,
      userId: b.userId,
      config: b.config,
      state: b.state,
      haltReason: b.haltReason ?? void 0,
      tradesCount: b.tradesCount,
      paperTradesCount: b.paperTradesCount,
      winsCount: b.winsCount,
      lossesCount: b.lossesCount,
      consecutiveLosses: b.consecutiveLosses,
      realizedPnl: Number(b.realizedPnl),
      lastExecutionAt: b.lastExecutionAt?.toISOString(),
      createdAt: b.createdAt.toISOString(),
      updatedAt: b.updatedAt.toISOString()
    }));
    runningBotsCount += userBots.filter((b) => b.state === "RUNNING").length, workspaces.push({
      user: {
        id: profile.id,
        derivSub: profile.derivSub ?? null,
        email: sanitizeStoredUserText(profile.email, "email"),
        fullName: sanitizeStoredUserText(profile.fullName, "fullName"),
        role: profile.role,
        status: profile.status,
        country: sanitizeStoredUserText(profile.country, "country"),
        createdAt: profile.createdAt.toISOString(),
        updatedAt: profile.updatedAt.toISOString(),
        lastLoginAt: profile.lastLoginAt?.toISOString()
      },
      preferences: pref ? {
        userId: pref.userId,
        theme: pref.theme || "system",
        defaultSymbol: pref.defaultSymbol,
        defaultTimeframe: pref.defaultTimeframe,
        notifyTrades: pref.notifyTrades,
        notifyBots: pref.notifyBots,
        notifyRisk: pref.notifyRisk,
        notifyFinancial: pref.notifyFinancial,
        notifySecurity: pref.notifySecurity,
        notifySignals: pref.notifySignals,
        emailNotifications: pref.emailNotifications,
        telegramChatId: pref.telegramChatId ?? void 0,
        quietHoursEnabled: pref.quietHoursEnabled,
        quietStartUtc: pref.quietStartUtc ?? void 0,
        quietEndUtc: pref.quietEndUtc ?? void 0,
        digestFrequency: pref.digestFrequency ?? void 0,
        dashboardWidgets: Array.isArray(pref.dashboardWidgets) ? pref.dashboardWidgets : void 0,
        onboardingCompletedSteps: Array.isArray(pref.onboardingCompletedSteps) ? pref.onboardingCompletedSteps : void 0,
        onboardingDismissed: pref.onboardingDismissed
      } : void 0,
      subscription: latestSub ? {
        userId: uid,
        planId: latestSub.planId || "free",
        status: latestSub.status || "ACTIVE",
        providerRef: latestSub.providerRef ?? void 0,
        updatedAt: latestSub.updatedAt.toISOString()
      } : void 0,
      riskLimit: rLimit ? {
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
        updatedAt: rLimit.updatedAt.toISOString()
      } : void 0,
      strategies: (strategiesByUser.get(uid) || []).map((s) => ({
        id: s.id,
        userId: s.userId,
        name: s.name,
        templateKey: s.templateKey,
        description: s.description,
        dsl: s.dslDefinition,
        version: s.version,
        parentStrategyId: s.parentStrategyId ?? void 0,
        createdAt: s.createdAt.toISOString(),
        updatedAt: s.updatedAt.toISOString()
      })),
      bots: userBots,
      trades: userTrades,
      notifications: (notifsByUser.get(uid) || []).map((n) => ({
        id: n.id,
        userId: n.userId,
        category: n.category,
        title: n.title,
        message: n.message,
        read: n.read,
        createdAt: n.createdAt.toISOString()
      })),
      journalEntries: (journalByUser.get(uid) || []).map((j) => ({
        id: j.id,
        userId: j.userId,
        tradeId: j.tradeId ?? void 0,
        title: j.title,
        notes: j.notes,
        strategyTag: j.strategyTag,
        marketObservation: j.marketObservation,
        reflection: j.reflection,
        createdAt: j.createdAt.toISOString(),
        updatedAt: j.updatedAt.toISOString()
      })),
      supportTickets: (ticketsByUser.get(uid) || []).map((t) => {
        let rawMsgs = Array.isArray(t.messages) ? t.messages : [];
        return {
          id: t.id,
          userId: t.userId,
          subject: t.subject,
          category: t.category,
          priority: t.priority,
          status: t.status,
          messages: rawMsgs.map((m) => ({
            id: String(m.id || ""),
            senderRole: String(m.senderRole || "USER"),
            senderLabel: String(m.senderLabel || m.senderEmail || "User"),
            body: String(m.body || ""),
            createdAt: String(m.createdAt || (/* @__PURE__ */ new Date()).toISOString())
          })),
          createdAt: t.createdAt.toISOString(),
          updatedAt: t.updatedAt.toISOString()
        };
      }),
      riskEvents: (riskEventsByUser.get(uid) || []).map((e) => ({
        id: e.id,
        userId: e.userId,
        botId: e.botId ?? void 0,
        decision: e.decision,
        ruleCode: e.ruleCode,
        reason: e.reason,
        symbol: e.symbol ?? void 0,
        stake: e.stake !== null ? Number(e.stake) : void 0,
        createdAt: e.createdAt.toISOString()
      })),
      marketAlerts: (alertsByUser.get(uid) || []).map((a) => ({
        id: a.id,
        userId: a.userId,
        symbol: a.symbol,
        conditionType: a.conditionType,
        threshold: Number(a.threshold),
        active: a.active,
        lastTriggeredAt: a.lastTriggeredAt?.toISOString(),
        createdAt: a.createdAt.toISOString()
      })),
      watchlistSymbols: wl && Array.isArray(wl.symbols) ? wl.symbols : void 0,
      watchlistGroups: wl && Array.isArray(wl.groups) ? wl.groups : void 0,
      attribution: attr ? {
        userId: attr.userId,
        firstTouch: attr.firstTouch || {},
        referralCode: attr.referralCode,
        referredByCode: attr.referredByCode ?? void 0,
        signupInitiatedOnQuantis: attr.signupInitiatedOnQuantis,
        verificationStatus: attr.verificationStatus || "UNVERIFIED",
        isTaggedByDeriv: attr.isTaggedByDeriv ?? null,
        checkedAt: attr.checkedAt?.toISOString(),
        derivPartnerReferral: attr.derivPartnerReferral ?? void 0
      } : void 0
    });
    let latestConn = connsByUser.get(uid)?.[0];
    if (latestConn) {
      let mappedAccounts = (accountsByUser.get(uid) || []).map((acc) => ({
        loginId: acc.loginId,
        accountType: acc.accountType === "real" || acc.accountType === "demo" ? acc.accountType : null,
        currency: acc.currency ?? null,
        balance: acc.balance !== null && acc.balance !== void 0 ? Number(acc.balance) : null,
        landingCompany: acc.landingCompany ?? null,
        status: acc.status === "ACTIVE" || acc.status === "INACTIVE" || acc.status === "DISABLED" ? acc.status : null,
        isActive: acc.isActive,
        lastSyncedAt: acc.lastSyncedAt?.toISOString() || latestConn.lastSyncedAt?.toISOString() || (/* @__PURE__ */ new Date()).toISOString()
      })), activeAccount = mappedAccounts.find((a) => a.isActive) || mappedAccounts[0];
      derivConnections.push({
        userId: uid,
        primaryLoginId: latestConn.primaryLoginId,
        activeLoginId: latestConn.activeLoginId || activeAccount?.loginId || latestConn.primaryLoginId,
        encryptedAccessToken: latestConn.encryptedToken,
        encryptedRefreshToken: latestConn.encryptedRefresh ?? null,
        scopes: latestConn.scopes,
        status: latestConn.status,
        expiresAt: latestConn.expiresAt ? latestConn.expiresAt.toISOString() : null,
        lastSyncedAt: latestConn.lastSyncedAt ? latestConn.lastSyncedAt.toISOString() : (/* @__PURE__ */ new Date()).toISOString(),
        lastError: latestConn.lastError ?? null,
        lastCorrelationId: latestConn.lastCorrelationId ?? null,
        redirectUri: latestConn.redirectUri ?? void 0,
        accounts: mappedAccounts
      });
    }
  }
  return {
    workspaces,
    derivConnections,
    counts: {
      hydratedUsers: workspaces.length,
      openTrades: openTradesCount,
      runningBots: runningBotsCount
    }
  };
}
async function cleanupExpiredPersistenceRowsInPrisma() {
  let prisma = getPrismaClient();
  if (!prisma)
    return { rateLimits: 0, oauthTransactions: 0, consumedNonces: 0, sessions: 0 };
  try {
    let now = /* @__PURE__ */ new Date(), sessionPruneCutoff = new Date(now.getTime() - 10080 * 60 * 1e3), [rateRes, txRes, nonceRes, sessionRes] = await Promise.all([
      prisma.rateLimitBucket.deleteMany({ where: { resetAt: { lt: now } } }),
      prisma.oAuthTransaction.deleteMany({ where: { expiresAt: { lt: now } } }),
      prisma.consumedOAuthNonce.deleteMany({ where: { expiresAt: { lt: now } } }),
      prisma.session.deleteMany({
        where: {
          OR: [{ expiresAt: { lt: sessionPruneCutoff } }, { revokedAt: { lt: sessionPruneCutoff } }]
        }
      })
    ]);
    return {
      rateLimits: rateRes.count,
      oauthTransactions: txRes.count,
      consumedNonces: nonceRes.count,
      sessions: sessionRes.count
    };
  } catch (err) {
    return reportPrismaError("Failed periodic cleanup of expired persistence rows", err), { rateLimits: 0, oauthTransactions: 0, consumedNonces: 0, sessions: 0 };
  }
}
async function verifyMigrationsAppliedInPrisma() {
  let prisma = getPrismaClient();
  if (!prisma)
    return { applied: !1, appliedCount: 0, reason: "Prisma database client unavailable." };
  try {
    let rows = await prisma.$queryRaw`SELECT migration_name, finished_at, rolled_back_at FROM "_prisma_migrations" ORDER BY started_at ASC`;
    if (!Array.isArray(rows) || rows.length === 0)
      return { applied: !1, appliedCount: 0, reason: "No Prisma migrations have been applied." };
    let incomplete = rows.find((r) => !r.finished_at && !r.rolled_back_at);
    if (incomplete)
      return {
        applied: !1,
        appliedCount: rows.filter((r) => !!(r.finished_at && !r.rolled_back_at)).length,
        reason: `Unfinished Prisma migration detected: ${incomplete.migration_name}`
      };
    let completed = rows.filter((r) => !!(r.finished_at && !r.rolled_back_at));
    return completed.length === 0 ? { applied: !1, appliedCount: 0, reason: "Zero completed Prisma migrations found." } : { applied: !0, appliedCount: completed.length };
  } catch (err) {
    return {
      applied: !1,
      appliedCount: 0,
      reason: err instanceof Error ? err.message : "Unable to query _prisma_migrations table."
    };
  }
}
async function fetchSignalsFromPrisma() {
  let prisma = getPrismaClient();
  if (!prisma) return [];
  try {
    return (await prisma.signalRecord.findMany({ orderBy: { updatedAt: "desc" }, take: 150 })).map((r) => ({
      id: r.id,
      symbol: r.symbol,
      displayName: r.displayName,
      timeframe: r.timeframe,
      direction: r.direction,
      classification: r.classification,
      state: r.state,
      ruleName: r.ruleName,
      rationale: r.rationale,
      entryPrice: r.entryPrice !== null ? Number(r.entryPrice) : void 0,
      invalidationLevel: r.invalidationLevel !== null ? Number(r.invalidationLevel) : void 0,
      indicators: r.indicators || {},
      detectedAt: r.detectedAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      expiresAt: r.expiresAt.toISOString()
    }));
  } catch (err) {
    return reportPrismaError("Failed fetching signals from Prisma", err), [];
  }
}
async function upsertMarkupStatisticInPrisma(stat) {
  let prisma = getPrismaClient();
  if (prisma)
    try {
      await prisma.markupStatistic.upsert({
        where: {
          date_currency: {
            date: stat.date,
            currency: stat.currency
          }
        },
        create: {
          id: stat.id,
          date: stat.date,
          currency: stat.currency,
          rawJson: stat.rawJson ?? {},
          estimatedFromTrades: stat.estimatedFromTrades,
          reportedByDeriv: stat.reportedByDeriv,
          variance: stat.variance,
          fetchedAt: new Date(stat.fetchedAt)
        },
        update: {
          rawJson: stat.rawJson ?? {},
          estimatedFromTrades: stat.estimatedFromTrades,
          reportedByDeriv: stat.reportedByDeriv,
          variance: stat.variance,
          fetchedAt: new Date(stat.fetchedAt)
        }
      });
    } catch (err) {
      reportPrismaError("Failed upserting markup statistic in Prisma", err, { date: stat.date, currency: stat.currency });
    }
}
async function listMarkupStatisticsFromPrisma(fromDate, toDate) {
  let prisma = getPrismaClient();
  if (!prisma) return [];
  try {
    return (await prisma.markupStatistic.findMany({
      where: {
        ...fromDate || toDate ? {
          date: {
            ...fromDate ? { gte: fromDate } : {},
            ...toDate ? { lte: toDate } : {}
          }
        } : {}
      },
      orderBy: { date: "desc" },
      take: 365
    })).map((r) => ({
      id: r.id,
      date: r.date,
      currency: r.currency,
      estimatedFromTrades: Number(r.estimatedFromTrades),
      reportedByDeriv: Number(r.reportedByDeriv),
      variance: Number(r.variance),
      fetchedAt: r.fetchedAt.toISOString(),
      rawJson: r.rawJson
    }));
  } catch (err) {
    return reportPrismaError("Failed listing markup statistics from Prisma", err), [];
  }
}

// src/server/store/persistence.ts
var { Pool } = import_pg.default, DEFAULT_DATA_DIR = import_path.default.join(process.cwd(), ".quantis-data"), DATA_FILE = import_path.default.join(DEFAULT_DATA_DIR, "store.json"), pgPool = null, pgAvailable = null;
function getPostgresPool() {
  if (pgPool) return pgPool;
  let conn = process.env.DATABASE_URL?.trim();
  if (!conn) return null;
  let isProduction = !0, isRemote = !conn.includes("localhost") && !conn.includes("127.0.0.1"), sslConfig;
  if (isRemote || conn.includes("supabase") || conn.includes("neon") || isProduction) {
    let caCert = process.env.PG_CA_CERT || process.env.POSTGRES_CA_CERT;
    sslConfig = {
      rejectUnauthorized: isProduction ? !0 : process.env.PG_REJECT_UNAUTHORIZED !== "false",
      ...caCert ? { ca: caCert } : {}
    };
  }
  return pgPool = new Pool({
    connectionString: conn,
    ssl: sslConfig,
    max: process.env.VERCEL ? 2 : 10,
    idleTimeoutMillis: 1e4,
    connectionTimeoutMillis: 3e3
  }), pgPool.on("error", () => {
  }), pgPool;
}
async function checkDatabaseReadiness() {
  let pool = getPostgresPool(), isStrictProd = !process.env.VITEST, supabaseConfigured = !!(process.env.SUPABASE_URL && (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY));
  if (!pool)
    return {
      mode: isStrictProd ? "POSTGRES_UNAVAILABLE" : "LOCAL_PERSISTENCE",
      connected: !1,
      supabaseConfigured,
      detail: isStrictProd ? "DATABASE_URL is not configured; PostgreSQL is required in production." : "DATABASE_URL is not configured; using local transactional persistence store."
    };
  try {
    let client = await pool.connect();
    try {
      return await client.query("SELECT 1"), pgAvailable = !0, {
        mode: "POSTGRES",
        connected: !0,
        supabaseConfigured,
        detail: "Connected to PostgreSQL."
      };
    } finally {
      client.release();
    }
  } catch (err) {
    return await probePrismaConnectivity().catch(() => !1) ? (pgAvailable = !0, {
      mode: "POSTGRES",
      connected: !0,
      supabaseConfigured,
      detail: "Connected to PostgreSQL (Prisma)."
    }) : (pgAvailable = !1, {
      mode: isStrictProd ? "POSTGRES_UNAVAILABLE" : "LOCAL_PERSISTENCE",
      connected: !1,
      supabaseConfigured,
      detail: `PostgreSQL unreachable: ${err instanceof Error ? err.message : "Unknown error"}`
    });
  }
}
function emptyStore() {
  return {
    users: [],
    sessions: {},
    preferences: {},
    revokedSessionIds: [],
    derivConnections: {},
    oauthTransactions: {},
    consumedOAuthNonces: {},
    oauthAttempts: [],
    userAttributions: {},
    strategies: [],
    bots: [],
    riskLimits: {},
    riskEvents: [],
    trades: [],
    markupStatistics: [],
    notifications: [],
    journalEntries: [],
    subscriptions: {},
    supportTickets: [],
    auditLogs: [],
    watchlists: {},
    watchlistGroups: {},
    marketAlerts: [],
    signals: [],
    aiUsageDaily: {}
  };
}
var PersistenceStore = class {
  constructor() {
    this.saveTimer = null;
    this.data = this.loadFromDisk();
  }
  loadFromDisk() {
    return emptyStore();
  }
  flushSync() {
    try {
      return;
    } catch {
    }
  }
  scheduleSave() {
  }
  resetForTests() {
    this.data = emptyStore();
  }
  // Decimal-safe minor-unit arithmetic helper (6 decimal places precision)
  static addDecimals(a, b) {
    return Math.round(a * 1e6 + b * 1e6) / 1e6;
  }
  static subDecimals(a, b) {
    return Math.round(a * 1e6 - b * 1e6) / 1e6;
  }
  // --- Users & Preferences ---
  listUsers() {
    return [...this.data.users];
  }
  findUserByEmail(email) {
    let normalized = email.trim().toLowerCase();
    return this.data.users.find((u) => !!u.email && u.email.toLowerCase() === normalized && u.status !== "DELETED");
  }
  async findUserByEmailAsync(email) {
    let local = this.findUserByEmail(email);
    if (local) return local;
    let foundId = await findUserIdByEmailInPrisma(email);
    if (foundId)
      return await this.hydrateWorkspaceFromPrisma(foundId), this.findUserById(foundId);
  }
  findUserById(userId) {
    return this.data.users.find((u) => u.id === userId && u.status !== "DELETED");
  }
  findUserByDerivSub(derivSub) {
    let clean = derivSub.trim();
    if (clean)
      return this.data.users.find((u) => u.derivSub === clean && u.status !== "DELETED");
  }
  async findUserByDerivSubAsync(derivSub) {
    let local = this.findUserByDerivSub(derivSub);
    if (local) return local;
    let foundId = await findUserIdByDerivSubInPrisma(derivSub);
    if (foundId)
      return await this.hydrateWorkspaceFromPrisma(foundId), this.findUserById(foundId);
  }
  async hydrateWorkspaceFromPrisma(userId) {
    if (!userId) return !1;
    let payload = await fetchFullWorkspaceFromPrisma(userId);
    if (!payload) return !1;
    let uIdx = this.data.users.findIndex((u) => u.id === payload.user.id);
    uIdx >= 0 ? this.data.users[uIdx] = payload.user : this.data.users.push(payload.user), payload.preferences && (this.data.preferences[userId] = payload.preferences), payload.subscription && (this.data.subscriptions[userId] = payload.subscription), payload.riskLimit && (this.data.riskLimits[userId] = payload.riskLimit), payload.attribution && (this.data.userAttributions[userId] = payload.attribution), payload.watchlistSymbols && (this.data.watchlists[userId] = payload.watchlistSymbols), payload.watchlistGroups && payload.watchlistGroups.length > 0 && (this.data.watchlistGroups[userId] = payload.watchlistGroups);
    let mergeById = (target, incoming, userIdField) => {
      let filtered = userIdField ? target.filter((item) => String(item[userIdField]) !== userId) : target;
      return [...incoming, ...filtered];
    };
    return this.data.strategies = mergeById(this.data.strategies, payload.strategies, "userId"), this.data.bots = mergeById(this.data.bots, payload.bots, "userId"), this.data.trades = mergeById(this.data.trades, payload.trades, "userId"), this.data.notifications = mergeById(this.data.notifications, payload.notifications, "userId"), this.data.journalEntries = mergeById(this.data.journalEntries, payload.journalEntries, "userId"), this.data.supportTickets = mergeById(this.data.supportTickets, payload.supportTickets, "userId"), this.data.riskEvents = mergeById(this.data.riskEvents, payload.riskEvents, "userId"), this.data.marketAlerts = mergeById(this.data.marketAlerts, payload.marketAlerts, "userId"), !0;
  }
  hydrateActiveWorkspacesFromPersistence(workspaces, derivConnections) {
    let mergeById = (target, incoming, userId, userIdField) => {
      let filtered = target.filter((item) => String(item[userIdField]) !== userId);
      return [...incoming, ...filtered];
    };
    for (let payload of workspaces) {
      let userId = payload.user.id, uIdx = this.data.users.findIndex((u) => u.id === userId);
      uIdx >= 0 ? this.data.users[uIdx] = payload.user : this.data.users.push(payload.user), payload.preferences && (this.data.preferences[userId] = payload.preferences), payload.subscription && (this.data.subscriptions[userId] = payload.subscription), payload.riskLimit && (this.data.riskLimits[userId] = payload.riskLimit), payload.attribution && (this.data.userAttributions[userId] = payload.attribution), payload.watchlistSymbols && (this.data.watchlists[userId] = payload.watchlistSymbols), payload.watchlistGroups && payload.watchlistGroups.length > 0 && (this.data.watchlistGroups[userId] = payload.watchlistGroups), this.data.strategies = mergeById(this.data.strategies, payload.strategies, userId, "userId"), this.data.bots = mergeById(this.data.bots, payload.bots, userId, "userId"), this.data.trades = mergeById(this.data.trades, payload.trades, userId, "userId"), this.data.notifications = mergeById(this.data.notifications, payload.notifications, userId, "userId"), this.data.journalEntries = mergeById(this.data.journalEntries, payload.journalEntries, userId, "userId"), this.data.supportTickets = mergeById(this.data.supportTickets, payload.supportTickets, userId, "userId"), this.data.riskEvents = mergeById(this.data.riskEvents, payload.riskEvents, userId, "userId"), this.data.marketAlerts = mergeById(this.data.marketAlerts, payload.marketAlerts, userId, "userId");
    }
    for (let conn of derivConnections)
      this.data.derivConnections[conn.userId] = conn;
  }
  async hydrateSignalsFromPrisma() {
    let signals = await fetchSignalsFromPrisma();
    signals.length > 0 && (this.data.signals = signals);
  }
  upsertUser(user) {
    let idx = this.data.users.findIndex((u) => u.id === user.id);
    return idx >= 0 ? this.data.users[idx] = user : this.data.users.push(user), this.data.preferences[user.id] || (this.data.preferences[user.id] = {
      userId: user.id,
      theme: "system",
      defaultSymbol: "R_100",
      defaultTimeframe: "60",
      notifyTrades: !0,
      notifyBots: !0,
      notifyRisk: !0,
      notifyFinancial: !0,
      notifySecurity: !0,
      emailNotifications: !0
    }), this.data.riskLimits[user.id] || (this.data.riskLimits[user.id] = {
      userId: user.id,
      maxStakePerTrade: 25,
      maxDailyLoss: 100,
      maxDrawdownPct: 10,
      maxOpenExposure: 150,
      maxConcurrentTrades: 3,
      maxConsecutiveLosses: 4,
      cooldownSeconds: 60,
      scheduleStartUtc: 0,
      scheduleEndUtc: 23,
      realAutomationEnabled: !1,
      emergencyStopActive: !1,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    }), this.data.subscriptions[user.id] || (this.data.subscriptions[user.id] = {
      userId: user.id,
      planId: "free",
      status: "ACTIVE",
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    }), this.data.watchlists[user.id] || (this.data.watchlists[user.id] = ["R_100", "R_75", "1HZ100V", "frxEURUSD", "frxXAUUSD", "cryBTCUSD"]), this.scheduleSave(), syncUserToPrisma(user), savePreferencesToPrisma(this.data.preferences[user.id]), saveRiskLimitToPrisma(this.data.riskLimits[user.id]), saveSubscriptionToPrisma(this.data.subscriptions[user.id]), user;
  }
  async upsertUserAsync(user) {
    return this.upsertUser(user), await syncUserToPrisma(user), await Promise.all([
      savePreferencesToPrisma(this.data.preferences[user.id]),
      saveRiskLimitToPrisma(this.data.riskLimits[user.id]),
      saveSubscriptionToPrisma(this.data.subscriptions[user.id])
    ]), user;
  }
  getPreferences(userId) {
    return this.data.preferences[userId] || {
      userId,
      theme: "system",
      defaultSymbol: "R_100",
      defaultTimeframe: "60",
      notifyTrades: !0,
      notifyBots: !0,
      notifyRisk: !0,
      notifyFinancial: !0,
      notifySecurity: !0,
      emailNotifications: !0
    };
  }
  updatePreferences(userId, patch) {
    let next = { ...this.getPreferences(userId), ...patch, userId };
    return this.data.preferences[userId] = next, this.scheduleSave(), savePreferencesToPrisma(next), next;
  }
  // --- Sessions ---
  createSession(session) {
    return this.data.sessions[session.id] = session, this.scheduleSave(), createSessionInPrisma(session), session;
  }
  async createSessionAsync(session) {
    return this.data.sessions[session.id] = session, this.scheduleSave(), await createSessionInPrisma(session), session;
  }
  async validateSessionAsync(sid) {
    if (!sid || this.data.revokedSessionIds.includes(sid)) return null;
    let session = this.data.sessions[sid] ?? null, remote = await getSessionInPrisma(sid);
    if (remote)
      session = remote, this.data.sessions[sid] = remote;
    else if (!session)
      return null;
    return session.revokedAt ? (this.revokeSessionLocal(sid), null) : new Date(session.expiresAt).getTime() <= Date.now() ? null : await isSessionRevokedInPrisma(sid) ? (this.revokeSessionLocal(sid), null) : session;
  }
  async touchSessionAsync(sid) {
    let existing = this.data.sessions[sid], now = /* @__PURE__ */ new Date();
    if (existing) {
      let prevSeenMs = new Date(existing.lastSeenAt).getTime();
      if (Number.isFinite(prevSeenMs) && now.getTime() - prevSeenMs < 6e4)
        return;
      existing.lastSeenAt = now.toISOString(), this.scheduleSave();
    }
    await touchSessionInPrisma(sid, now);
  }
  revokeSessionLocal(sid) {
    this.data.revokedSessionIds.includes(sid) || (this.data.revokedSessionIds.push(sid), this.data.revokedSessionIds.length > 5e3 && (this.data.revokedSessionIds = this.data.revokedSessionIds.slice(-2500))), this.data.sessions[sid] && (this.data.sessions[sid] = {
      ...this.data.sessions[sid],
      revokedAt: this.data.sessions[sid].revokedAt || (/* @__PURE__ */ new Date()).toISOString()
    }), this.scheduleSave();
  }
  revokeSession(sid) {
    this.revokeSessionLocal(sid), revokeSessionInPrisma(sid);
  }
  async revokeSessionAsync(sid) {
    this.revokeSessionLocal(sid), await revokeSessionInPrisma(sid);
  }
  async revokeUserSessionsAsync(userId) {
    let nowIso = (/* @__PURE__ */ new Date()).toISOString();
    for (let [sid, session] of Object.entries(this.data.sessions))
      session.userId === userId && (session.revokedAt = session.revokedAt || nowIso, this.data.revokedSessionIds.includes(sid) || this.data.revokedSessionIds.push(sid));
    this.scheduleSave(), await revokeUserSessionsInPrisma(userId);
  }
  isSessionRevoked(sid) {
    if (this.data.revokedSessionIds.includes(sid)) return !0;
    let s = this.data.sessions[sid];
    return !!(s && (s.revokedAt || new Date(s.expiresAt).getTime() <= Date.now()));
  }
  async isSessionRevokedAsync(sid) {
    if (this.isSessionRevoked(sid)) return !0;
    let remote = await isSessionRevokedInPrisma(sid);
    return remote && !this.data.revokedSessionIds.includes(sid) && this.data.revokedSessionIds.push(sid), remote;
  }
  // --- OAuth Transactions (hashed stateHash PK + 2m post-SUCCESS replay) ---
  saveOAuthTransaction(tx) {
    let now = Date.now();
    for (let [key, item] of Object.entries(this.data.oauthTransactions))
      !(item.status === "SUCCESS" && item.completedAt && now - item.completedAt <= 12e4) && (item.expiresAt || item.createdAt + 600 * 1e3) < now && delete this.data.oauthTransactions[key];
    this.data.oauthTransactions[tx.stateHash] = tx, this.scheduleSave(), saveOAuthTransactionInPrisma(tx);
  }
  async saveOAuthTransactionAsync(tx) {
    this.saveOAuthTransaction(tx), await saveOAuthTransactionInPrisma(tx);
  }
  peekOAuthTransaction(stateHash) {
    let tx = this.data.oauthTransactions[stateHash];
    return !tx || Date.now() > (tx.expiresAt || tx.createdAt + 600 * 1e3) ? null : tx;
  }
  async claimOAuthTransactionAsync(stateHash) {
    let remote = await claimOAuthTransactionInPrisma(stateHash);
    if (remote)
      return remote.outcome === "CLAIMED" || remote.outcome === "ALREADY_SUCCESS" ? this.data.oauthTransactions[stateHash] = remote.tx : (remote.outcome === "EXPIRED" || remote.outcome === "REPLAY_BLOCKED") && (this.data.oauthTransactions[stateHash] = remote.tx), remote;
    let existing = this.data.oauthTransactions[stateHash];
    return existing ? existing.status === "SUCCESS" ? { outcome: "ALREADY_SUCCESS", tx: existing } : existing.status !== "PENDING" ? { outcome: "REPLAY_BLOCKED", tx: existing } : Date.now() > (existing.expiresAt || existing.createdAt + 600 * 1e3) ? (existing.status = "FAILED", existing.completedAt = Date.now(), this.scheduleSave(), { outcome: "EXPIRED", tx: existing }) : (existing.status = "PROCESSING", this.scheduleSave(), { outcome: "CLAIMED", tx: existing }) : { outcome: "NOT_FOUND" };
  }
  async completeOAuthTransactionAsync(stateHash, outcome) {
    let now = Date.now(), existing = this.data.oauthTransactions[stateHash];
    existing && (existing.status = outcome.status, existing.sessionId = outcome.sessionId ?? existing.sessionId, outcome.userId && (existing.userId = outcome.userId), existing.completedAt = now, existing.expiresAt = outcome.status === "SUCCESS" ? now + 120 * 1e3 : now, this.scheduleSave()), await completeOAuthTransactionInPrisma(stateHash, outcome);
  }
  isOAuthNonceConsumed(nonce) {
    let exp = this.data.consumedOAuthNonces[nonce];
    return exp ? Date.now() > exp ? (delete this.data.consumedOAuthNonces[nonce], !1) : !0 : !1;
  }
  async isOAuthNonceConsumedAsync(nonce) {
    return this.isOAuthNonceConsumed(nonce) ? !0 : isOAuthNonceConsumedInPrisma(nonce);
  }
  markOAuthNonceConsumed(nonce, ttlMs = 900 * 1e3) {
    let now = Date.now();
    for (let [k, exp] of Object.entries(this.data.consumedOAuthNonces))
      now > exp && delete this.data.consumedOAuthNonces[k];
    return this.data.consumedOAuthNonces[nonce] && now <= this.data.consumedOAuthNonces[nonce] ? !1 : (this.data.consumedOAuthNonces[nonce] = now + ttlMs, this.scheduleSave(), markOAuthNonceConsumedInPrisma(nonce, ttlMs), !0);
  }
  async markOAuthNonceConsumedAsync(nonce, ttlMs = 900 * 1e3) {
    return this.markOAuthNonceConsumed(nonce, ttlMs) ? markOAuthNonceConsumedInPrisma(nonce, ttlMs) : !1;
  }
  // --- Deriv Connections ---
  setDerivConnection(conn) {
    let encryptedRefreshToken = conn.refreshToken !== void 0 ? conn.refreshToken ? encryptSensitive(conn.refreshToken) : null : conn.encryptedRefreshToken ?? null, stored = {
      userId: conn.userId,
      primaryLoginId: conn.primaryLoginId,
      activeLoginId: conn.activeLoginId,
      encryptedAccessToken: encryptSensitive(conn.accessToken),
      encryptedRefreshToken,
      scopes: conn.scopes,
      status: conn.status,
      expiresAt: conn.expiresAt ?? null,
      lastSyncedAt: conn.lastSyncedAt,
      lastError: conn.lastError ?? null,
      lastCorrelationId: conn.lastCorrelationId ?? null,
      redirectUri: conn.redirectUri,
      accounts: conn.accounts
    };
    return this.data.derivConnections[conn.userId] = stored, this.scheduleSave(), stored;
  }
  hydrateDerivConnection(stored) {
    this.data.derivConnections[stored.userId] = stored;
  }
  getDerivConnection(userId) {
    let stored = this.data.derivConnections[userId];
    if (!stored) return null;
    let accessToken, refreshToken;
    try {
      accessToken = decryptSensitive(stored.encryptedAccessToken);
    } catch {
      accessToken = void 0;
    }
    if (stored.encryptedRefreshToken)
      try {
        refreshToken = decryptSensitive(stored.encryptedRefreshToken);
      } catch {
        refreshToken = void 0;
      }
    return { ...stored, accessToken, refreshToken };
  }
  updateDerivAccounts(userId, accounts, activeLoginId) {
    let existing = this.data.derivConnections[userId];
    return existing ? (existing.accounts = accounts, activeLoginId && (existing.activeLoginId = activeLoginId), existing.lastSyncedAt = (/* @__PURE__ */ new Date()).toISOString(), existing.lastError = null, this.scheduleSave(), existing) : null;
  }
  updateDerivStatus(userId, status, lastError, correlationId) {
    let existing = this.data.derivConnections[userId];
    existing && (existing.status = status, lastError !== void 0 && (existing.lastError = lastError), correlationId !== void 0 && (existing.lastCorrelationId = correlationId), this.scheduleSave());
  }
  removeDerivConnection(userId) {
    delete this.data.derivConnections[userId], this.scheduleSave();
  }
  listAllDerivConnections() {
    return Object.values(this.data.derivConnections);
  }
  findAllUserIdsByDerivAccounts(loginIds) {
    let normalized = new Set(loginIds.map((id) => id.trim().toUpperCase()).filter(Boolean));
    if (normalized.size === 0) return [];
    let matched = /* @__PURE__ */ new Set();
    for (let conn of Object.values(this.data.derivConnections))
      (normalized.has(conn.primaryLoginId.toUpperCase()) || normalized.has(conn.activeLoginId.toUpperCase()) || conn.accounts.some((acc) => normalized.has(acc.loginId.toUpperCase()))) && this.findUserById(conn.userId) && matched.add(conn.userId);
    return Array.from(matched);
  }
  findUserIdByDerivAccounts(loginIds) {
    return this.findAllUserIdsByDerivAccounts(loginIds)[0];
  }
  // --- OAuth Attempts & Attribution ---
  addOAuthAttempt(attempt) {
    this.data.oauthAttempts.unshift(attempt), this.data.oauthAttempts.length > 1e3 && (this.data.oauthAttempts = this.data.oauthAttempts.slice(0, 800)), this.scheduleSave(), saveOAuthAttemptInPrisma(attempt);
  }
  listOAuthAttempts(userId) {
    return userId ? this.data.oauthAttempts.filter((a) => a.userId === userId) : [...this.data.oauthAttempts];
  }
  async listOAuthAttemptsAsync(limit = 50) {
    let remote = await fetchLatestOAuthAttemptsFromPrisma(limit), seen = /* @__PURE__ */ new Set(), combined = [];
    for (let item of [...remote, ...this.data.oauthAttempts]) {
      let k = `${item.correlationId}::${item.stage}::${item.createdAt}`;
      seen.has(k) || (seen.add(k), combined.push(item));
    }
    return combined.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()), combined.slice(0, limit);
  }
  getUserAttribution(userId) {
    return this.data.userAttributions[userId];
  }
  ensureUserAttribution(userId, firstTouch) {
    let existing = this.data.userAttributions[userId];
    if (existing)
      return existing;
    let cleanTouch = {
      affiliate_token: firstTouch?.affiliate_token?.trim() || void 0,
      t: firstTouch?.t?.trim() || void 0,
      sidc: firstTouch?.sidc?.trim() || void 0,
      sidi: firstTouch?.sidi?.trim() || void 0,
      ca: firstTouch?.ca?.trim() || void 0,
      utm_source: firstTouch?.utm_source?.trim() || void 0,
      utm_medium: firstTouch?.utm_medium?.trim() || void 0,
      utm_campaign: firstTouch?.utm_campaign?.trim() || void 0,
      landingPath: firstTouch?.landingPath?.trim() || void 0,
      capturedAt: firstTouch?.capturedAt || (/* @__PURE__ */ new Date()).toISOString()
    }, record = {
      userId,
      firstTouch: cleanTouch,
      referralCode: `QNT-${userId.replace(/^usr_/, "").slice(0, 8).toUpperCase()}`,
      referredByCode: cleanTouch.t || cleanTouch.affiliate_token || cleanTouch.sidi || cleanTouch.ca,
      signupInitiatedOnQuantis: !1,
      verificationStatus: "UNVERIFIED",
      isTaggedByDeriv: null
    };
    return this.data.userAttributions[userId] = record, this.scheduleSave(), saveAttributionToPrisma(record), record;
  }
  updateDerivPartnerReferral(userId, patch, flags) {
    let updated = {
      ...this.ensureUserAttribution(userId),
      ...flags?.signupInitiatedOnQuantis !== void 0 ? { signupInitiatedOnQuantis: flags.signupInitiatedOnQuantis } : {},
      derivPartnerReferral: patch
    };
    return this.data.userAttributions[userId] = updated, this.scheduleSave(), saveAttributionToPrisma(updated), updated;
  }
  updateAttributionVerification(userId, patch) {
    let updated = {
      ...this.ensureUserAttribution(userId),
      verificationStatus: patch.verificationStatus,
      isTaggedByDeriv: patch.isTaggedByDeriv,
      checkedAt: patch.checkedAt
    };
    return this.data.userAttributions[userId] = updated, this.scheduleSave(), saveAttributionToPrisma(updated), updated;
  }
  listAllAttributions() {
    return Object.values(this.data.userAttributions);
  }
  // --- Watchlists & Multi-Watchlist Groups ---
  getWatchlist(userId) {
    return this.data.watchlists[userId] || ["R_100", "R_75", "1HZ100V", "frxEURUSD", "frxXAUUSD"];
  }
  setWatchlist(userId, symbols) {
    let clean = Array.from(new Set(symbols.map((s) => s.trim()).filter(Boolean))).slice(0, 50);
    return this.data.watchlists[userId] = clean, this.scheduleSave(), saveWatchlistToPrisma(userId, clean, this.data.watchlistGroups[userId] || []), clean;
  }
  getWatchlistGroups(userId) {
    let existing = this.data.watchlistGroups[userId];
    if (existing && existing.length > 0) return existing;
    let defaultSymbols = this.getWatchlist(userId), defaultList = [
      {
        id: "wl_default",
        name: "Core Watchlist",
        symbols: defaultSymbols,
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      }
    ];
    return this.data.watchlistGroups[userId] = defaultList, this.scheduleSave(), saveWatchlistToPrisma(userId, defaultSymbols, defaultList), defaultList;
  }
  saveWatchlistGroups(userId, groups) {
    let sanitized = groups.slice(0, 12).map((g) => ({
      id: g.id || generateId("wl"),
      name: g.name.trim().slice(0, 48) || "Watchlist",
      symbols: Array.from(new Set(g.symbols.map((s) => s.trim()).filter(Boolean))).slice(0, 50),
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    }));
    return this.data.watchlistGroups[userId] = sanitized, sanitized[0] && (this.data.watchlists[userId] = sanitized[0].symbols), this.scheduleSave(), saveWatchlistToPrisma(userId, this.getWatchlist(userId), sanitized), sanitized;
  }
  // --- Market Alerts ---
  listMarketAlerts(userId) {
    return userId ? this.data.marketAlerts.filter((a) => a.userId === userId) : [...this.data.marketAlerts];
  }
  saveMarketAlert(alert) {
    let idx = this.data.marketAlerts.findIndex((a) => a.id === alert.id && a.userId === alert.userId);
    return idx >= 0 ? this.data.marketAlerts[idx] = alert : this.data.marketAlerts.unshift(alert), this.scheduleSave(), saveMarketAlertToPrisma(alert), alert;
  }
  deleteMarketAlert(userId, alertId) {
    let before = this.data.marketAlerts.length;
    this.data.marketAlerts = this.data.marketAlerts.filter((a) => !(a.id === alertId && a.userId === userId));
    let changed = this.data.marketAlerts.length !== before;
    return changed && (this.scheduleSave(), deleteMarketAlertFromPrisma(userId, alertId)), changed;
  }
  // --- Signal Lifecycle Store ---
  listSignals() {
    return [...this.data.signals];
  }
  upsertSignal(sig) {
    let idx = this.data.signals.findIndex((s) => s.id === sig.id);
    return idx >= 0 ? this.data.signals[idx] = sig : this.data.signals.unshift(sig), this.data.signals.length > 200 && (this.data.signals = this.data.signals.slice(0, 150)), this.scheduleSave(), saveSignalToPrisma(sig), sig;
  }
  // --- Strategies ---
  listStrategies(userId) {
    return this.data.strategies.filter((s) => s.userId === userId);
  }
  getStrategy(userId, id) {
    return this.data.strategies.find((s) => s.id === id && s.userId === userId);
  }
  saveStrategy(strategy) {
    let idx = this.data.strategies.findIndex((s) => s.id === strategy.id && s.userId === strategy.userId);
    return idx >= 0 ? this.data.strategies[idx] = strategy : this.data.strategies.unshift(strategy), this.scheduleSave(), saveStrategyToPrisma(strategy), strategy;
  }
  deleteStrategy(userId, id) {
    let before = this.data.strategies.length;
    this.data.strategies = this.data.strategies.filter((s) => !(s.id === id && s.userId === userId));
    let changed = this.data.strategies.length !== before;
    return changed && (this.scheduleSave(), deleteStrategyFromPrisma(userId, id)), changed;
  }
  // --- Bots ---
  listBots(userId) {
    return userId ? this.data.bots.filter((b) => b.userId === userId) : [...this.data.bots];
  }
  getBot(userId, botId) {
    return this.data.bots.find((b) => b.id === botId && b.userId === userId);
  }
  saveBot(bot) {
    let idx = this.data.bots.findIndex((b) => b.id === bot.id && b.userId === bot.userId);
    return idx >= 0 ? this.data.bots[idx] = bot : this.data.bots.unshift(bot), this.scheduleSave(), saveBotToPrisma(bot), bot;
  }
  deleteBot(userId, botId) {
    let before = this.data.bots.length;
    this.data.bots = this.data.bots.filter((b) => !(b.id === botId && b.userId === userId));
    let changed = this.data.bots.length !== before;
    return changed && (this.scheduleSave(), deleteBotFromPrisma(userId, botId)), changed;
  }
  incrementBotTradesCount(userId, botId, executedAt = (/* @__PURE__ */ new Date()).toISOString()) {
    let latest = this.getBot(userId, botId);
    return latest ? this.saveBot({
      ...latest,
      tradesCount: latest.tradesCount + 1,
      lastExecutionAt: executedAt,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    }) : null;
  }
  updateBotFromSettlement(userId, botId, finalStatus, finalProfit) {
    let latest = this.getBot(userId, botId);
    if (!latest) return null;
    let isWin = finalStatus === "WON" || finalProfit > 0;
    return this.saveBot({
      ...latest,
      winsCount: latest.winsCount + (isWin ? 1 : 0),
      lossesCount: latest.lossesCount + (isWin ? 0 : 1),
      consecutiveLosses: isWin ? 0 : latest.consecutiveLosses + 1,
      realizedPnl: Number((latest.realizedPnl + finalProfit).toFixed(2)),
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    });
  }
  // --- Risk ---
  getRiskLimit(userId) {
    return this.data.riskLimits[userId] || {
      userId,
      maxStakePerTrade: 25,
      maxDailyLoss: 100,
      maxDrawdownPct: 10,
      maxOpenExposure: 150,
      maxConcurrentTrades: 3,
      maxConsecutiveLosses: 4,
      cooldownSeconds: 60,
      scheduleStartUtc: 0,
      scheduleEndUtc: 23,
      realAutomationEnabled: !1,
      emergencyStopActive: !1,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
  }
  saveRiskLimit(limit) {
    return this.data.riskLimits[limit.userId] = limit, this.scheduleSave(), saveRiskLimitToPrisma(limit), limit;
  }
  addRiskEvent(ev) {
    this.data.riskEvents.unshift(ev), this.data.riskEvents.length > 2e3 && (this.data.riskEvents = this.data.riskEvents.slice(0, 1500)), this.scheduleSave(), saveRiskEventToPrisma(ev);
  }
  listRiskEvents(userId) {
    return this.data.riskEvents.filter((e) => e.userId === userId);
  }
  // --- Trades ---
  listTrades(userId) {
    return userId ? this.data.trades.filter((t) => t.userId === userId) : [...this.data.trades];
  }
  saveTrade(trade) {
    let idx = this.data.trades.findIndex((t) => t.id === trade.id);
    return idx >= 0 ? this.data.trades[idx] = trade : this.data.trades.unshift(trade), this.scheduleSave(), saveTradeToPrisma(trade), trade;
  }
  transitionTradeStatusAtomic(tradeId, expectedStatuses, updater) {
    let idx = this.data.trades.findIndex((t) => t.id === tradeId);
    if (idx < 0) return null;
    let current = this.data.trades[idx];
    if (!expectedStatuses.includes(current.status))
      return null;
    let next = updater(current);
    return this.data.trades[idx] = next, this.scheduleSave(), next;
  }
  // --- Markup Statistics (Commission Reconciliation) ---
  listMarkupStatistics() {
    return [...this.data.markupStatistics];
  }
  async listMarkupStatisticsAsync(fromDate, toDate) {
    let remote = await listMarkupStatisticsFromPrisma(fromDate, toDate);
    if (remote.length > 0)
      for (let r of remote) {
        let idx = this.data.markupStatistics.findIndex((m) => m.date === r.date && m.currency === r.currency);
        idx >= 0 ? this.data.markupStatistics[idx] = r : this.data.markupStatistics.push(r);
      }
    return this.data.markupStatistics.filter((m) => (!fromDate || m.date >= fromDate) && (!toDate || m.date <= toDate)).sort((a, b) => b.date.localeCompare(a.date));
  }
  async saveMarkupStatisticAsync(stat) {
    let idx = this.data.markupStatistics.findIndex((m) => m.date === stat.date && m.currency === stat.currency);
    return idx >= 0 ? this.data.markupStatistics[idx] = stat : this.data.markupStatistics.unshift(stat), this.scheduleSave(), await upsertMarkupStatisticInPrisma(stat), stat;
  }
  // --- Notifications ---
  listNotifications(userId) {
    return this.data.notifications.filter((n) => n.userId === userId);
  }
  addNotification(userId, category, title, message) {
    let notif = {
      id: generateId("ntf"),
      userId,
      category,
      title,
      message,
      read: !1,
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    return this.data.notifications.unshift(notif), this.data.notifications.length > 5e3 && (this.data.notifications = this.data.notifications.slice(0, 4e3)), this.scheduleSave(), saveNotificationToPrisma(notif), notif;
  }
  markNotificationRead(userId, notificationId) {
    let item = this.data.notifications.find((n) => n.id === notificationId && n.userId === userId);
    return item ? (item.read = !0, this.scheduleSave(), markNotificationReadInPrisma(userId, notificationId), !0) : !1;
  }
  markAllNotificationsRead(userId) {
    this.data.notifications.forEach((n) => {
      n.userId === userId && (n.read = !0);
    }), this.scheduleSave(), markNotificationReadInPrisma(userId);
  }
  // --- Journal ---
  listJournalEntries(userId) {
    return this.data.journalEntries.filter((j) => j.userId === userId);
  }
  saveJournalEntry(entry) {
    let idx = this.data.journalEntries.findIndex((j) => j.id === entry.id && j.userId === entry.userId);
    return idx >= 0 ? this.data.journalEntries[idx] = entry : this.data.journalEntries.unshift(entry), this.scheduleSave(), saveJournalEntryToPrisma(entry), entry;
  }
  deleteJournalEntry(userId, entryId) {
    let before = this.data.journalEntries.length;
    this.data.journalEntries = this.data.journalEntries.filter((j) => !(j.id === entryId && j.userId === userId));
    let changed = this.data.journalEntries.length !== before;
    return changed && (this.scheduleSave(), deleteJournalEntryFromPrisma(userId, entryId)), changed;
  }
  // --- Subscriptions ---
  getSubscription(userId) {
    return this.data.subscriptions[userId] || {
      userId,
      planId: "free",
      status: "ACTIVE",
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
  }
  listAllSubscriptions() {
    return Object.values(this.data.subscriptions);
  }
  setSubscription(sub) {
    return this.data.subscriptions[sub.userId] = sub, this.scheduleSave(), saveSubscriptionToPrisma(sub), sub;
  }
  // --- Support Tickets ---
  listSupportTickets(userId) {
    return userId ? this.data.supportTickets.filter((t) => t.userId === userId) : [...this.data.supportTickets];
  }
  saveSupportTicket(ticket) {
    let idx = this.data.supportTickets.findIndex((t) => t.id === ticket.id);
    return idx >= 0 ? this.data.supportTickets[idx] = ticket : this.data.supportTickets.unshift(ticket), this.scheduleSave(), saveSupportTicketToPrisma(ticket), ticket;
  }
  // --- Audit Logs ---
  addAuditLog(entry) {
    let record = {
      id: generateId("aud"),
      createdAt: (/* @__PURE__ */ new Date()).toISOString(),
      ...entry
    };
    return this.data.auditLogs.unshift(record), this.data.auditLogs.length > 5e3 && (this.data.auditLogs = this.data.auditLogs.slice(0, 4e3)), this.scheduleSave(), saveAuditLogToPrisma(record), record;
  }
  listAuditLogs(userId) {
    return userId ? this.data.auditLogs.filter((a) => a.userId === userId) : [...this.data.auditLogs];
  }
  // --- AI Quota ---
  incrementAiUsage(userId) {
    let day = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10), key = `${userId}:${day}`, next = (this.data.aiUsageDaily[key] || 0) + 1;
    return this.data.aiUsageDaily[key] = next, this.scheduleSave(), incrementAiUsageInPrisma(userId, day, next), next;
  }
  getAiUsage(userId) {
    let day = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
    return this.data.aiUsageDaily[`${userId}:${day}`] || 0;
  }
  // --- Account Deletion ---
  deleteUserData(userId) {
    this.data.users = this.data.users.filter((u) => u.id !== userId);
    for (let [sid, session] of Object.entries(this.data.sessions))
      session.userId === userId && (delete this.data.sessions[sid], this.data.revokedSessionIds.includes(sid) || this.data.revokedSessionIds.push(sid));
    delete this.data.preferences[userId], delete this.data.derivConnections[userId], delete this.data.riskLimits[userId], delete this.data.subscriptions[userId], delete this.data.watchlists[userId], delete this.data.watchlistGroups[userId], delete this.data.userAttributions[userId], this.data.marketAlerts = this.data.marketAlerts.filter((a) => a.userId !== userId), this.data.strategies = this.data.strategies.filter((s) => s.userId !== userId), this.data.bots = this.data.bots.filter((b) => b.userId !== userId), this.data.riskEvents = this.data.riskEvents.filter((e) => e.userId !== userId), this.data.trades = this.data.trades.filter((t) => t.userId !== userId), this.data.notifications = this.data.notifications.filter((n) => n.userId !== userId), this.data.journalEntries = this.data.journalEntries.filter((j) => j.userId !== userId), this.data.supportTickets = this.data.supportTickets.filter((s) => s.userId !== userId), this.data.oauthAttempts = this.data.oauthAttempts.filter((a) => a.userId !== userId), this.data.auditLogs = this.data.auditLogs.filter((l) => l.userId !== userId && l.actorId !== userId);
    for (let key of Object.keys(this.data.aiUsageDaily))
      key.startsWith(`${userId}:`) && delete this.data.aiUsageDaily[key];
    this.flushSync(), revokeUserSessionsInPrisma(userId), deleteAllUserDataFromPrisma(userId);
  }
  async deleteUserDataAsync(userId) {
    this.deleteUserData(userId), await deleteAllUserDataFromPrisma(userId);
  }
}, store = new PersistenceStore();

// src/server/services/leaderLock.ts
var import_pg2 = __toESM(require("pg"), 1);
var { Client } = import_pg2.default, LEADER_LOCK_KEY_1 = 1364541774, LEADER_LOCK_KEY_2 = 1414091521;
function buildDirectSslConfig(conn) {
  !(!conn.includes("localhost") && !conn.includes("127.0.0.1")) && !conn.includes("supabase") && conn.includes("neon");
  let caCert = process.env.PG_CA_CERT || process.env.POSTGRES_CA_CERT;
  return {
    rejectUnauthorized: !0,
    ...caCert ? { ca: caCert } : {}
  };
}
var PostgresLeaderLock = class {
  constructor() {
    this.client = null;
    this.leader = !1;
    this.running = !1;
    this.checking = !1;
    this.timer = null;
    this.lastWarnAt = 0;
    this.callbacks = {};
  }
  isLeader() {
    return this.leader;
  }
  hasConnectionUrl() {
    return !!(process.env.DIRECT_URL || process.env.DATABASE_URL || "").trim();
  }
  async start(callbacks = {}, pollIntervalMs = 1e4) {
    return this.callbacks = callbacks, this.running ? this.leader : (this.running = !0, await this.checkOrAcquire(), this.timer = setInterval(() => {
      this.checkOrAcquire();
    }, pollIntervalMs), this.timer.unref?.(), this.leader);
  }
  async stop() {
    this.running = !1, this.timer && (clearInterval(this.timer), this.timer = null);
    let wasLeader = this.leader;
    if (this.leader = !1, wasLeader && this.callbacks.onLose)
      try {
        await this.callbacks.onLose();
      } catch {
      }
    await this.teardownClient(wasLeader);
  }
  async handleUnexpectedLoss(reason) {
    let wasLeader = this.leader;
    if (this.leader = !1, await this.teardownClient(!1), wasLeader && (logger.warn("PostgreSQL leader advisory lock lost; stepping down", { reason }), this.callbacks.onLose))
      try {
        await this.callbacks.onLose();
      } catch {
      }
  }
  async teardownClient(tryUnlock) {
    let activeClient = this.client;
    if (this.client = null, !!activeClient) {
      try {
        tryUnlock && await activeClient.query("SELECT pg_advisory_unlock($1, $2)", [LEADER_LOCK_KEY_1, LEADER_LOCK_KEY_2]);
      } catch {
      }
      try {
        await activeClient.end();
      } catch {
      }
    }
  }
  async ensureClientConnected() {
    if (this.client) return this.client;
    let conn = (process.env.DIRECT_URL || process.env.DATABASE_URL || "").trim();
    if (!conn) return null;
    let client = new Client({
      connectionString: conn,
      ssl: buildDirectSslConfig(conn),
      connectionTimeoutMillis: 4e3
    });
    return client.on("error", (err) => {
      this.client === client && this.handleUnexpectedLoss(err.message || "pg client error");
    }), client.on("end", () => {
      this.client === client && this.handleUnexpectedLoss("pg client connection ended");
    }), await client.connect(), this.client = client, client;
  }
  async checkOrAcquire() {
    if (!this.running || this.checking) return this.leader;
    this.checking = !0;
    try {
      let client = await this.ensureClientConnected();
      return client ? this.leader ? (await client.query("SELECT 1"), !0) : (!!(await client.query(
        "SELECT pg_try_advisory_lock($1, $2) AS locked",
        [LEADER_LOCK_KEY_1, LEADER_LOCK_KEY_2]
      )).rows?.[0]?.locked && (this.leader = !0, logger.info("Acquired PostgreSQL worker leader advisory lock"), this.callbacks.onAcquire && await this.callbacks.onAcquire()), this.leader) : !1;
    } catch (err) {
      let msg = err instanceof Error ? err.message : "Unknown leader lock error";
      if (this.leader)
        await this.handleUnexpectedLoss(msg);
      else {
        await this.teardownClient(!1);
        let now = Date.now();
        now - this.lastWarnAt >= 6e4 && (this.lastWarnAt = now, logger.warn("Standby instance failed checking PostgreSQL leader advisory lock", { error: msg }));
      }
      return !1;
    } finally {
      this.checking = !1;
    }
  }
}, leaderLock = new PostgresLeaderLock();

// src/server/deriv/scopes.ts
var OFFICIAL_DERIV_OAUTH2_SCOPES = [
  "trade",
  "payment",
  "account_manage",
  "application_read"
], END_USER_DEFAULT_DERIV_SCOPES = [
  "trade"
], OFFICIAL_SCOPE_SET = new Set(OFFICIAL_DERIV_OAUTH2_SCOPES);
function resolveDerivOAuthScopes(rawEnvOverride, options) {
  let allowApplicationRead = !!options?.allowApplicationRead, tokens = (rawEnvOverride !== void 0 ? rawEnvOverride : process.env.DERIV_OAUTH_SCOPES || "").split(/[\s,+]+/).map((token) => token.trim().toLowerCase()).filter(Boolean), valid = [], droppedScopes = [];
  for (let token of tokens) {
    if (!OFFICIAL_SCOPE_SET.has(token)) {
      droppedScopes.includes(token) || droppedScopes.push(token);
      continue;
    }
    let typed = token;
    if (typed === "application_read" && !allowApplicationRead) {
      droppedScopes.includes(typed) || droppedScopes.push(typed);
      continue;
    }
    valid.includes(typed) || valid.push(typed);
  }
  let scopes = valid.length > 0 ? valid : [...END_USER_DEFAULT_DERIV_SCOPES];
  return {
    scopes,
    scopeString: scopes.join(" "),
    droppedScopes
  };
}

// src/server/services/prodConfig.ts
function getValidatedMarkupPct(env = process.env) {
  let raw = env.DERIV_MARKUP_PCT;
  if (raw === void 0 || raw.trim() === "") return 0;
  let num = Number(raw.trim());
  if (!Number.isFinite(num) || num < 0 || num > 3)
    throw new Error("DERIV_MARKUP_PCT must be a finite number between 0 and 3.");
  return num;
}
function validateProductionEnv(env = process.env) {
  if (env.NODE_ENV !== "production")
    return { ok: !0, invalidVars: [] };
  let invalidVars = [];
  (env.SESSION_SECRET || "").trim().length < 32 && invalidVars.push("SESSION_SECRET");
  let dbUrl = (env.DATABASE_URL || "").trim();
  (!dbUrl || !dbUrl.startsWith("postgres://") && !dbUrl.startsWith("postgresql://")) && invalidVars.push("DATABASE_URL");
  let directUrl = (env.DIRECT_URL || "").trim();
  (!directUrl || !directUrl.startsWith("postgres://") && !directUrl.startsWith("postgresql://")) && invalidVars.push("DIRECT_URL"), (env.DERIV_CLIENT_ID || "").trim() || invalidVars.push("DERIV_CLIENT_ID");
  let redirectUri = (env.DERIV_REDIRECT_URI || "").trim();
  try {
    let parsed = new URL(redirectUri);
    (parsed.protocol !== "https:" || parsed.pathname !== "/api/auth/deriv/callback") && invalidVars.push("DERIV_REDIRECT_URI");
  } catch {
    invalidVars.push("DERIV_REDIRECT_URI");
  }
  let appUrl = (env.APP_URL || "").trim();
  try {
    new URL(appUrl).protocol !== "https:" && invalidVars.push("APP_URL");
  } catch {
    invalidVars.push("APP_URL");
  }
  let rawTrustProxy = (env.TRUST_PROXY_HOPS ?? "").trim();
  if ((!/^\d+$/.test(rawTrustProxy) || Number(rawTrustProxy) < 0) && invalidVars.push("TRUST_PROXY_HOPS"), env.DERIV_MARKUP_PCT !== void 0 && env.DERIV_MARKUP_PCT.trim() !== "")
    try {
      getValidatedMarkupPct(env);
    } catch {
      invalidVars.push("DERIV_MARKUP_PCT");
    }
  if (env.DERIV_OAUTH_SCOPES && env.DERIV_OAUTH_SCOPES.trim() !== "") {
    let tokens = env.DERIV_OAUTH_SCOPES.split(/[\s,+]+/).map((t) => t.trim().toLowerCase()).filter(Boolean), officialSet = new Set(OFFICIAL_DERIV_OAUTH2_SCOPES);
    tokens.some((t) => !officialSet.has(t) || t === "application_read") && invalidVars.push("DERIV_OAUTH_SCOPES");
  }
  if (env.TOKEN_ENCRYPTION_KEY !== void 0 && env.TOKEN_ENCRYPTION_KEY.trim() !== "") {
    let tek = env.TOKEN_ENCRYPTION_KEY.trim();
    !/^[a-f0-9]{64}$/i.test(tek) && tek.length < 32 && invalidVars.push("TOKEN_ENCRYPTION_KEY");
  }
  if (env.DERIV_AFFILIATE_PARAM !== void 0 && env.DERIV_AFFILIATE_PARAM.trim() !== "") {
    let param = env.DERIV_AFFILIATE_PARAM.trim().toLowerCase();
    ["t", "affiliate_token", "sidi", "ca"].includes(param) || invalidVars.push("DERIV_AFFILIATE_PARAM");
  }
  return env.VITEST && invalidVars.push("VITEST"), env.ENABLE_RATE_LIMIT_TEST && invalidVars.push("ENABLE_RATE_LIMIT_TEST"), {
    ok: invalidVars.length === 0,
    invalidVars
  };
}
function assertProductionEnvValidOrExit() {
  let result = validateProductionEnv(process.env);
  result.ok || (logger.error("Fatal production configuration error: invalid, missing, or disallowed environment variables", {
    invalidVars: result.invalidVars
  }), process.exit(1));
}

// src/server/deriv/oauth.ts
var import_crypto3 = __toESM(require("crypto"), 1);

// src/server/deriv/schemas.ts
var import_zod = require("zod");
var schemaMismatchCounts = /* @__PURE__ */ new Map();
function recordSchemaMismatch(endpoint, path3) {
  let cleanPath = path3 || "root", key = `${endpoint}::${cleanPath}`, existing = schemaMismatchCounts.get(key), now = (/* @__PURE__ */ new Date()).toISOString();
  existing ? (existing.count += 1, existing.lastSeenAt = now) : schemaMismatchCounts.set(key, {
    endpoint,
    path: cleanPath,
    count: 1,
    lastSeenAt: now
  }), logger.warn("Deriv API response schema mismatch detected", {
    endpoint,
    schemaPath: cleanPath
  });
}
function getSchemaMismatchDiagnostics() {
  let entries = Array.from(schemaMismatchCounts.values()).sort((a, b) => b.count - a.count);
  return { totalMismatches: entries.reduce((sum, e) => sum + e.count, 0), entries };
}
var DerivSchemaValidationError = class extends Error {
  constructor(endpoint, mismatchPaths, message) {
    super(message), this.name = "DerivSchemaValidationError", this.endpoint = endpoint, this.mismatchPaths = mismatchPaths;
  }
}, StrictAccountItemSchema = import_zod.z.object({
  account_id: import_zod.z.string().min(1),
  account_type: import_zod.z.enum(["demo", "real"]),
  currency: import_zod.z.string().min(1).optional(),
  balance: import_zod.z.number().finite().optional(),
  group: import_zod.z.string().nullable().optional(),
  status: import_zod.z.string().nullable().optional()
}), LooseAccountItemSchema = import_zod.z.object({
  account_id: import_zod.z.unknown().optional(),
  loginid: import_zod.z.unknown().optional(),
  account_type: import_zod.z.unknown().optional(),
  currency: import_zod.z.unknown().optional(),
  balance: import_zod.z.unknown().optional(),
  group: import_zod.z.unknown().optional(),
  status: import_zod.z.unknown().optional()
}), DerivOptionsAccountsEnvelopeSchema = import_zod.z.object({
  data: import_zod.z.union([import_zod.z.array(LooseAccountItemSchema), LooseAccountItemSchema]),
  meta: import_zod.z.record(import_zod.z.string(), import_zod.z.unknown()).optional()
});
function parseDerivOptionsAccountsPayload(payload, existingActiveLoginId) {
  let endpoint = "GET /trading/v1/options/accounts", mismatchPaths = [], syncedAt = (/* @__PURE__ */ new Date()).toISOString(), envelope = DerivOptionsAccountsEnvelopeSchema.safeParse(payload);
  if (!envelope.success) {
    for (let issue of envelope.error.issues) {
      let p = issue.path.join(".") || "data";
      mismatchPaths.push(p), recordSchemaMismatch(endpoint, p);
    }
    return { accounts: [], mismatchPaths };
  }
  let rawItems = Array.isArray(envelope.data.data) ? envelope.data.data : [envelope.data.data], parsedAccounts = [];
  if (rawItems.forEach((rawItem, idx) => {
    let strict = StrictAccountItemSchema.safeParse(rawItem);
    if (!strict.success)
      for (let issue of strict.error.issues) {
        let p = `data[${idx}].${issue.path.join(".")}`;
        mismatchPaths.push(p), recordSchemaMismatch(endpoint, p);
      }
    let loginId = typeof rawItem.account_id == "string" && rawItem.account_id.trim() ? rawItem.account_id.trim() : "";
    if (!loginId)
      return;
    if (rawItem.account_type !== "demo" && rawItem.account_type !== "real") {
      let p = `data[${idx}].account_type`;
      throw mismatchPaths.includes(p) || mismatchPaths.push(p), recordSchemaMismatch(endpoint, p), new DerivSchemaValidationError(
        endpoint,
        mismatchPaths,
        `Rejected Deriv account ${loginId}: invalid account_type "${String(rawItem.account_type)}". Expected "demo" or "real".`
      );
    }
    let accountType = rawItem.account_type, currency = typeof rawItem.currency == "string" && rawItem.currency.trim().length > 0 ? rawItem.currency.trim().toUpperCase() : null, balance = typeof rawItem.balance == "number" && Number.isFinite(rawItem.balance) ? rawItem.balance : null, landingCompany = typeof rawItem.group == "string" && rawItem.group.trim().length > 0 ? rawItem.group.trim() : null, status = null;
    if (typeof rawItem.status == "string") {
      let upper = rawItem.status.trim().toUpperCase();
      upper === "ACTIVE" || upper === "DISABLED" || upper === "INACTIVE" ? status = upper : (recordSchemaMismatch(endpoint, `data[${idx}].status`), mismatchPaths.push(`data[${idx}].status`));
    }
    parsedAccounts.push({
      loginId,
      accountType,
      currency,
      balance,
      landingCompany,
      status,
      isActive: existingActiveLoginId ? existingActiveLoginId === loginId : !1,
      lastSyncedAt: syncedAt
    });
  }), parsedAccounts.length > 0 && !parsedAccounts.some((a) => a.isActive)) {
    let firstActiveReal = parsedAccounts.find(
      (a) => a.accountType === "real" && a.status === "ACTIVE"
    ), firstReal = parsedAccounts.find((a) => a.accountType === "real"), firstActiveDemo = parsedAccounts.find(
      (a) => a.accountType === "demo" && a.status === "ACTIVE"
    ), chosen = firstActiveReal || firstReal || firstActiveDemo || parsedAccounts[0];
    chosen && (chosen.isActive = !0);
  }
  return { accounts: parsedAccounts, mismatchPaths };
}
var NicknameResponseSchema = import_zod.z.object({
  data: import_zod.z.object({
    external_reference_id: import_zod.z.string().optional(),
    nickname: import_zod.z.string().nullable().optional()
  })
});
var WalletBalanceEntrySchema = import_zod.z.object({
  balance: import_zod.z.string().optional(),
  input: import_zod.z.string().optional(),
  output: import_zod.z.string().optional()
}), LooseWalletSchema = import_zod.z.object({
  wallet_id: import_zod.z.string().min(1),
  type: import_zod.z.string().min(1),
  balances: import_zod.z.record(import_zod.z.string(), import_zod.z.unknown()).optional(),
  total_balance: import_zod.z.union([import_zod.z.string(), import_zod.z.number()]).nullable().optional()
}), WalletsEnvelopeSchema = import_zod.z.object({
  data: import_zod.z.array(LooseWalletSchema)
});
function parseDerivWalletsPayload(payload) {
  let endpoint = "GET /wallet/v1/wallets", mismatchPaths = [], envelope = WalletsEnvelopeSchema.safeParse(payload);
  if (!envelope.success) {
    for (let issue of envelope.error.issues) {
      let p = issue.path.join(".") || "data";
      mismatchPaths.push(p), recordSchemaMismatch(endpoint, p);
    }
    return { wallets: [], mismatchPaths };
  }
  return { wallets: envelope.data.data.map((w, idx) => {
    let cleanBalances = {};
    if (w.balances && typeof w.balances == "object")
      for (let [curr, entry] of Object.entries(w.balances)) {
        let parsedEntry = WalletBalanceEntrySchema.safeParse(entry);
        if (parsedEntry.success)
          cleanBalances[curr.toUpperCase()] = {
            balance: typeof parsedEntry.data.balance == "string" && /^-?\d+(\.\d+)?$/.test(parsedEntry.data.balance.trim()) ? parsedEntry.data.balance.trim() : null,
            input: typeof parsedEntry.data.input == "string" && /^-?\d+(\.\d+)?$/.test(parsedEntry.data.input.trim()) ? parsedEntry.data.input.trim() : null,
            output: typeof parsedEntry.data.output == "string" && /^-?\d+(\.\d+)?$/.test(parsedEntry.data.output.trim()) ? parsedEntry.data.output.trim() : null
          };
        else {
          let p = `data[${idx}].balances.${curr}`;
          mismatchPaths.push(p), recordSchemaMismatch(endpoint, p), cleanBalances[curr.toUpperCase()] = { balance: null, input: null, output: null };
        }
      }
    else {
      let p = `data[${idx}].balances`;
      mismatchPaths.push(p), recordSchemaMismatch(endpoint, p);
    }
    return {
      walletId: w.wallet_id,
      type: w.type,
      balances: cleanBalances,
      totalBalance: w.total_balance !== void 0 && w.total_balance !== null ? String(w.total_balance) : null
    };
  }), mismatchPaths };
}
var WalletTransactionItemSchema = import_zod.z.object({
  id: import_zod.z.union([import_zod.z.string(), import_zod.z.number()]).optional(),
  transaction_id: import_zod.z.union([import_zod.z.string(), import_zod.z.number()]).optional(),
  request_id: import_zod.z.string().optional(),
  type: import_zod.z.string().optional(),
  transaction_type: import_zod.z.string().optional(),
  amount: import_zod.z.union([import_zod.z.string(), import_zod.z.number()]).optional(),
  currency: import_zod.z.string().optional(),
  transaction_currency: import_zod.z.string().optional(),
  status: import_zod.z.string().optional(),
  reference_id: import_zod.z.string().nullable().optional(),
  description: import_zod.z.string().nullable().optional(),
  created_at: import_zod.z.union([import_zod.z.string(), import_zod.z.number()]).optional(),
  transaction_time: import_zod.z.union([import_zod.z.string(), import_zod.z.number()]).optional()
}), WalletTransactionsEnvelopeSchema = import_zod.z.object({
  data: import_zod.z.array(WalletTransactionItemSchema),
  meta: import_zod.z.object({
    next_cursor: import_zod.z.string().nullable().optional(),
    page_cursor: import_zod.z.string().nullable().optional()
  }).passthrough().optional()
});
function parseDerivWalletTransactionsPayload(payload, walletType) {
  let endpoint = `GET /wallet/v1/transactions/${walletType}`, envelope = WalletTransactionsEnvelopeSchema.safeParse(payload);
  if (!envelope.success) {
    for (let issue of envelope.error.issues)
      recordSchemaMismatch(endpoint, issue.path.join(".") || "data");
    return { transactions: [], nextCursor: null };
  }
  let transactions = envelope.data.data.map((item, idx) => {
    let idRaw = item.id ?? item.transaction_id ?? item.request_id;
    idRaw === void 0 && recordSchemaMismatch(endpoint, `data[${idx}].id`);
    let rawTime = item.created_at ?? item.transaction_time, createdAt = null;
    return typeof rawTime == "number" && Number.isFinite(rawTime) ? createdAt = new Date(rawTime > 1e12 ? rawTime : rawTime * 1e3).toISOString() : typeof rawTime == "string" && rawTime.trim() && (createdAt = rawTime.trim()), {
      id: idRaw !== void 0 ? String(idRaw) : `tx_row_${idx}`,
      walletType,
      txType: String(item.transaction_type || item.type || "UNKNOWN").toUpperCase(),
      amount: item.amount !== void 0 && item.amount !== null ? String(item.amount) : null,
      currency: (item.transaction_currency || item.currency)?.toUpperCase() ?? null,
      status: item.status ? item.status.toUpperCase() : null,
      referenceId: item.reference_id ?? item.request_id ?? null,
      description: item.description ?? null,
      createdAt
    };
  }), nextCursor = envelope.data.meta?.next_cursor || envelope.data.meta?.page_cursor || null;
  return { transactions, nextCursor };
}
var ExchangeRateEnvelopeSchema = import_zod.z.object({
  data: import_zod.z.object({
    exchange_rate: import_zod.z.union([import_zod.z.number(), import_zod.z.string()]),
    rate_token: import_zod.z.string().min(1),
    source_currency: import_zod.z.string().optional(),
    destination_currency: import_zod.z.string().optional()
  })
});
function parseDerivExchangeRatePayload(payload) {
  let endpoint = "GET /wallet/v1/exchange-rate", parsed = ExchangeRateEnvelopeSchema.safeParse(payload);
  if (!parsed.success) {
    for (let issue of parsed.error.issues)
      recordSchemaMismatch(endpoint, issue.path.join(".") || "data");
    throw new Error("Deriv exchange-rate response failed schema validation.");
  }
  return {
    exchangeRate: String(parsed.data.data.exchange_rate),
    rateToken: parsed.data.data.rate_token
  };
}
var DerivMarkupStatsEnvelopeSchema = import_zod.z.object({
  data: import_zod.z.unknown(),
  meta: import_zod.z.record(import_zod.z.string(), import_zod.z.unknown()).optional()
}), PartnerClientTagItemSchema = import_zod.z.object({
  account_id: import_zod.z.string().optional(),
  loginid: import_zod.z.string().optional(),
  is_tagged: import_zod.z.boolean().optional(),
  tagged: import_zod.z.boolean().optional(),
  is_affiliated: import_zod.z.boolean().optional(),
  affiliate_tag: import_zod.z.string().nullable().optional(),
  status: import_zod.z.string().nullable().optional()
}), PartnerClientTagsEnvelopeSchema = import_zod.z.object({
  data: import_zod.z.union([
    import_zod.z.array(PartnerClientTagItemSchema),
    import_zod.z.object({
      results: import_zod.z.array(PartnerClientTagItemSchema).optional(),
      accounts: import_zod.z.array(PartnerClientTagItemSchema).optional(),
      items: import_zod.z.array(PartnerClientTagItemSchema).optional()
    }).passthrough()
  ])
});
function parsePartnerClientTagsPayload(payload) {
  let endpoint = "POST /partners/client-tags/check", parsed = PartnerClientTagsEnvelopeSchema.safeParse(payload);
  if (!parsed.success) {
    for (let issue of parsed.error.issues)
      recordSchemaMismatch(endpoint, issue.path.join(".") || "data");
    return [];
  }
  return (Array.isArray(parsed.data.data) ? parsed.data.data : parsed.data.data.results || parsed.data.data.accounts || parsed.data.data.items || []).map((item) => {
    let accountId = (item.account_id || item.loginid || "").trim();
    if (!accountId) return null;
    let tagged = typeof item.is_tagged == "boolean" ? item.is_tagged : typeof item.tagged == "boolean" ? item.tagged : typeof item.is_affiliated == "boolean" ? item.is_affiliated : null;
    return {
      accountId,
      isTagged: tagged,
      rawStatus: item.status ?? item.affiliate_tag ?? null
    };
  }).filter((r) => r !== null);
}
var PartnerAnalyticsOverviewEnvelopeSchema = import_zod.z.object({
  data: import_zod.z.record(import_zod.z.string(), import_zod.z.unknown()),
  meta: import_zod.z.record(import_zod.z.string(), import_zod.z.unknown()).optional()
});

// src/server/deriv/statusRegistry.ts
var telemetry = {
  state: "DISCONNECTED",
  lastTickAt: null,
  lastError: null,
  lastExecutionError: null,
  lastExecutionErrorAt: null
};
function updateMarketFeedTelemetry(patch) {
  Object.assign(telemetry, patch);
}
function recordExecutionSocketResult(ok, errorMessage) {
  ok ? (telemetry.lastExecutionError = null, telemetry.lastExecutionErrorAt = null) : (telemetry.lastExecutionError = errorMessage || "Execution socket failure", telemetry.lastExecutionErrorAt = Date.now());
}
function getRealMarketFeedHealth() {
  return telemetry.state === "CONNECTED" ? telemetry.lastTickAt && Date.now() - telemetry.lastTickAt > 25e3 ? "DEGRADED" : "HEALTHY" : telemetry.state === "CONNECTING" || telemetry.state === "RECONNECTING" || telemetry.state === "ERROR" ? "DEGRADED" : "DISCONNECTED";
}
function getRealExecutionSocketHealth(connected, tokenValid) {
  return !connected || !tokenValid ? "DISCONNECTED" : telemetry.lastExecutionErrorAt && Date.now() - telemetry.lastExecutionErrorAt < 300 * 1e3 ? "DEGRADED" : "HEALTHY";
}

// src/server/deriv/oauth.ts
var DerivOAuthFlowError = class extends Error {
  constructor(code, correlationId, message) {
    super(message), this.name = "DerivOAuthFlowError", this.code = code, this.correlationId = correlationId;
  }
};
function normalizeDerivApiRoot(raw) {
  return (raw || "https://api.derivws.com").trim().replace(/\/+$/, "").replace(/\/trading\/v1\/options$/i, "");
}
function normalizeOrigin(raw) {
  if (!raw) return null;
  try {
    let parsed = new URL(raw.trim());
    return parsed.protocol !== "http:" && parsed.protocol !== "https:" ? null : parsed.origin;
  } catch {
    return null;
  }
}
function getDerivOAuthConfig(requestOrigin) {
  let clientId = (process.env.DERIV_CLIENT_ID || "").trim(), authUrl = "https://auth.deriv.com/oauth2/auth", tokenUrl = "https://auth.deriv.com/oauth2/token", apiRootUrl = normalizeDerivApiRoot(), apiBaseUrl = `${apiRootUrl}/trading/v1/options`, rawScopeEnv = process.env.DERIV_OAUTH_SCOPES?.trim() || void 0, resolvedScopes = resolveDerivOAuthScopes(rawScopeEnv, {
    allowApplicationRead: !1
  }), rawAffParam = (process.env.DERIV_AFFILIATE_PARAM || "").trim().toLowerCase(), affiliateParamName = rawAffParam === "t" || rawAffParam === "affiliate_token" || rawAffParam === "sidi" || rawAffParam === "ca" ? rawAffParam : void 0, affiliateToken = process.env.DERIV_AFFILIATE_PARAM_VALUE?.trim() || process.env.DERIV_AFFILIATE_TOKEN?.trim() || void 0, utmSource = process.env.DERIV_UTM_SOURCE?.trim() || void 0, utmMedium = process.env.DERIV_UTM_MEDIUM?.trim() || void 0, utmCampaign = process.env.DERIV_UTM_CAMPAIGN?.trim() || void 0, configuredRedirect = process.env.DERIV_REDIRECT_URI?.trim(), fallbackOrigin = normalizeOrigin(requestOrigin) || normalizeOrigin(process.env.APP_URL) || normalizeOrigin(process.env.NEXT_PUBLIC_SITE_URL) || "http://localhost:3000", redirectUri = configuredRedirect || `${fallbackOrigin}/api/auth/deriv/callback`;
  return {
    clientId,
    tokenEndpointAuthMethod: "none",
    authUrl,
    tokenUrl,
    apiRootUrl,
    apiBaseUrl,
    scopes: resolvedScopes.scopeString,
    scopeList: resolvedScopes.scopes,
    droppedLegacyScopes: resolvedScopes.droppedScopes,
    redirectUri,
    affiliateParamName,
    affiliateToken,
    utmSource,
    utmMedium,
    utmCampaign
  };
}
function isDerivOAuthConfigured() {
  return !!getDerivOAuthConfig().clientId;
}
function isAllowedRedirectUri(candidate) {
  try {
    let parsed = new URL(candidate);
    return parsed.protocol !== "http:" && parsed.protocol !== "https:" ? !1 : parsed.pathname.replace(/\/+$/, "") === "/api/auth/deriv/callback";
  } catch {
    return !1;
  }
}
function createPkcePair() {
  let codeVerifier = import_crypto3.default.randomBytes(48).toString("base64url"), codeChallenge = import_crypto3.default.createHash("sha256").update(codeVerifier).digest("base64url");
  return { codeVerifier, codeChallenge };
}
function sanitizeDestinationPath(raw, fallback = "/app") {
  if (!raw) return fallback;
  let trimmed = raw.trim();
  return trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.includes("://") ? trimmed : fallback;
}
function pickSinglePartnerParam(attribution, preferredKey) {
  if (!attribution) return null;
  if (preferredKey) {
    let chosenVal = attribution[preferredKey]?.trim();
    if (chosenVal) return [preferredKey, chosenVal];
    let anyVal = attribution.t?.trim() || attribution.affiliate_token?.trim() || attribution.sidi?.trim() || attribution.ca?.trim();
    if (anyVal) return [preferredKey, anyVal];
  }
  let order = ["t", "affiliate_token", "sidi", "ca"];
  for (let key of order) {
    let val = attribution[key]?.trim();
    if (val) return [key, val];
  }
  return null;
}
async function initiateDerivOAuthAsync(params) {
  let correlationId = generateId("oauth"), action = params.action === "signup" ? "signup" : "connect", cfg = getDerivOAuthConfig(params.origin);
  if (!cfg.clientId)
    return store.addOAuthAttempt({
      correlationId,
      userId: params.userId,
      action,
      stage: "FAILED",
      success: !1,
      errorCode: "DERIV_NOT_CONFIGURED",
      errorMessage: "DERIV_CLIENT_ID is not configured on the server.",
      redirectUri: cfg.redirectUri,
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    }), {
      configured: !1,
      correlationId,
      redirectUri: cfg.redirectUri,
      error: "DERIV_CLIENT_ID is not configured on the server."
    };
  if (!isAllowedRedirectUri(cfg.redirectUri))
    return store.addOAuthAttempt({
      correlationId,
      userId: params.userId,
      action,
      stage: "FAILED",
      success: !1,
      errorCode: "INVALID_REDIRECT_URI",
      errorMessage: "Configured redirect URI must point to /api/auth/deriv/callback.",
      redirectUri: cfg.redirectUri,
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    }), {
      configured: !0,
      correlationId,
      redirectUri: cfg.redirectUri,
      error: "Configured redirect URI must point to /api/auth/deriv/callback."
    };
  let state = import_crypto3.default.randomBytes(24).toString("base64url"), stateHash = sha256Hex(state), browserBindSecret = generateOpaqueToken(24), browserBindHash = sha256Hex(browserBindSecret), { codeVerifier, codeChallenge } = createPkcePair(), destination = sanitizeDestinationPath(
    params.destination,
    params.userId ? "/app/connections" : "/app"
  ), userAttr = params.userId ? store.getUserAttribution(params.userId)?.firstTouch : void 0, mergedAttribution = action === "signup" ? {
    affiliate_token: params.attribution?.affiliate_token || userAttr?.affiliate_token || cfg.affiliateToken,
    t: params.attribution?.t || userAttr?.t,
    sidi: params.attribution?.sidi || userAttr?.sidi,
    ca: params.attribution?.ca || userAttr?.ca,
    utm_source: params.attribution?.utm_source || userAttr?.utm_source || cfg.utmSource || "quantis",
    utm_medium: params.attribution?.utm_medium || userAttr?.utm_medium || cfg.utmMedium || "affiliate",
    utm_campaign: params.attribution?.utm_campaign || userAttr?.utm_campaign || cfg.utmCampaign
  } : void 0, now = Date.now(), txRecord = {
    stateHash,
    correlationId,
    codeVerifier,
    redirectUri: cfg.redirectUri,
    origin: normalizeOrigin(params.origin) || void 0,
    action,
    destination,
    userId: params.userId,
    browserBindHash,
    status: "PENDING",
    attribution: mergedAttribution,
    createdAt: now,
    expiresAt: now + 600 * 1e3
  };
  await store.saveOAuthTransactionAsync(txRecord);
  let singlePartner = action === "signup" ? pickSinglePartnerParam(mergedAttribution, cfg.affiliateParamName) : null;
  params.userId && action === "signup" && store.updateDerivPartnerReferral(
    params.userId,
    {
      initiatedAt: new Date(now).toISOString(),
      status: "INITIATED",
      affiliateTokenPresent: !!singlePartner,
      utmCampaign: mergedAttribution?.utm_campaign
    },
    { signupInitiatedOnQuantis: !0 }
  );
  let url = new URL(cfg.authUrl);
  return url.searchParams.set("response_type", "code"), url.searchParams.set("client_id", cfg.clientId), url.searchParams.set("redirect_uri", cfg.redirectUri), url.searchParams.set("code_challenge", codeChallenge), url.searchParams.set("code_challenge_method", "S256"), url.searchParams.set("state", state), url.searchParams.set("scope", cfg.scopes), action === "signup" && (url.searchParams.set("prompt", "registration"), singlePartner && url.searchParams.set(singlePartner[0], singlePartner[1]), mergedAttribution?.utm_source && url.searchParams.set("utm_source", mergedAttribution.utm_source), mergedAttribution?.utm_medium && url.searchParams.set("utm_medium", mergedAttribution.utm_medium), mergedAttribution?.utm_campaign && url.searchParams.set("utm_campaign", mergedAttribution.utm_campaign)), store.addOAuthAttempt({
    correlationId,
    userId: params.userId,
    action,
    stage: "INITIATED",
    success: !0,
    redirectUri: cfg.redirectUri,
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  }), {
    configured: !0,
    authorizationUrl: url.toString(),
    state,
    browserBindSecret,
    correlationId,
    redirectUri: cfg.redirectUri,
    scopes: cfg.scopes
  };
}
var MAX_CONCURRENT_DERIV_ACCOUNT_FETCHES = 5, activeDerivAccountFetches = 0, derivAccountFetchWaiters = [];
async function runWithDerivAccountConcurrencyCap(fn) {
  activeDerivAccountFetches >= MAX_CONCURRENT_DERIV_ACCOUNT_FETCHES && await new Promise((resolve) => derivAccountFetchWaiters.push(resolve)), activeDerivAccountFetches += 1;
  try {
    return await fn();
  } finally {
    activeDerivAccountFetches -= 1;
    let next = derivAccountFetchWaiters.shift();
    next && next();
  }
}
var DerivApiAuthError = class extends Error {
  constructor(status, message) {
    super(message), this.name = "DerivApiAuthError", this.status = status;
  }
};
async function fetchDerivAccountsFromApi(accessToken, apiBaseUrl, existingActiveLoginId) {
  return runWithDerivAccountConcurrencyCap(async () => {
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt++)
      try {
        let resp = await fetch(`${apiBaseUrl}/accounts`, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: "application/json"
          }
        });
        if (resp.status === 401 || resp.status === 403)
          throw new DerivApiAuthError(
            resp.status,
            `Deriv rejected OAuth token (${resp.status}); reauthorization required.`
          );
        if (resp.status === 429) {
          let retryAfterSec = Number(resp.headers.get("retry-after") || "0"), waitMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? Math.min(5e3, retryAfterSec * 1e3) : 1500 * (attempt + 1);
          if (lastError = new Error("Deriv API rate limit (429) temporarily reached while syncing accounts."), attempt === 0) {
            await new Promise((r) => setTimeout(r, waitMs));
            continue;
          }
          throw lastError;
        }
        if (!resp.ok) {
          let err = new Error(`Deriv account discovery failed (${resp.status}): ${resp.statusText}`);
          if (resp.status >= 500 && attempt === 0) {
            lastError = err, await new Promise((r) => setTimeout(r, 400));
            continue;
          }
          throw err;
        }
        let json = await resp.json();
        return parseDerivOptionsAccountsPayload(json, existingActiveLoginId).accounts;
      } catch (err) {
        if (err instanceof DerivApiAuthError) throw err;
        if (lastError = err instanceof Error ? err : new Error("Deriv account discovery network error."), attempt === 0 && !lastError.message.includes("(429)")) {
          await new Promise((r) => setTimeout(r, 400));
          continue;
        }
      }
    throw lastError || new Error("Deriv account discovery failed.");
  });
}
var oidcJwksCache = null;
async function verifyIdTokenClaims(idToken, authUrl, clientId) {
  if (!idToken || typeof idToken != "string")
    return { verified: !1, sub: null };
  let parts = idToken.split(".");
  if (parts.length !== 3)
    return { verified: !1, sub: null };
  let header, payload;
  try {
    header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")), payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return { verified: !1, sub: null };
  }
  let signatureVerified = !1;
  if (!process.env.VITEST)
    try {
      if (!oidcJwksCache || Date.now() - oidcJwksCache.fetchedAt > 36e5) {
        let wellKnownUrl = new URL("/.well-known/openid-configuration", authUrl).toString(), cfgResp = await fetch(wellKnownUrl, { signal: AbortSignal.timeout(2e3) });
        if (cfgResp.ok) {
          let cfgJson = await cfgResp.json();
          if (cfgJson.jwks_uri) {
            let jwksResp = await fetch(cfgJson.jwks_uri, { signal: AbortSignal.timeout(2e3) });
            if (jwksResp.ok) {
              let jwksJson = await jwksResp.json();
              Array.isArray(jwksJson.keys) && (oidcJwksCache = {
                keys: jwksJson.keys,
                issuer: cfgJson.issuer,
                fetchedAt: Date.now()
              });
            }
          }
        }
      }
      if (oidcJwksCache?.keys?.length) {
        let jwk = oidcJwksCache.keys.find((k) => !header.kid || k.kid === header.kid) || oidcJwksCache.keys[0];
        if (jwk) {
          let keyObj = import_crypto3.default.createPublicKey({ key: jwk, format: "jwk" }), signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, "utf8"), signature = Buffer.from(parts[2], "base64url"), alg = header.alg === "ES256" ? "sha256" : "RSA-SHA256";
          signatureVerified = import_crypto3.default.verify(alg, signingInput, keyObj, signature);
        }
      }
    } catch {
      signatureVerified = !1;
    }
  if (!signatureVerified)
    return { verified: !1, sub: null };
  let nowSec = Math.floor(Date.now() / 1e3);
  if (typeof payload.exp == "number" && payload.exp < nowSec - 30)
    return { verified: !1, sub: null };
  let aud = payload.aud;
  return !aud || aud === clientId || Array.isArray(aud) && aud.includes(clientId) ? { verified: !0, sub: typeof payload.sub == "string" && payload.sub.trim() ? payload.sub.trim() : null } : { verified: !1, sub: null };
}
function getDerivAdminLoginIdAllowList() {
  let combined = [
    process.env.ADMIN_DERIV_ACCOUNT_IDS || "",
    process.env.DERIV_ADMIN_LOGIN_IDS || ""
  ].join(",").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  return new Set(combined);
}
function isDerivUserAdmin(loginIds) {
  let allowList = getDerivAdminLoginIdAllowList();
  return allowList.size === 0 ? !1 : loginIds.some((id) => allowList.has(id.trim().toUpperCase()));
}
async function mintDerivOtpWebSocketUrl(params) {
  let cfg = getDerivOAuthConfig(params.origin);
  if (!cfg.clientId)
    throw new Error("DERIV_CLIENT_ID is missing.");
  let resp = await fetch(`${cfg.apiBaseUrl}/accounts/${encodeURIComponent(params.accountLoginId)}/otp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify({})
  });
  if (resp.status === 401 || resp.status === 403)
    throw new DerivApiAuthError(resp.status, `Deriv OTP mint unauthorized (${resp.status}).`);
  if (!resp.ok) {
    let errText = await resp.text().catch(() => "");
    throw new Error(`Failed to mint Deriv OTP WebSocket URL (${resp.status}): ${errText}`);
  }
  let payload = await resp.json();
  if (!payload?.data?.url)
    throw new Error("Deriv OTP endpoint did not return a WebSocket URL.");
  return payload.data.url;
}
async function exchangeDerivAuthorizationCode(params) {
  if (!params.state || !params.code) {
    let cid = generateId("oauth");
    throw new DerivOAuthFlowError(
      "MISSING_PARAMS",
      cid,
      "Missing Deriv authorization code or state parameter."
    );
  }
  let stateHash = sha256Hex(params.state), claim = await store.claimOAuthTransactionAsync(stateHash);
  if (claim.outcome === "NOT_FOUND") {
    let cid = generateId("oauth");
    throw store.addOAuthAttempt({
      correlationId: cid,
      userId: params.fallbackUserId,
      action: "connect",
      stage: "FAILED",
      success: !1,
      errorCode: "INVALID_OR_EXPIRED_STATE",
      errorMessage: "OAuth state hash not found.",
      redirectUri: params.origin,
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    }), new DerivOAuthFlowError(
      "INVALID_OR_EXPIRED_STATE",
      cid,
      "OAuth state token is invalid or expired. Please restart sign-in."
    );
  }
  if (claim.outcome === "EXPIRED")
    throw store.addOAuthAttempt({
      correlationId: claim.tx.correlationId,
      userId: claim.tx.userId || params.fallbackUserId,
      action: claim.tx.action,
      stage: "FAILED",
      success: !1,
      errorCode: "STATE_EXPIRED",
      errorMessage: "OAuth transaction exceeded the 10-minute TTL.",
      redirectUri: claim.tx.redirectUri,
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    }), new DerivOAuthFlowError(
      "STATE_EXPIRED",
      claim.tx.correlationId,
      "Sign-in session timed out before completion. Please try again."
    );
  if (claim.outcome === "ALREADY_SUCCESS") {
    let tx2 = claim.tx, withinReplayWindow = !!tx2.completedAt && Date.now() - (tx2.completedAt || 0) <= 120 * 1e3, sessionMatches = !!params.existingSessionId && !!tx2.sessionId && timingSafeEqualStrings(params.existingSessionId, tx2.sessionId);
    if (withinReplayWindow && sessionMatches && params.existingSessionId) {
      let validSession = await store.validateSessionAsync(params.existingSessionId);
      if (validSession) {
        await hydrateUserFromPrisma(validSession.userId);
        let existingUser = store.findUserById(validSession.userId);
        if (existingUser)
          return {
            idempotentReplay: !0,
            userId: existingUser.id,
            user: existingUser,
            session: validSession,
            rawSessionToken: params.existingRawSessionToken,
            isNewUser: !1,
            action: tx2.action,
            destination: tx2.destination,
            correlationId: tx2.correlationId,
            origin: tx2.origin,
            connection: getSafeDerivConnection(existingUser.id, params.origin)
          };
      }
    }
    throw store.addOAuthAttempt({
      correlationId: tx2.correlationId,
      userId: tx2.userId || params.fallbackUserId,
      action: tx2.action,
      stage: "FAILED",
      success: !1,
      errorCode: "REPLAY_BLOCKED",
      errorMessage: "OAuth state parameter was already consumed.",
      redirectUri: tx2.redirectUri,
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    }), new DerivOAuthFlowError(
      "REPLAY_BLOCKED",
      tx2.correlationId,
      "This authorization callback was already used."
    );
  }
  if (claim.outcome === "REPLAY_BLOCKED")
    throw store.addOAuthAttempt({
      correlationId: claim.tx.correlationId,
      userId: claim.tx.userId || params.fallbackUserId,
      action: claim.tx.action,
      stage: "FAILED",
      success: !1,
      errorCode: "REPLAY_BLOCKED",
      errorMessage: "OAuth state parameter was already consumed or invalidated.",
      redirectUri: claim.tx.redirectUri,
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    }), new DerivOAuthFlowError(
      "REPLAY_BLOCKED",
      claim.tx.correlationId,
      "OAuth authorization state was already used or cancelled."
    );
  let tx = claim.tx, presentedBindHash = params.browserBindSecret ? sha256Hex(params.browserBindSecret) : null;
  if (!tx.browserBindHash || !presentedBindHash || !timingSafeEqualStrings(presentedBindHash, tx.browserBindHash))
    throw await store.completeOAuthTransactionAsync(stateHash, { status: "FAILED" }), store.addOAuthAttempt({
      correlationId: tx.correlationId,
      userId: tx.userId || params.fallbackUserId,
      action: tx.action,
      stage: "FAILED",
      success: !1,
      errorCode: "BROWSER_BIND_MISMATCH",
      errorMessage: "Browser session binding cookie missing or mismatched.",
      redirectUri: tx.redirectUri,
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    }), new DerivOAuthFlowError(
      "BROWSER_BIND_MISMATCH",
      tx.correlationId,
      "Browser verification failed. Ensure cookies are enabled and start login from the same browser tab."
    );
  let cfg = getDerivOAuthConfig(params.origin);
  if (!cfg.clientId)
    throw await store.completeOAuthTransactionAsync(stateHash, { status: "FAILED" }), new DerivOAuthFlowError("DERIV_NOT_CONFIGURED", tx.correlationId, "DERIV_CLIENT_ID is missing.");
  let form = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: cfg.clientId,
    code: params.code,
    redirect_uri: tx.redirectUri,
    code_verifier: tx.codeVerifier
  }), tokenResp = await fetch(cfg.tokenUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json"
    },
    body: form.toString()
  });
  if (!tokenResp.ok) {
    let rawDetail = await tokenResp.text().catch(() => ""), safeMessage = `Deriv token exchange failed (${tokenResp.status}).`;
    try {
      let parsed = JSON.parse(rawDetail);
      (parsed.error_description || parsed.error) && (safeMessage = `Deriv OAuth rejected authorization (${parsed.error || tokenResp.status}): ${parsed.error_description || "Verify client_id, PKCE verifier, and registered redirect_uri."}`);
    } catch {
      rawDetail && (safeMessage = `Deriv OAuth token exchange failed (${tokenResp.status}).`);
    }
    throw await store.completeOAuthTransactionAsync(stateHash, { status: "FAILED" }), store.addOAuthAttempt({
      correlationId: tx.correlationId,
      userId: tx.userId || params.fallbackUserId,
      action: tx.action,
      stage: "FAILED",
      success: !1,
      errorCode: `TOKEN_EXCHANGE_${tokenResp.status}`,
      errorMessage: safeMessage,
      redirectUri: tx.redirectUri,
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    }), (tx.userId || params.fallbackUserId) && store.updateDerivStatus(tx.userId || params.fallbackUserId, "FAILED", safeMessage, tx.correlationId), new DerivOAuthFlowError("TOKEN_EXCHANGE_FAILED", tx.correlationId, safeMessage);
  }
  let tokenJson = await tokenResp.json();
  if (!tokenJson.access_token)
    throw await store.completeOAuthTransactionAsync(stateHash, { status: "FAILED" }), store.addOAuthAttempt({
      correlationId: tx.correlationId,
      userId: tx.userId || params.fallbackUserId,
      action: tx.action,
      stage: "FAILED",
      success: !1,
      errorCode: "MISSING_ACCESS_TOKEN",
      errorMessage: "Token response omitted access_token.",
      redirectUri: tx.redirectUri,
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    }), new DerivOAuthFlowError(
      "MISSING_ACCESS_TOKEN",
      tx.correlationId,
      "Deriv OAuth token response omitted access_token."
    );
  let idClaims = await verifyIdTokenClaims(tokenJson.id_token, cfg.authUrl, cfg.clientId);
  logger.info("Deriv OAuth token exchange response flags", {
    correlationId: tx.correlationId,
    hasIdToken: !!tokenJson.id_token,
    hasSub: !!idClaims.sub,
    hasExpiresIn: typeof tokenJson.expires_in == "number" && Number.isFinite(tokenJson.expires_in),
    hasRefreshToken: !!tokenJson.refresh_token
  });
  let accounts;
  try {
    accounts = await fetchDerivAccountsFromApi(tokenJson.access_token, cfg.apiBaseUrl);
  } catch (err) {
    let msg = err instanceof Error ? err.message : "Account discovery failed.";
    throw await store.completeOAuthTransactionAsync(stateHash, { status: "FAILED" }), store.addOAuthAttempt({
      correlationId: tx.correlationId,
      userId: tx.userId || params.fallbackUserId,
      action: tx.action,
      stage: "FAILED",
      success: !1,
      errorCode: "ACCOUNT_DISCOVERY_FAILED",
      errorMessage: msg,
      redirectUri: tx.redirectUri,
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    }), new DerivOAuthFlowError("ACCOUNT_DISCOVERY_FAILED", tx.correlationId, msg);
  }
  if (accounts.length === 0)
    throw await store.completeOAuthTransactionAsync(stateHash, { status: "FAILED" }), store.addOAuthAttempt({
      correlationId: tx.correlationId,
      userId: tx.userId || params.fallbackUserId,
      action: tx.action,
      stage: "FAILED",
      success: !1,
      errorCode: "ZERO_ACCOUNTS",
      errorMessage: "Deriv returned zero options trading accounts.",
      redirectUri: tx.redirectUri,
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    }), new DerivOAuthFlowError(
      "ZERO_ACCOUNTS",
      tx.correlationId,
      "Deriv returned zero options trading accounts for this authorization."
    );
  let allLoginIds = accounts.map((a) => a.loginId), adminMatched = isDerivUserAdmin(allLoginIds), matchedByAccountsLocal = store.findAllUserIdsByDerivAccounts(allLoginIds), matchedByAccountsPrisma = await findAllUserIdsByDerivAccountsInPrisma(allLoginIds), matchedAccountOwners = Array.from(
    /* @__PURE__ */ new Set([...matchedByAccountsLocal, ...matchedByAccountsPrisma])
  );
  if (matchedAccountOwners.length > 1)
    throw await store.completeOAuthTransactionAsync(stateHash, { status: "FAILED" }), store.addOAuthAttempt({
      correlationId: tx.correlationId,
      userId: tx.userId || params.fallbackUserId,
      action: tx.action,
      stage: "FAILED",
      success: !1,
      errorCode: "ACCOUNT_OWNERSHIP_CONFLICT",
      errorMessage: "Deriv accounts returned from OAuth map to multiple Quantis profiles.",
      redirectUri: tx.redirectUri,
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    }), new DerivOAuthFlowError(
      "ACCOUNT_OWNERSHIP_CONFLICT",
      tx.correlationId,
      "Deriv trading accounts are linked across multiple Quantis accounts. Contact support to resolve ownership."
    );
  let initiatedUserId = tx.userId || params.fallbackUserId;
  if (initiatedUserId && matchedAccountOwners.length === 1 && matchedAccountOwners[0] !== initiatedUserId)
    throw await store.completeOAuthTransactionAsync(stateHash, { status: "FAILED" }), store.addOAuthAttempt({
      correlationId: tx.correlationId,
      userId: initiatedUserId,
      action: tx.action,
      stage: "FAILED",
      success: !1,
      errorCode: "ACCOUNT_OWNERSHIP_CONFLICT",
      errorMessage: "Returned Deriv accounts are already linked to another Quantis profile.",
      redirectUri: tx.redirectUri,
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    }), new DerivOAuthFlowError(
      "ACCOUNT_OWNERSHIP_CONFLICT",
      tx.correlationId,
      "These Deriv trading accounts belong to another Quantis user."
    );
  let matchedBySubUser = idClaims.sub ? await store.findUserByDerivSubAsync(idClaims.sub) : void 0;
  if (matchedBySubUser && (initiatedUserId && matchedBySubUser.id !== initiatedUserId || matchedAccountOwners.length === 1 && matchedAccountOwners[0] !== matchedBySubUser.id))
    throw await store.completeOAuthTransactionAsync(stateHash, { status: "FAILED" }), new DerivOAuthFlowError(
      "ACCOUNT_OWNERSHIP_CONFLICT",
      tx.correlationId,
      "Deriv identity conflict detected across Quantis profiles."
    );
  let targetUserId = initiatedUserId || matchedBySubUser?.id || matchedAccountOwners[0], user = targetUserId ? store.findUserById(targetUserId) : void 0;
  !user && targetUserId && (await hydrateUserFromPrisma(targetUserId), user = store.findUserById(targetUserId));
  let isNewUser = !1, previousActiveLoginId = user ? store.getDerivConnection(user.id)?.activeLoginId : void 0, sortedAccounts = [...accounts].sort((a, b) => a.accountType === "real" && b.accountType !== "real" ? -1 : b.accountType === "real" && a.accountType !== "real" ? 1 : a.status === "ACTIVE" && b.status !== "ACTIVE" ? -1 : b.status === "ACTIVE" && a.status !== "ACTIVE" ? 1 : 0), preferred = (previousActiveLoginId ? sortedAccounts.find((a) => a.loginId === previousActiveLoginId && a.status !== "DISABLED") : void 0) || sortedAccounts.find((a) => a.accountType === "real" && a.status === "ACTIVE") || sortedAccounts.find((a) => a.accountType === "real") || sortedAccounts.find((a) => a.accountType === "demo" && a.status === "ACTIVE") || sortedAccounts[0], mappedAccounts = sortedAccounts.map((a) => ({
    ...a,
    isActive: a.loginId === preferred.loginId
  }));
  if (user) {
    targetUserId = user.id;
    let cleanedExistingName = sanitizeStoredUserText(user.fullName, "fullName"), cleanedExistingEmail = sanitizeStoredUserText(user.email, "email"), cleanedExistingCountry = sanitizeStoredUserText(user.country, "country"), nextRole = adminMatched && user.role === "USER" ? "SUPER_ADMIN" : user.role;
    user = await store.upsertUserAsync({
      ...user,
      derivSub: user.derivSub || idClaims.sub || null,
      email: cleanedExistingEmail,
      fullName: cleanedExistingName,
      country: cleanedExistingCountry,
      role: nextRole,
      lastLoginAt: (/* @__PURE__ */ new Date()).toISOString(),
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    });
  } else {
    isNewUser = !0;
    let now = (/* @__PURE__ */ new Date()).toISOString(), newId = generateId("usr"), role = adminMatched ? "SUPER_ADMIN" : "USER";
    user = await store.upsertUserAsync({
      id: newId,
      derivSub: idClaims.sub ?? null,
      email: null,
      fullName: null,
      role,
      status: "ACTIVE",
      country: null,
      createdAt: now,
      updatedAt: now,
      lastLoginAt: now
    }), targetUserId = user.id, store.ensureUserAttribution(targetUserId, tx.attribution), store.addAuditLog({
      userId: targetUserId,
      actorId: targetUserId,
      action: "USER_REGISTERED_DERIV_OAUTH",
      resourceType: "user",
      resourceId: targetUserId,
      metadata: { primaryDerivLoginId: preferred.loginId, action: tx.action }
    });
  }
  let expiresInSeconds = typeof tokenJson.expires_in == "number" && Number.isFinite(tokenJson.expires_in) && tokenJson.expires_in > 0 ? tokenJson.expires_in : null, expiresAt = expiresInSeconds ? new Date(Date.now() + expiresInSeconds * 1e3).toISOString() : null, scopes = tokenJson.scope ? resolveDerivOAuthScopes(tokenJson.scope, { allowApplicationRead: !1 }).scopes : cfg.scopeList;
  store.setDerivConnection({
    userId: targetUserId,
    primaryLoginId: mappedAccounts[0].loginId,
    activeLoginId: preferred.loginId,
    accessToken: tokenJson.access_token,
    refreshToken: null,
    scopes,
    status: "CONNECTED",
    expiresAt,
    lastSyncedAt: (/* @__PURE__ */ new Date()).toISOString(),
    lastError: null,
    lastCorrelationId: tx.correlationId,
    redirectUri: tx.redirectUri,
    accounts: mappedAccounts
  }), await syncDerivToPrisma(targetUserId), params.existingSessionId && await store.revokeSessionAsync(params.existingSessionId);
  let nowMs = Date.now(), maxSessionTtlMs = 1440 * 60 * 1e3, sessionTtlMs = expiresInSeconds ? Math.min(maxSessionTtlMs, Math.max(6e4, expiresInSeconds * 1e3)) : 720 * 60 * 1e3, rawSessionToken = generateOpaqueToken(32), sidHash = sha256Hex(rawSessionToken), session = {
    id: sidHash,
    userId: targetUserId,
    csrfToken: generateOpaqueToken(24),
    createdAt: new Date(nowMs).toISOString(),
    lastSeenAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + sessionTtlMs).toISOString(),
    ipHash: params.ipHash ?? null,
    userAgentHash: params.userAgentHash ?? null,
    revokedAt: null
  };
  return await store.createSessionAsync(session), await store.completeOAuthTransactionAsync(stateHash, {
    status: "SUCCESS",
    sessionId: sidHash,
    userId: targetUserId
  }), tx.action === "signup" && store.updateDerivPartnerReferral(
    targetUserId,
    {
      initiatedAt: new Date(tx.createdAt).toISOString(),
      completedAt: (/* @__PURE__ */ new Date()).toISOString(),
      loginId: preferred.loginId,
      status: "CONNECTED",
      affiliateTokenPresent: !!pickSinglePartnerParam(tx.attribution, cfg.affiliateParamName),
      utmCampaign: tx.attribution?.utm_campaign
    },
    { signupInitiatedOnQuantis: !0 }
  ), store.addOAuthAttempt({
    correlationId: tx.correlationId,
    userId: targetUserId,
    action: tx.action,
    stage: "COMPLETED",
    success: !0,
    redirectUri: tx.redirectUri,
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  }), store.addAuditLog({
    userId: targetUserId,
    actorId: targetUserId,
    action: "DERIV_OAUTH_CONNECTED",
    resourceType: "deriv_connection",
    resourceId: preferred.loginId,
    metadata: {
      accountCount: mappedAccounts.length,
      activeAccountType: preferred.accountType,
      correlationId: tx.correlationId,
      action: tx.action,
      isNewUser
    }
  }), {
    idempotentReplay: !1,
    userId: targetUserId,
    user,
    session,
    rawSessionToken,
    isNewUser,
    action: tx.action,
    destination: tx.destination,
    correlationId: tx.correlationId,
    origin: tx.origin,
    connection: getSafeDerivConnection(targetUserId, params.origin)
  };
}
var lastDerivPrismaSyncAt = /* @__PURE__ */ new Map();
async function syncDerivToPrisma(userId) {
  let prisma = getPrismaClient();
  if (prisma)
    try {
      let user = store.findUserById(userId), conn = store.getDerivConnection(userId);
      if (!user || !conn) return;
      await syncUserToPrisma(user);
      let activeLoginIds = conn.accounts.map((a) => a.loginId);
      await prisma.$transaction(async (trx) => {
        await trx.derivConnection.upsert({
          where: {
            userId_primaryLoginId: {
              userId: user.id,
              primaryLoginId: conn.primaryLoginId
            }
          },
          create: {
            userId: user.id,
            primaryLoginId: conn.primaryLoginId,
            activeLoginId: conn.activeLoginId,
            encryptedToken: conn.encryptedAccessToken,
            encryptedRefresh: conn.encryptedRefreshToken ?? null,
            scopes: conn.scopes,
            status: conn.status,
            expiresAt: conn.expiresAt ? new Date(conn.expiresAt) : null,
            lastSyncedAt: new Date(conn.lastSyncedAt),
            lastError: conn.lastError ?? null,
            lastCorrelationId: conn.lastCorrelationId ?? null,
            redirectUri: conn.redirectUri ?? null
          },
          update: {
            activeLoginId: conn.activeLoginId,
            encryptedToken: conn.encryptedAccessToken,
            ...conn.encryptedRefreshToken !== void 0 ? { encryptedRefresh: conn.encryptedRefreshToken } : {},
            scopes: conn.scopes,
            status: conn.status,
            expiresAt: conn.expiresAt ? new Date(conn.expiresAt) : null,
            lastSyncedAt: new Date(conn.lastSyncedAt),
            lastError: conn.lastError ?? null,
            lastCorrelationId: conn.lastCorrelationId ?? null,
            redirectUri: conn.redirectUri ?? null
          }
        }), await trx.derivConnection.deleteMany({
          where: {
            userId: user.id,
            primaryLoginId: { not: conn.primaryLoginId }
          }
        }), activeLoginIds.length === 0 ? await trx.derivAccount.deleteMany({
          where: { userId: user.id }
        }) : await trx.derivAccount.deleteMany({
          where: {
            userId: user.id,
            loginId: { notIn: activeLoginIds }
          }
        });
        for (let acc of conn.accounts)
          await trx.derivAccount.upsert({
            where: {
              userId_loginId: {
                userId: user.id,
                loginId: acc.loginId
              }
            },
            create: {
              userId: user.id,
              loginId: acc.loginId,
              accountType: acc.accountType,
              currency: acc.currency,
              balance: acc.balance,
              isActive: acc.isActive,
              status: acc.status,
              landingCompany: acc.landingCompany,
              lastSyncedAt: acc.lastSyncedAt ? new Date(acc.lastSyncedAt) : /* @__PURE__ */ new Date()
            },
            update: {
              accountType: acc.accountType,
              currency: acc.currency,
              balance: acc.balance,
              isActive: acc.isActive,
              status: acc.status,
              landingCompany: acc.landingCompany,
              lastSyncedAt: acc.lastSyncedAt ? new Date(acc.lastSyncedAt) : /* @__PURE__ */ new Date()
            }
          });
      }), lastDerivPrismaSyncAt.set(userId, Date.now());
      let attr = store.getUserAttribution(userId);
      attr && await saveAttributionToPrisma(attr);
    } catch (err) {
      reportPrismaError("Failed to sync Deriv connection to Prisma", err, { userId });
    }
}
async function hydrateUserFromPrisma(userId) {
  if (!userId) return !1;
  if (store.findUserById(userId) && store.getDerivConnection(userId)) return !0;
  let hydratedWorkspace = await store.hydrateWorkspaceFromPrisma(userId), prisma = getPrismaClient();
  if (!prisma) return hydratedWorkspace;
  try {
    let profile = await prisma.profile.findUnique({
      where: { id: userId },
      include: {
        derivConnections: {
          orderBy: { lastSyncedAt: "desc" },
          take: 1
        },
        derivAccounts: !0
      }
    });
    if (!profile || profile.status === "DELETED") return !1;
    let latestConn = profile.derivConnections[0], mappedAccounts = profile.derivAccounts.map((acc) => ({
      loginId: acc.loginId,
      accountType: acc.accountType === "real" || acc.accountType === "demo" ? acc.accountType : null,
      currency: acc.currency ?? null,
      balance: acc.balance !== null && acc.balance !== void 0 ? Number(acc.balance) : null,
      landingCompany: acc.landingCompany ?? null,
      status: acc.status === "ACTIVE" || acc.status === "INACTIVE" || acc.status === "DISABLED" ? acc.status : null,
      isActive: acc.isActive,
      lastSyncedAt: acc.lastSyncedAt?.toISOString() || latestConn?.lastSyncedAt?.toISOString() || (/* @__PURE__ */ new Date()).toISOString()
    })), activeAccount = mappedAccounts.find((a) => a.isActive) || mappedAccounts[0];
    return store.upsertUser({
      id: profile.id,
      derivSub: profile.derivSub ?? null,
      email: sanitizeStoredUserText(profile.email, "email"),
      fullName: sanitizeStoredUserText(profile.fullName, "fullName"),
      role: profile.role,
      status: profile.status,
      country: sanitizeStoredUserText(profile.country, "country"),
      createdAt: profile.createdAt.toISOString(),
      updatedAt: profile.updatedAt.toISOString(),
      lastLoginAt: profile.lastLoginAt?.toISOString()
    }), latestConn && store.hydrateDerivConnection({
      userId: profile.id,
      primaryLoginId: latestConn.primaryLoginId,
      activeLoginId: latestConn.activeLoginId || activeAccount?.loginId || latestConn.primaryLoginId,
      encryptedAccessToken: latestConn.encryptedToken,
      encryptedRefreshToken: latestConn.encryptedRefresh ?? null,
      scopes: latestConn.scopes,
      status: latestConn.status,
      expiresAt: latestConn.expiresAt ? latestConn.expiresAt.toISOString() : null,
      lastSyncedAt: latestConn.lastSyncedAt ? latestConn.lastSyncedAt.toISOString() : (/* @__PURE__ */ new Date()).toISOString(),
      lastError: latestConn.lastError ?? null,
      lastCorrelationId: latestConn.lastCorrelationId ?? null,
      redirectUri: latestConn.redirectUri ?? void 0,
      accounts: mappedAccounts
    }), !0;
  } catch (err) {
    return reportPrismaError("Failed to hydrate user from Prisma", err, { userId }), hydratedWorkspace;
  }
}
async function deleteDerivFromPrisma(userId) {
  let prisma = getPrismaClient();
  if (prisma)
    try {
      await prisma.derivAccount.deleteMany({ where: { userId } }), await prisma.derivConnection.deleteMany({ where: { userId } });
    } catch (err) {
      reportPrismaError("Failed to delete Deriv connection from Prisma", err, { userId });
    }
}
async function ensureValidDerivAccessToken(userId) {
  let conn = store.getDerivConnection(userId);
  if (!conn || !conn.accessToken)
    throw new Error("No Deriv connection found for this account.");
  if (conn.status === "REQUIRES_REAUTHORIZATION" || conn.status === "EXPIRED" || conn.status === "DISCONNECTED")
    throw new DerivApiAuthError(401, "Deriv OAuth authorization expired. Please reconnect Deriv.");
  let expMs = conn.expiresAt ? new Date(conn.expiresAt).getTime() : null;
  if (expMs !== null && Date.now() >= expMs)
    throw handleDerivTokenExpired(userId, "Deriv OAuth token expired; reconnect Deriv to continue."), new DerivApiAuthError(401, "Deriv OAuth token expired. Please reconnect Deriv.");
  return conn.accessToken;
}
function handleDerivTokenExpired(userId, reason = "Deriv OAuth authorization expired; reconnect via Deriv to continue.") {
  store.updateDerivStatus(userId, "REQUIRES_REAUTHORIZATION", reason), pauseUserBotsForReauth(userId, "Deriv authorization expired; reconnect to resume automation."), syncDerivToPrisma(userId), store.addNotification(
    userId,
    "TOKEN_EXPIRY",
    "Deriv Reauthorization Required",
    "Your Deriv authorization expired or was revoked. Reconnect via Deriv to resume trading and wallet updates."
  );
}
function pauseUserBotsForReauth(userId, reason) {
  let bots = store.listBots(userId);
  for (let bot of bots)
    (bot.state === "RUNNING" || bot.state === "READY") && store.saveBot({
      ...bot,
      state: "REQUIRES_REAUTHORIZATION",
      haltReason: reason,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    });
}
function getSafeDerivConnection(userId, requestOrigin) {
  let cfg = getDerivOAuthConfig(requestOrigin), conn = store.getDerivConnection(userId), marketFeedHealth = getRealMarketFeedHealth();
  if (!conn)
    return {
      connected: !1,
      status: "DISCONNECTED",
      scopes: [],
      accounts: [],
      redirectUri: cfg.redirectUri,
      subsystems: {
        oauth: "DISCONNECTED",
        accountDiscovery: "DISCONNECTED",
        executionSocket: "DISCONNECTED",
        marketFeed: marketFeedHealth
      }
    };
  let active = conn.accounts.find((a) => a.loginId === conn.activeLoginId) || conn.accounts[0], isExpired = conn.expiresAt ? Date.now() >= new Date(conn.expiresAt).getTime() : !1, effectiveStatus = conn.status;
  isExpired && conn.status === "CONNECTED" && (effectiveStatus = "REQUIRES_REAUTHORIZATION");
  let connected = effectiveStatus === "CONNECTED", oauthSubsystem = connected ? "HEALTHY" : effectiveStatus === "EXPIRED" || effectiveStatus === "REQUIRES_REAUTHORIZATION" || effectiveStatus === "RECONNECT_REQUIRED" ? "ACTION_REQUIRED" : effectiveStatus === "FAILED" ? "DEGRADED" : "DISCONNECTED";
  return {
    connected,
    status: effectiveStatus,
    primaryLoginId: conn.primaryLoginId,
    activeLoginId: active?.loginId || conn.activeLoginId,
    accountType: active?.accountType ?? null,
    currency: active?.currency ?? null,
    balance: active?.balance ?? null,
    balanceAsOf: active?.lastSyncedAt || conn.lastSyncedAt || null,
    scopes: conn.scopes,
    accounts: conn.accounts,
    lastSyncedAt: conn.lastSyncedAt,
    expiresAt: conn.expiresAt,
    lastError: conn.lastError ?? null,
    lastCorrelationId: conn.lastCorrelationId ?? null,
    redirectUri: conn.redirectUri || cfg.redirectUri,
    subsystems: {
      oauth: oauthSubsystem,
      accountDiscovery: connected && conn.accounts.length > 0 ? "HEALTHY" : connected ? "DEGRADED" : "DISCONNECTED",
      executionSocket: getRealExecutionSocketHealth(
        connected,
        !isExpired && !!conn.accessToken
      ),
      marketFeed: marketFeedHealth
    }
  };
}
var inFlightAccountSyncs = /* @__PURE__ */ new Map();
function didDerivAccountsOrStatusChange(prevAccounts, nextAccounts, prevActive, nextActive, prevStatus) {
  if (prevStatus !== "CONNECTED" || prevActive !== nextActive || prevAccounts.length !== nextAccounts.length) return !0;
  let prevById = new Map(prevAccounts.map((a) => [a.loginId, a]));
  for (let nextAcc of nextAccounts) {
    let prevAcc = prevById.get(nextAcc.loginId);
    if (!prevAcc || prevAcc.accountType !== nextAcc.accountType || prevAcc.currency !== nextAcc.currency || prevAcc.balance !== nextAcc.balance || prevAcc.status !== nextAcc.status || !!prevAcc.isActive != !!nextAcc.isActive)
      return !0;
  }
  return !1;
}
async function syncDerivConnectionAccounts(userId) {
  let pending = inFlightAccountSyncs.get(userId);
  if (pending) return pending;
  let flight = (async () => {
    let conn = store.getDerivConnection(userId);
    if (!conn || !conn.accessToken)
      throw new Error("No Deriv connection found for this account.");
    let cfg = getDerivOAuthConfig();
    if (!cfg.clientId)
      throw new Error("DERIV_CLIENT_ID is not configured on the server.");
    let validAccessToken = await ensureValidDerivAccessToken(userId);
    try {
      let freshAccounts = await fetchDerivAccountsFromApi(
        validAccessToken,
        cfg.apiBaseUrl,
        conn.activeLoginId
      );
      if (freshAccounts.length > 0) {
        let sortedFresh = [...freshAccounts].sort((a, b) => a.accountType === "real" && b.accountType !== "real" ? -1 : b.accountType === "real" && a.accountType !== "real" ? 1 : 0), preferredReal = sortedFresh.find((a) => a.accountType === "real" && a.status === "ACTIVE") || sortedFresh.find((a) => a.accountType === "real") || sortedFresh[0], latestConn = store.getDerivConnection(userId) || conn, nextActive = latestConn.activeLoginId && sortedFresh.some((a) => a.loginId === latestConn.activeLoginId) ? latestConn.activeLoginId : preferredReal.loginId, mapped = sortedFresh.map((a) => ({ ...a, isActive: a.loginId === nextActive })), changed = didDerivAccountsOrStatusChange(
          latestConn.accounts,
          mapped,
          latestConn.activeLoginId,
          nextActive,
          latestConn.status
        );
        store.updateDerivAccounts(userId, mapped, nextActive), store.updateDerivStatus(userId, "CONNECTED", null);
        let lastDbSync = lastDerivPrismaSyncAt.get(userId) ?? 0;
        (changed || Date.now() - lastDbSync >= 6e4) && await syncDerivToPrisma(userId);
      }
    } catch (err) {
      throw err instanceof DerivApiAuthError || err instanceof Error && (err.message.includes("401") || err.message.includes("403")) ? handleDerivTokenExpired(userId, "Deriv token rejected or expired; reconnect to resume.") : err instanceof Error && err.message.includes("(429)") || store.updateDerivStatus(userId, conn.status, err instanceof Error ? err.message : "Sync failed"), err;
    }
    return getSafeDerivConnection(userId);
  })().finally(() => {
    inFlightAccountSyncs.delete(userId);
  });
  return inFlightAccountSyncs.set(userId, flight), flight;
}
function switchDerivActiveAccount(userId, targetLoginId) {
  let conn = store.getDerivConnection(userId);
  if (!conn || conn.status !== "CONNECTED")
    throw new Error("Deriv account is not connected.");
  let exists = conn.accounts.find((a) => a.loginId === targetLoginId);
  if (!exists)
    throw new Error("Target Deriv login ID does not belong to this connection.");
  let updatedAccounts = conn.accounts.map((a) => ({
    ...a,
    isActive: a.loginId === targetLoginId
  }));
  return store.updateDerivAccounts(userId, updatedAccounts, targetLoginId), syncDerivToPrisma(userId).catch(() => {
  }), store.addAuditLog({
    userId,
    actorId: userId,
    action: "DERIV_ACCOUNT_SWITCHED",
    resourceType: "deriv_connection",
    resourceId: targetLoginId,
    metadata: { accountType: exists.accountType, currency: exists.currency }
  }), getSafeDerivConnection(userId);
}
function disconnectDerivConnection(userId) {
  let conn = store.getDerivConnection(userId);
  conn && (store.removeDerivConnection(userId), pauseUserBotsForReauth(userId, "Deriv connection disconnected by user."), store.addNotification(
    userId,
    "ACCOUNT_DISCONNECTION",
    "Deriv Disconnected",
    "Your Deriv account connection was removed. Active automation has been paused safely."
  ), store.addAuditLog({
    userId,
    actorId: userId,
    action: "DERIV_DISCONNECTED",
    resourceType: "deriv_connection",
    resourceId: conn.primaryLoginId
  }));
}

// src/server/deriv/balanceCache.ts
var balanceCache = /* @__PURE__ */ new Map(), inFlightBalanceFetches = /* @__PURE__ */ new Map();
function getCachedDerivBalance(userId) {
  let entry = balanceCache.get(userId);
  return entry ? Date.now() - entry.fetchedAt >= 1e4 ? (balanceCache.delete(userId), null) : entry : null;
}
function setCachedDerivBalance(userId, payload) {
  let entry = { ...payload, fetchedAt: Date.now() };
  return balanceCache.set(userId, entry), entry;
}
async function getOrFetchDerivBalance(userId, fetcher) {
  let cached = getCachedDerivBalance(userId);
  if (cached)
    return { payload: cached, cached: !0 };
  let existingFlight = inFlightBalanceFetches.get(userId);
  if (existingFlight)
    return { payload: await existingFlight, cached: !0 };
  let flight = (async () => {
    let fresh = await fetcher();
    return setCachedDerivBalance(userId, fresh);
  })();
  inFlightBalanceFetches.set(userId, flight);
  try {
    return { payload: await flight, cached: !1 };
  } finally {
    inFlightBalanceFetches.delete(userId);
  }
}
function invalidateDerivBalanceCache(userId) {
  userId ? (balanceCache.delete(userId), inFlightBalanceFetches.delete(userId)) : (balanceCache.clear(), inFlightBalanceFetches.clear());
}

// src/shared/digitAnalytics.ts
function isDigitBarrierRequired(contractType) {
  return contractType === "DIGITOVER" || contractType === "DIGITUNDER" || contractType === "DIGITMATCH" || contractType === "DIGITDIFF";
}

// src/shared/xmlBotParser.ts
var SUPPORTED_CONTRACTS = /* @__PURE__ */ new Set([
  "DIGITOVER",
  "DIGITUNDER",
  "DIGITMATCH",
  "DIGITDIFF",
  "DIGITEVEN",
  "DIGITODD",
  "CALL",
  "PUT"
]);
function extractFieldValue(xml, fieldName) {
  let escaped = fieldName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), match = new RegExp(
    `<field\\s+[^>]*name=["']${escaped}["'][^>]*>([^<]*)<\\/field>`,
    "i"
  ).exec(xml);
  return match && match[1] ? match[1].trim() : null;
}
function extractFirstNumberNear(xml, keywordRegex) {
  let idx = xml.search(keywordRegex);
  if (idx < 0) return null;
  let slice = xml.slice(idx, idx + 400), numMatch = /<field\s+[^>]*name=["']NUM["'][^>]*>([0-9]+(?:\.[0-9]+)?)<\/field>/i.exec(slice);
  if (!numMatch) return null;
  let parsed = Number(numMatch[1]);
  return Number.isFinite(parsed) ? parsed : null;
}
function parseDerivXmlBot(rawXml, fileName = "strategy.xml") {
  let cleanName = String(fileName || "strategy.xml").slice(0, 120);
  if (typeof rawXml != "string" || !rawXml.trim())
    return {
      valid: !1,
      fileName: cleanName,
      botName: cleanName.replace(/\.xml$/i, "") || "Imported XML Bot",
      symbol: null,
      contractType: null,
      barrier: null,
      stake: null,
      duration: null,
      durationUnit: null,
      martingaleDetected: !1,
      suggestedMartingaleMultiplier: null,
      warnings: [],
      error: "XML file is empty."
    };
  if (new TextEncoder().encode(rawXml).length > 262144)
    return {
      valid: !1,
      fileName: cleanName,
      botName: cleanName.replace(/\.xml$/i, "") || "Imported XML Bot",
      symbol: null,
      contractType: null,
      barrier: null,
      stake: null,
      duration: null,
      durationUnit: null,
      martingaleDetected: !1,
      suggestedMartingaleMultiplier: null,
      warnings: [],
      error: `XML file exceeds maximum allowed size (${262144 / 1024} KB).`
    };
  if (/<!\s*(DOCTYPE|ENTITY|NOTATION|ELEMENT|ATTLIST)/i.test(rawXml) || /\b(SYSTEM|PUBLIC)\b/i.test(rawXml))
    return {
      valid: !1,
      fileName: cleanName,
      botName: cleanName.replace(/\.xml$/i, "") || "Imported XML Bot",
      symbol: null,
      contractType: null,
      barrier: null,
      stake: null,
      duration: null,
      durationUnit: null,
      martingaleDetected: !1,
      suggestedMartingaleMultiplier: null,
      warnings: [],
      error: "XML security policy violation: DOCTYPE, ENTITY, and external SYSTEM/PUBLIC references are strictly prohibited."
    };
  if (!/<xml[\s>]/i.test(rawXml) || !/<\/xml>/i.test(rawXml))
    return {
      valid: !1,
      fileName: cleanName,
      botName: cleanName.replace(/\.xml$/i, "") || "Imported XML Bot",
      symbol: null,
      contractType: null,
      barrier: null,
      stake: null,
      duration: null,
      durationUnit: null,
      martingaleDetected: !1,
      suggestedMartingaleMultiplier: null,
      warnings: [],
      error: "Invalid Deriv Bot XML: missing root <xml>...</xml> Blockly structure."
    };
  let warnings = [], symbol = extractFieldValue(rawXml, "SYMBOL_LIST") || extractFieldValue(rawXml, "UNDERLYING_LIST") || null, rawType = (extractFieldValue(rawXml, "TYPE_LIST") || extractFieldValue(rawXml, "TRADETYPE_LIST") || extractFieldValue(rawXml, "PURCHASE_LIST") || "")?.toUpperCase() || "", contractType = null;
  SUPPORTED_CONTRACTS.has(rawType) ? contractType = rawType : rawType && warnings.push(`Unsupported contract type "${rawType}" mapped as manual selection required.`);
  let barrierRaw = extractFieldValue(rawXml, "PREDICTION") || extractFieldValue(rawXml, "BARRIER") || null, barrier = barrierRaw && /^[0-9]$/.test(barrierRaw) ? barrierRaw : null, stake = extractFirstNumberNear(rawXml, /name=["']AMOUNT["']|trade_definition_tradeoptions/i), duration = extractFirstNumberNear(rawXml, /name=["']DURATION["']|DURATIONTYPE_LIST/i), rawUnit = (extractFieldValue(rawXml, "DURATIONTYPE_LIST") || "").toLowerCase(), durationUnit = rawUnit === "t" || rawUnit === "s" || rawUnit === "m" ? rawUnit : null, martingaleDetected = /martingale|multiplier|loss_recovery|double/i.test(rawXml);
  martingaleDetected && warnings.push(
    "XML references Martingale or loss-scaling variables. Martingale stays OFF until explicitly enabled and capped (<= 5 steps) in Quantis Bot Risk Controls."
  ), /<block\s+[^>]*type=["'](?:procedures_defnoreturn|controls_for|lists_|text_|math_random)/i.test(rawXml) && warnings.push(
    "Custom procedural/loop Blockly blocks in legacy XML are not executed verbatim; review mapped symbol, contract type, stake, and risk bounds before running."
  );
  let botName = extractFieldValue(rawXml, "BOT_NAME") || cleanName.replace(/\.xml$/i, "").replace(/[_-]+/g, " ").slice(0, 80) || "Imported Deriv XML Bot";
  return {
    valid: !0,
    fileName: cleanName,
    botName,
    symbol,
    contractType,
    barrier,
    stake: stake && stake > 0 ? stake : null,
    duration: duration && duration > 0 ? Math.round(duration) : null,
    durationUnit,
    martingaleDetected,
    suggestedMartingaleMultiplier: martingaleDetected ? 2 : null,
    warnings
  };
}

// src/server/deriv/gateway.ts
var import_ws = __toESM(require("ws"), 1);

// src/server/services/commissions.ts
function getConfiguredMarkupPct() {
  let raw = process.env.DERIV_MARKUP_PCT?.trim();
  if (!raw) return 0;
  let parsed = Number(raw);
  return !Number.isFinite(parsed) || parsed < 0 || parsed > 3 ? 0 : Number(parsed.toFixed(4));
}
function computeTradeMarkupEstimate(params) {
  if (params.accountMode !== "real" || params.status === "FAILED" || typeof params.buyPrice == "number" && params.buyPrice <= 0) return 0;
  let pct = typeof params.markupPct == "number" && Number.isFinite(params.markupPct) ? params.markupPct : getConfiguredMarkupPct();
  return pct <= 0 || !Number.isFinite(params.stake) || params.stake <= 0 ? 0 : Number((params.stake * pct / 100).toFixed(6));
}
function getEffectiveTradeMarkup(t) {
  return t.accountMode !== "real" || t.status === "FAILED" ? 0 : typeof t.markupEstimate == "number" && Number.isFinite(t.markupEstimate) ? t.markupEstimate : null;
}
function getTradeCurrency(t) {
  return (t.currency || "USD").toUpperCase();
}
function buildCommissionsReport(params) {
  let now = /* @__PURE__ */ new Date(), todayStr = now.toISOString().slice(0, 10), d7Str = new Date(now.getTime() - 6 * 864e5).toISOString().slice(0, 10), d30Str = new Date(now.getTime() - 29 * 864e5).toISOString().slice(0, 10), realTrades = params.trades.filter((t) => {
    if (t.accountMode !== "real" || t.status === "FAILED") return !1;
    let d = t.openedAt.slice(0, 10);
    return !(params.fromDate && d < params.fromDate || params.toDate && d > params.toDate);
  }), currencyMap = /* @__PURE__ */ new Map(), ensureCurrency = (curr) => {
    let entry = currencyMap.get(curr);
    return entry || (entry = {
      currency: curr,
      todayEstimated: 0,
      last7dEstimated: 0,
      last30dEstimated: 0,
      allTimeEstimated: 0,
      manualEstimated: 0,
      botEstimated: 0,
      reportedByDerivTotal: 0,
      varianceTotal: 0,
      realTradesCount: 0,
      untrackedLegacyTradesCount: 0
    }, currencyMap.set(curr, entry)), entry;
  }, dailyMap = /* @__PURE__ */ new Map(), ensureDaily = (date, curr) => {
    let key = `${date}::${curr}`, entry = dailyMap.get(key);
    return entry || (entry = {
      date,
      currency: curr,
      tradesCount: 0,
      estimatedFromTrades: 0,
      manualEstimated: 0,
      botEstimated: 0,
      reportedByDeriv: 0,
      variance: 0,
      varianceFlagged: !1
    }, dailyMap.set(key, entry)), entry;
  }, userMap = /* @__PURE__ */ new Map(), symbolMap = /* @__PURE__ */ new Map();
  for (let t of realTrades) {
    let curr = getTradeCurrency(t), date = t.openedAt.slice(0, 10), est = getEffectiveTradeMarkup(t), cSummary = ensureCurrency(curr), dRow = ensureDaily(date, curr);
    cSummary.realTradesCount += 1, dRow.tradesCount += 1, est === null ? cSummary.untrackedLegacyTradesCount += 1 : (cSummary.allTimeEstimated = Number((cSummary.allTimeEstimated + est).toFixed(6)), date === todayStr && (cSummary.todayEstimated = Number((cSummary.todayEstimated + est).toFixed(6))), date >= d7Str && (cSummary.last7dEstimated = Number((cSummary.last7dEstimated + est).toFixed(6))), date >= d30Str && (cSummary.last30dEstimated = Number((cSummary.last30dEstimated + est).toFixed(6))), t.executionSource === "MANUAL" ? (cSummary.manualEstimated = Number((cSummary.manualEstimated + est).toFixed(6)), dRow.manualEstimated = Number((dRow.manualEstimated + est).toFixed(6))) : (cSummary.botEstimated = Number((cSummary.botEstimated + est).toFixed(6)), dRow.botEstimated = Number((dRow.botEstimated + est).toFixed(6))), dRow.estimatedFromTrades = Number((dRow.estimatedFromTrades + est).toFixed(6)));
    let userKey = `${t.accountLoginId}::${curr}`, uRow = userMap.get(userKey) || {
      accountLoginId: t.accountLoginId,
      userId: t.userId,
      currency: curr,
      tradesCount: 0,
      totalStake: 0,
      estimatedMarkup: 0
    };
    uRow.tradesCount += 1, uRow.totalStake = Number((uRow.totalStake + t.stake).toFixed(6)), est !== null && (uRow.estimatedMarkup = Number((uRow.estimatedMarkup + est).toFixed(6))), userMap.set(userKey, uRow);
    let symKey = `${t.symbol}::${curr}`, sRow = symbolMap.get(symKey) || {
      symbol: t.symbol,
      currency: curr,
      tradesCount: 0,
      totalStake: 0,
      estimatedMarkup: 0,
      manualCount: 0,
      botCount: 0
    };
    sRow.tradesCount += 1, sRow.totalStake = Number((sRow.totalStake + t.stake).toFixed(6)), est !== null && (sRow.estimatedMarkup = Number((sRow.estimatedMarkup + est).toFixed(6))), t.executionSource === "MANUAL" ? sRow.manualCount += 1 : sRow.botCount += 1, symbolMap.set(symKey, sRow);
  }
  for (let stat of params.statistics) {
    if (params.fromDate && stat.date < params.fromDate || params.toDate && stat.date > params.toDate) continue;
    let curr = (stat.currency || "USD").toUpperCase(), dRow = ensureDaily(stat.date, curr);
    dRow.reportedByDeriv = Number(stat.reportedByDeriv.toFixed(6)), dRow.fetchedAt = stat.fetchedAt;
    let cSummary = ensureCurrency(curr);
    cSummary.reportedByDerivTotal = Number((cSummary.reportedByDerivTotal + stat.reportedByDeriv).toFixed(6));
  }
  for (let dRow of dailyMap.values()) {
    dRow.variance = Number((dRow.reportedByDeriv - dRow.estimatedFromTrades).toFixed(6));
    let tolerance = Math.max(0.05, Math.max(dRow.reportedByDeriv, dRow.estimatedFromTrades) * 0.05);
    dRow.varianceFlagged = (dRow.reportedByDeriv > 0 || dRow.estimatedFromTrades > 0) && dRow.fetchedAt !== void 0 && Math.abs(dRow.variance) > tolerance;
  }
  for (let cSummary of currencyMap.values())
    cSummary.varianceTotal = Number(
      (cSummary.reportedByDerivTotal - cSummary.allTimeEstimated).toFixed(6)
    );
  return {
    configuredMarkupPct: getConfiguredMarkupPct(),
    ownerPatConfigured: !!process.env.DERIV_OWNER_PAT?.trim(),
    currencies: Array.from(currencyMap.values()).sort((a, b) => a.currency.localeCompare(b.currency)),
    daily: Array.from(dailyMap.values()).sort((a, b) => b.date.localeCompare(a.date)),
    byUserLoginId: Array.from(userMap.values()).sort((a, b) => b.estimatedMarkup - a.estimatedMarkup),
    bySymbol: Array.from(symbolMap.values()).sort((a, b) => b.estimatedMarkup - a.estimatedMarkup),
    generatedAt: now.toISOString()
  };
}
function exportCommissionsCsv(report) {
  let header = [
    "Date",
    "Currency",
    "RealTradesCount",
    "EstimatedFromTrades",
    "ManualEstimated",
    "BotEstimated",
    "ReportedByDeriv",
    "Variance",
    "VarianceFlagged"
  ], sanitize = (v) => {
    let str = String(v ?? "");
    return `"${(/^[=+\-@\t\r]/.test(str) ? `'${str}` : str).replace(/"/g, '""')}"`;
  }, lines = report.daily.map(
    (row) => [
      row.date,
      row.currency,
      row.tradesCount,
      row.estimatedFromTrades.toFixed(6),
      row.manualEstimated.toFixed(6),
      row.botEstimated.toFixed(6),
      row.reportedByDeriv.toFixed(6),
      row.variance.toFixed(6),
      row.varianceFlagged ? "YES" : "NO"
    ].map(sanitize).join(",")
  );
  return [header.join(","), ...lines].join(`
`);
}
function extractReportedRows(rawData, defaultDate) {
  let results = [];
  if (!rawData) return results;
  let list = Array.isArray(rawData) ? rawData : typeof rawData == "object" && Array.isArray(rawData.statistics) ? rawData.statistics : typeof rawData == "object" && Array.isArray(rawData.daily) ? rawData.daily : [rawData];
  for (let item of list) {
    if (!item || typeof item != "object") continue;
    let rec = item, dateRaw = typeof rec.date == "string" ? rec.date.slice(0, 10) : typeof rec.day == "string" ? rec.day.slice(0, 10) : defaultDate, currencyRaw = typeof rec.currency == "string" && rec.currency.trim() ? rec.currency.trim().toUpperCase() : "USD", candidates = [
      rec.app_markup_usd,
      rec.app_markup_value,
      rec.app_markup,
      rec.markup_amount,
      rec.total_markup,
      rec.markup,
      rec.commission
    ], amount = null;
    for (let c of candidates) {
      if (typeof c == "number" && Number.isFinite(c)) {
        amount = c;
        break;
      }
      if (typeof c == "string" && /^-?\d+(\.\d+)?$/.test(c.trim())) {
        amount = Number(c.trim());
        break;
      }
    }
    amount !== null && results.push({ date: dateRaw, currency: currencyRaw, amount, raw: rec });
  }
  return results;
}
async function reconcileMarkupStatistics(params) {
  let cfg = getDerivOAuthConfig(), pat = process.env.DERIV_OWNER_PAT?.trim(), token = pat || params?.adminAccessToken;
  if (!token || !cfg.clientId)
    return {
      reconciled: !1,
      rowsUpserted: 0,
      partnerOverviewAvailable: !1,
      reason: "DERIV_OWNER_PAT (or admin token with application_read scope) and DERIV_CLIENT_ID are required for markup reconciliation."
    };
  let now = /* @__PURE__ */ new Date(), toDate = params?.toDate || now.toISOString().slice(0, 10), fromDate = params?.fromDate || new Date(now.getTime() - 29 * 864e5).toISOString().slice(0, 10), headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/json"
  };
  pat && (headers["Deriv-App-ID"] = cfg.clientId);
  let markupUrl = new URL(`${cfg.apiRootUrl}/applications/v1/markup-statistics`);
  markupUrl.searchParams.set("date_from", fromDate), markupUrl.searchParams.set("date_to", toDate);
  let resp = await fetch(markupUrl.toString(), { method: "GET", headers });
  if (!resp.ok) {
    let errText = await resp.text().catch(() => "");
    throw new Error(
      `Deriv markup-statistics failed (${resp.status}): ${errText.slice(0, 200) || resp.statusText}`
    );
  }
  let rawJson = await resp.json(), envelope = DerivMarkupStatsEnvelopeSchema.safeParse(rawJson);
  if (!envelope.success)
    throw recordSchemaMismatch("GET /applications/v1/markup-statistics", "envelope"), new Error("Deriv markup-statistics response failed schema validation.");
  let partnerOverview = null;
  if (pat)
    try {
      let overviewUrl = new URL(`${cfg.apiRootUrl}/partners/analytics/v1/overview`);
      overviewUrl.searchParams.set("start_date", fromDate), overviewUrl.searchParams.set("end_date", toDate);
      let ovResp = await fetch(overviewUrl.toString(), {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(4e3)
      });
      ovResp.ok && (partnerOverview = await ovResp.json().catch(() => null));
    } catch {
      partnerOverview = null;
    }
  let trades = store.listTrades().filter((t) => {
    if (t.accountMode !== "real" || t.status === "FAILED") return !1;
    let d = t.openedAt.slice(0, 10);
    return d >= fromDate && d <= toDate;
  }), estByDayCurr = /* @__PURE__ */ new Map();
  for (let t of trades) {
    let est = getEffectiveTradeMarkup(t);
    if (est === null) continue;
    let key = `${t.openedAt.slice(0, 10)}::${getTradeCurrency(t)}`;
    estByDayCurr.set(key, Number(((estByDayCurr.get(key) || 0) + est).toFixed(6)));
  }
  let reportedRows = extractReportedRows(envelope.data.data, toDate), reportedByDayCurr = /* @__PURE__ */ new Map();
  for (let r of reportedRows) {
    let key = `${r.date}::${r.currency}`, prev = reportedByDayCurr.get(key);
    reportedByDayCurr.set(key, {
      amount: Number(((prev?.amount || 0) + r.amount).toFixed(6)),
      raw: r.raw
    });
  }
  let allKeys = /* @__PURE__ */ new Set([...estByDayCurr.keys(), ...reportedByDayCurr.keys()]);
  allKeys.size === 0 && allKeys.add(`${toDate}::USD`);
  let fetchedAt = (/* @__PURE__ */ new Date()).toISOString(), rowsUpserted = 0;
  for (let key of allKeys) {
    let [date, currency] = key.split("::"), estimatedFromTrades = estByDayCurr.get(key) || 0, reportedEntry = reportedByDayCurr.get(key), reportedByDeriv = reportedEntry?.amount || 0, variance = Number((reportedByDeriv - estimatedFromTrades).toFixed(6));
    await store.saveMarkupStatisticAsync({
      id: generateId("mkp"),
      date,
      currency,
      estimatedFromTrades,
      reportedByDeriv,
      variance,
      fetchedAt,
      rawJson: {
        markupRow: reportedEntry?.raw ?? envelope.data.data,
        ...partnerOverview ? { partnerOverview } : {}
      }
    }), rowsUpserted += 1;
  }
  return logger.info("Deriv markup statistics reconciled", {
    fromDate,
    toDate,
    rowsUpserted,
    partnerOverviewAvailable: !!partnerOverview
  }), {
    reconciled: !0,
    rowsUpserted,
    partnerOverviewAvailable: !!partnerOverview
  };
}

// src/server/deriv/gateway.ts
var SERVER_CORE_SYMBOLS = [
  "1HZ100V",
  "1HZ10V",
  "1HZ15V",
  "1HZ25V",
  "1HZ30V",
  "1HZ50V",
  "1HZ75V",
  "1HZ90V",
  "R_100",
  "R_75",
  "R_50",
  "R_25",
  "R_10",
  "frxEURUSD",
  "frxGBPUSD",
  "frxUSDJPY",
  "frxXAUUSD",
  "cryBTCUSD",
  "cryETHUSD"
], MAX_SERVER_LIVE_SUBSCRIPTIONS = 44, DerivMarketGateway = class {
  constructor() {
    this.ws = null;
    this.state = "DISCONNECTED";
    this.reqIdCounter = 1;
    this.pending = /* @__PURE__ */ new Map();
    this.reconnectAttempt = 0;
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.startedAt = Date.now();
    this.lastTickAt = null;
    this.symbolLastTickAt = /* @__PURE__ */ new Map();
    this.lastLatencyMs = 0;
    this.lastError = null;
    this.activeSymbols = [];
    this.symbolsFetchedAt = null;
    this.subscribedSymbols = new Set(SERVER_CORE_SYMBOLS);
    this.activeUpstreamSubscriptions = /* @__PURE__ */ new Set();
    this.subscriptionIds = /* @__PURE__ */ new Map();
    this.inFlightSubscriptions = /* @__PURE__ */ new Map();
    this.lastSubscribeAttemptAt = /* @__PURE__ */ new Map();
    this.latestTicks = /* @__PURE__ */ new Map();
    this.candleCache = /* @__PURE__ */ new Map();
    this.tickListeners = /* @__PURE__ */ new Map();
    this.statusListeners = /* @__PURE__ */ new Set();
  }
  resolvePublicWsUrl() {
    let explicit = process.env.DERIV_PUBLIC_WS_URL?.trim();
    return explicit || "wss://api.derivws.com/trading/v1/options/ws/public";
  }
  getPublicWsUrl() {
    return this.resolvePublicWsUrl();
  }
  getConnectionState() {
    return this.state;
  }
  isMarketDataStale() {
    return this.lastTickAt ? Date.now() - this.lastTickAt > 2e4 : !0;
  }
  isSymbolStale(symbol, maxAgeMs = 2e4) {
    let ts = this.symbolLastTickAt.get(symbol);
    return ts ? Date.now() - ts > maxAgeMs : !0;
  }
  getStatus() {
    return {
      state: this.state,
      stale: this.isMarketDataStale(),
      lastTickAt: this.lastTickAt,
      lastError: this.lastError,
      activeSymbolsCount: this.activeSymbols.length,
      symbolsSource: this.symbolsFetchedAt !== null ? "DERIV_LIVE" : "UNAVAILABLE",
      subscribedSymbolsCount: this.subscribedSymbols.size,
      latencyMs: this.lastLatencyMs,
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1e3),
      source: "DERIV_PUBLIC_WS_OPTIONS",
      publicWsUrl: this.resolvePublicWsUrl()
    };
  }
  emitStatus() {
    updateMarketFeedTelemetry({
      state: this.state,
      lastTickAt: this.lastTickAt,
      lastError: this.lastError
    });
    let status = this.getStatus();
    for (let cb of this.statusListeners)
      try {
        cb(status);
      } catch {
      }
  }
  async connect() {
    if (this.state === "CONNECTED" || this.state === "CONNECTING" || process.env.VITEST) return;
    this.state = this.reconnectAttempt > 0 ? "RECONNECTING" : "CONNECTING", this.emitStatus();
    let wsUrl = this.resolvePublicWsUrl();
    await new Promise((resolve) => {
      let settled = !1, done = () => {
        settled || (settled = !0, resolve());
      };
      try {
        let socket = new import_ws.default(wsUrl);
        this.ws = socket;
        let connectTimeout = setTimeout(() => {
          socket.readyState !== import_ws.default.OPEN && (socket.terminate(), done());
        }, 8e3);
        socket.on("open", () => {
          clearTimeout(connectTimeout), this.reconnectAttempt = 0, this.lastError = null, this.startHeartbeat(), this.bootstrapFeed().catch(() => {
          }), done();
        }), socket.on("message", (raw) => {
          this.handleMessage(String(raw));
        }), socket.on("close", () => {
          clearTimeout(connectTimeout), this.stopHeartbeat(), this.activeUpstreamSubscriptions.clear(), this.subscriptionIds.clear(), this.inFlightSubscriptions.clear(), this.rejectAllPending(new Error("Deriv public WebSocket closed.")), this.ws === socket && (this.ws = null), this.state !== "DISCONNECTED" && (this.state = "RECONNECTING", this.emitStatus(), this.scheduleReconnect()), done();
        }), socket.on("error", (err) => {
          clearTimeout(connectTimeout), this.lastError = err instanceof Error ? err.message : "Deriv public WebSocket error.", this.state !== "DISCONNECTED" && (this.state = "ERROR", this.emitStatus()), done();
        });
      } catch {
        this.state = "DISCONNECTED", this.scheduleReconnect(), done();
      }
    });
  }
  disconnect() {
    if (this.state = "DISCONNECTED", this.reconnectTimer && (clearTimeout(this.reconnectTimer), this.reconnectTimer = null), this.stopHeartbeat(), this.activeUpstreamSubscriptions.clear(), this.subscriptionIds.clear(), this.inFlightSubscriptions.clear(), this.rejectAllPending(new Error("Deriv gateway disconnected.")), this.ws) {
      try {
        this.ws.close();
      } catch {
      }
      this.ws = null;
    }
    this.emitStatus();
  }
  scheduleReconnect() {
    if (this.reconnectTimer || process.env.VITEST) return;
    let baseMs = Math.min(3e4, 1e3 * Math.pow(2, Math.min(this.reconnectAttempt, 5))), jitter = Math.floor(Math.random() * 400);
    this.reconnectAttempt += 1, this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null, this.connect().catch(() => {
      });
    }, baseMs + jitter);
  }
  startHeartbeat() {
    this.stopHeartbeat(), this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === import_ws.default.OPEN) {
        let sentAt = Date.now();
        this.sendRpc({ ping: 1 }, 6e3).then(() => {
          this.lastLatencyMs = Date.now() - sentAt;
        }).catch(() => {
          try {
            this.ws?.terminate();
          } catch {
          }
        });
      }
    }, 2e4);
  }
  stopHeartbeat() {
    this.pingTimer && (clearInterval(this.pingTimer), this.pingTimer = null);
  }
  rejectAllPending(err) {
    for (let [id, item] of this.pending.entries())
      clearTimeout(item.timeout), item.reject(err), this.pending.delete(id);
  }
  sendRpc(payload, timeoutMs = 1e4) {
    if (!this.ws || this.ws.readyState !== import_ws.default.OPEN)
      return Promise.reject(new Error("Deriv market feed is not currently connected."));
    let reqId = this.reqIdCounter++;
    return new Promise((resolve, reject) => {
      let timeout = setTimeout(() => {
        this.pending.delete(reqId), reject(new Error("Deriv WebSocket request timed out."));
      }, timeoutMs);
      this.pending.set(reqId, { resolve, reject, timeout }), this.ws.send(JSON.stringify({ ...payload, req_id: reqId }));
    });
  }
  async oneShotPublicRpc(payload, timeoutMs = 1e4) {
    if (this.ws && this.ws.readyState === import_ws.default.OPEN)
      return this.sendRpc(payload, timeoutMs);
    if (process.env.VITEST)
      throw new Error("Deriv market feed is not currently connected.");
    let wsUrl = this.resolvePublicWsUrl(), reqId = this.reqIdCounter++, socket = new import_ws.default(wsUrl);
    try {
      return await new Promise((resolve, reject) => {
        let settled = !1, finishResolve = (val) => {
          settled || (settled = !0, clearTimeout(timer), resolve(val));
        }, finishReject = (err) => {
          settled || (settled = !0, clearTimeout(timer), reject(err));
        }, timer = setTimeout(() => {
          finishReject(new Error("Deriv one-shot public WebSocket request timed out."));
        }, timeoutMs);
        socket.on("open", () => {
          try {
            socket.send(JSON.stringify({ ...payload, req_id: reqId }));
          } catch (err) {
            finishReject(err instanceof Error ? err : new Error("Failed sending Deriv one-shot request."));
          }
        }), socket.on("message", (raw) => {
          try {
            let msg = JSON.parse(String(raw));
            if (msg.req_id !== void 0 && Number(msg.req_id) !== reqId) return;
            if (msg.error && typeof msg.error == "object") {
              let errObj = msg.error;
              finishReject(new Error(errObj.message || "Deriv API returned an error."));
              return;
            }
            finishResolve(msg);
          } catch {
          }
        }), socket.on("error", (err) => {
          finishReject(err instanceof Error ? err : new Error("Deriv one-shot socket error."));
        }), socket.on("close", () => {
          finishReject(new Error("Deriv one-shot socket closed before response."));
        });
      });
    } finally {
      try {
        (socket.readyState === import_ws.default.OPEN || socket.readyState === import_ws.default.CONNECTING) && socket.close();
      } catch {
      }
    }
  }
  async sendOrOneShotRpc(payload, timeoutMs = 1e4) {
    return this.ws && this.ws.readyState === import_ws.default.OPEN ? this.sendRpc(payload, timeoutMs) : this.oneShotPublicRpc(payload, timeoutMs);
  }
  handleMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    this.state !== "CONNECTED" && !msg.error && (this.state = "CONNECTED", this.lastError = null, this.emitStatus());
    let reqId = typeof msg.req_id == "number" ? msg.req_id : void 0;
    if (reqId && this.pending.has(reqId)) {
      let entry = this.pending.get(reqId);
      if (clearTimeout(entry.timeout), this.pending.delete(reqId), msg.error && typeof msg.error == "object") {
        let errObj = msg.error;
        entry.reject(new Error(errObj.message || "Deriv API returned an error."));
      } else
        entry.resolve(msg);
    }
    if (msg.msg_type === "tick" && msg.tick && typeof msg.tick == "object") {
      let t = msg.tick;
      if (!t.symbol || typeof t.quote != "number") return;
      let subObj = msg.subscription;
      (subObj?.id || t.id) && (this.subscriptionIds.set(t.symbol, String(subObj?.id || t.id)), this.activeUpstreamSubscriptions.add(t.symbol));
      let prevQuote = this.latestTicks.get(t.symbol)?.quote ?? t.quote, changePct = prevQuote > 0 ? (t.quote - prevQuote) / prevQuote * 100 : 0, now = Date.now(), liveTick = {
        symbol: t.symbol,
        quote: t.quote,
        bid: t.bid,
        ask: t.ask,
        epoch: t.epoch || Math.floor(now / 1e3),
        changePct,
        prevQuote,
        receivedAt: now
      };
      this.lastTickAt = now, this.symbolLastTickAt.set(t.symbol, now), this.latestTicks.set(t.symbol, liveTick), updateMarketFeedTelemetry({ state: "CONNECTED", lastTickAt: now, lastError: null }), this.broadcastTick(liveTick);
    }
  }
  broadcastTick(tick) {
    let listeners = this.tickListeners.get(tick.symbol);
    if (listeners)
      for (let cb of listeners)
        try {
          cb(tick);
        } catch {
        }
  }
  formatMarketDisplayName(rawMarket, explicit) {
    return typeof explicit == "string" && explicit.trim() ? explicit.trim() : {
      synthetic_index: "Derived",
      forex: "Forex",
      commodities: "Commodities",
      cryptocurrency: "Cryptocurrencies",
      indices: "Stock Indices"
    }[rawMarket] || rawMarket.replace(/_/g, " ").replace(/\b\w/g, (m) => m.toUpperCase()) || "Market";
  }
  parseActiveSymbolsResponse(res) {
    return Array.isArray(res.active_symbols) ? res.active_symbols.map((s) => {
      let sym = typeof s.underlying_symbol == "string" ? s.underlying_symbol : typeof s.symbol == "string" ? s.symbol : "";
      if (!sym) return null;
      let market = String(s.market || "synthetic_index");
      return {
        symbol: sym,
        displayName: String(s.underlying_symbol_name || s.display_name || sym),
        market,
        submarket: String(s.submarket || ""),
        pip: Number(s.pip_size ?? s.pip ?? 0.01),
        marketDisplayName: this.formatMarketDisplayName(market, s.market_display_name),
        exchangeIsOpen: !!(s.exchange_is_open ?? !0),
        isTradingSuspended: !!s.is_trading_suspended
      };
    }).filter((item) => item !== null).slice(0, 250) : [];
  }
  async ensureFreshSymbols(force = !1) {
    if (!force && this.symbolsFetchedAt !== null && Date.now() - this.symbolsFetchedAt < 6e5 && this.activeSymbols.length > 0)
      return this.activeSymbols;
    try {
      let res = await this.sendOrOneShotRpc(
        { active_symbols: "brief" },
        1e4
      ), parsed = this.parseActiveSymbolsResponse(res);
      parsed.length > 0 && (this.activeSymbols = parsed, this.symbolsFetchedAt = Date.now(), this.emitStatus());
    } catch {
    }
    return this.activeSymbols;
  }
  getActiveSymbolsMeta() {
    let isLive = this.symbolsFetchedAt !== null && this.activeSymbols.length > 0, stale = !isLive || Date.now() - this.symbolsFetchedAt > 900 * 1e3;
    return {
      symbols: this.activeSymbols,
      source: isLive ? "DERIV_LIVE" : "UNAVAILABLE",
      stale
    };
  }
  async bootstrapFeed() {
    try {
      let res = await this.sendRpc({ active_symbols: "brief" }, 12e3), parsed = this.parseActiveSymbolsResponse(res);
      parsed.length > 0 && (this.activeSymbols = parsed, this.symbolsFetchedAt = Date.now(), this.emitStatus());
    } catch {
    }
    for (let symbol of this.subscribedSymbols)
      this.ensureSymbolSubscribed(symbol).catch(() => {
      });
  }
  async ensureSymbolSubscribed(symbol) {
    let clean = symbol.trim();
    if (!clean || (this.subscribedSymbols.add(clean), !this.ws || this.ws.readyState !== import_ws.default.OPEN) || this.activeUpstreamSubscriptions.has(clean)) return;
    if (this.activeUpstreamSubscriptions.size >= MAX_SERVER_LIVE_SUBSCRIPTIONS && !SERVER_CORE_SYMBOLS.includes(clean)) {
      let oldestNonCore = Array.from(this.activeUpstreamSubscriptions).find((s) => !SERVER_CORE_SYMBOLS.includes(s));
      oldestNonCore && await this.unsubscribeSymbol(oldestNonCore).catch(() => {
      });
    }
    let existingFlight = this.inFlightSubscriptions.get(clean);
    if (existingFlight)
      return existingFlight;
    let lastAttempt = this.lastSubscribeAttemptAt.get(clean) || 0;
    if (Date.now() - lastAttempt < 1200)
      return;
    this.lastSubscribeAttemptAt.set(clean, Date.now());
    let flight = (async () => {
      try {
        let res = await this.sendRpc({ ticks: clean, subscribe: 1 }, 6e3);
        this.activeUpstreamSubscriptions.add(clean);
        let subId = res.subscription?.id;
        subId && this.subscriptionIds.set(clean, String(subId));
      } catch {
      } finally {
        this.inFlightSubscriptions.delete(clean);
      }
    })();
    return this.inFlightSubscriptions.set(clean, flight), flight;
  }
  async unsubscribeSymbol(symbol) {
    let clean = symbol.trim(), subId = this.subscriptionIds.get(clean);
    this.activeUpstreamSubscriptions.delete(clean), this.subscriptionIds.delete(clean), subId && this.ws && this.ws.readyState === import_ws.default.OPEN && await this.sendRpc({ forget: subId }, 4e3).catch(() => {
    });
  }
  getActiveSymbols() {
    return this.activeSymbols;
  }
  getLatestTicks() {
    return Array.from(this.latestTicks.values());
  }
  getTick(symbol) {
    return this.latestTicks.get(symbol);
  }
  async getOrFetchLatestTick(symbol) {
    let clean = symbol.trim();
    if (!clean) return;
    let cached = this.latestTicks.get(clean);
    if (cached && Date.now() - cached.receivedAt < 15e3)
      return cached;
    try {
      let history = (await this.sendOrOneShotRpc(
        { ticks_history: clean, end: "latest", style: "ticks", count: 1 },
        8e3
      )).history, prices = Array.isArray(history?.prices) ? history.prices : [], times = Array.isArray(history?.times) ? history.times : [], lastPrice = prices.length > 0 ? Number(prices[prices.length - 1]) : NaN;
      if (Number.isFinite(lastPrice)) {
        let lastEpoch = times.length > 0 ? Number(times[times.length - 1]) : Math.floor(Date.now() / 1e3), now = Date.now(), prevQuote = cached?.quote ?? lastPrice, liveTick = {
          symbol: clean,
          quote: lastPrice,
          epoch: Number.isFinite(lastEpoch) ? lastEpoch : Math.floor(now / 1e3),
          changePct: prevQuote > 0 ? (lastPrice - prevQuote) / prevQuote * 100 : 0,
          prevQuote,
          receivedAt: now
        };
        return this.latestTicks.set(clean, liveTick), this.symbolLastTickAt.set(clean, now), this.lastTickAt = now, liveTick;
      }
    } catch {
    }
    return cached;
  }
  async getCandles(symbol, granularity = 60, count = 300) {
    let cacheKey = `${symbol}:${granularity}:${count}`, cached = this.candleCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < 1e4)
      return { candles: cached.candles, source: "DERIV_LIVE" };
    try {
      let resp = await this.sendOrOneShotRpc(
        {
          ticks_history: symbol,
          adjust_start_time: 1,
          count,
          end: "latest",
          granularity,
          style: "candles"
        },
        12e3
      );
      if (Array.isArray(resp.candles)) {
        let candles = resp.candles.map((c) => ({
          time: Number(c.epoch),
          open: Number(c.open),
          high: Number(c.high),
          low: Number(c.low),
          close: Number(c.close)
        }));
        return this.candleCache.set(cacheKey, { candles, fetchedAt: Date.now() }), { candles, source: "DERIV_LIVE" };
      }
    } catch {
    }
    return cached ? { candles: cached.candles, source: "DERIV_LIVE" } : { candles: [], source: "UNAVAILABLE" };
  }
  async getContractsFor(symbol, _currency = "USD") {
    try {
      let cf = (await this.sendOrOneShotRpc({ contracts_for: symbol }, 1e4)).contracts_for;
      if (Array.isArray(cf)) return cf;
      let contracts = cf?.available;
      return Array.isArray(contracts) ? contracts : [];
    } catch {
      return [];
    }
  }
  buildProposalPayload(params) {
    let requiresBarrier = isDigitBarrierRequired(params.contractType), cleanBarrier = params.barrier !== void 0 ? String(params.barrier).trim() : void 0;
    if (requiresBarrier) {
      if (!cleanBarrier || !/^[0-9]$/.test(cleanBarrier))
        throw new Error(`Contract type ${params.contractType} requires a single barrier digit (0-9).`);
    } else cleanBarrier && !/^[+-]?\d+(\.\d+)?$/.test(cleanBarrier) && (cleanBarrier = void 0);
    return {
      proposal: 1,
      amount: params.stake,
      basis: "stake",
      contract_type: params.contractType,
      currency: params.currency,
      duration: params.duration,
      duration_unit: params.durationUnit,
      underlying_symbol: params.symbol,
      ...cleanBarrier !== void 0 ? { barrier: cleanBarrier } : {},
      ...params.reqId !== void 0 ? { req_id: params.reqId } : {}
    };
  }
  async getPriceProposal(params) {
    let payload = this.buildProposalPayload(params);
    return (await this.sendOrOneShotRpc(payload)).proposal || {};
  }
  async mintAuthenticatedWsUrl(userId, accountLoginId) {
    let validAccessToken = await ensureValidDerivAccessToken(userId), conn = store.getDerivConnection(userId);
    if (!conn || conn.status !== "CONNECTED" || !validAccessToken)
      throw new Error("Deriv account is not connected or authorization expired.");
    try {
      return await mintDerivOtpWebSocketUrl({
        accessToken: validAccessToken,
        accountLoginId
      });
    } catch (err) {
      let msg = err instanceof Error ? err.message : "";
      throw (msg.includes("(401)") || msg.includes("(403)")) && handleDerivTokenExpired(userId, "Deriv OAuth token was rejected; please reauthorize."), err;
    }
  }
  async getAuthenticatedPriceProposal(params) {
    let proposalPayload = this.buildProposalPayload({ ...params, reqId: 90 }), otpWsUrl = await this.mintAuthenticatedWsUrl(params.userId, params.accountLoginId), markupPct = getConfiguredMarkupPct(), markupEstimate = computeTradeMarkupEstimate({
      stake: params.stake,
      accountMode: params.accountMode,
      status: "OPEN",
      markupPct
    });
    return new Promise((resolve, reject) => {
      let authSocket = new import_ws.default(otpWsUrl), timer = setTimeout(() => {
        try {
          authSocket.close();
        } catch {
        }
        reject(new Error("Deriv authenticated proposal timed out."));
      }, 1e4);
      authSocket.on("open", () => {
        authSocket.send(JSON.stringify(proposalPayload));
      }), authSocket.on("message", (raw) => {
        try {
          let msg = JSON.parse(String(raw));
          if (msg.error) {
            clearTimeout(timer), authSocket.close(), reject(new Error(msg.error.message || "Deriv rejected proposal request."));
            return;
          }
          if (msg.proposal?.id) {
            clearTimeout(timer), authSocket.close();
            let askPrice = Number(msg.proposal.ask_price ?? params.stake), payout = Number(msg.proposal.payout ?? 0), rawReportedMarkup = msg.proposal.contract_details?.app_markup_amount, appMarkupAmountReported = rawReportedMarkup != null && Number.isFinite(Number(rawReportedMarkup)) ? Number(rawReportedMarkup) : null;
            resolve({
              id: msg.proposal.id,
              askPrice,
              stake: params.stake,
              payout,
              currency: params.currency,
              longcode: typeof msg.proposal.longcode == "string" ? msg.proposal.longcode : void 0,
              markupPct: params.accountMode === "real" ? markupPct : 0,
              markupEstimate,
              totalDebit: askPrice,
              appMarkupAmountReported
            });
          }
        } catch (err) {
          clearTimeout(timer), authSocket.close(), reject(err instanceof Error ? err : new Error("Failed parsing Deriv proposal response."));
        }
      }), authSocket.on("error", (err) => {
        clearTimeout(timer), reject(new Error(err.message || "Deriv proposal socket error."));
      });
    });
  }
  async executeContractOrder(params) {
    let proposalPayload = this.buildProposalPayload({ ...params, reqId: 100 }), accountMode = params.accountMode ?? "real", markupPct = accountMode === "real" ? getConfiguredMarkupPct() : 0, markupEstimate = computeTradeMarkupEstimate({
      stake: params.stake,
      accountMode,
      status: "OPEN",
      markupPct
    }), maxAllowedAsk = params.stake + markupEstimate + params.stake * 5e-3, otpWsUrl = await this.mintAuthenticatedWsUrl(params.userId, params.accountLoginId);
    return new Promise((resolve, reject) => {
      let authSocket = new import_ws.default(otpWsUrl), timer = setTimeout(() => {
        try {
          authSocket.close();
        } catch {
        }
        let err = new Error("Execution socket timed out waiting for Deriv confirmation.");
        recordExecutionSocketResult(!1, err.message), reject(err);
      }, 15e3);
      authSocket.on("open", () => {
        authSocket.send(JSON.stringify(proposalPayload));
      }), authSocket.on("message", (raw) => {
        try {
          let msg = JSON.parse(String(raw));
          if (msg.error) {
            clearTimeout(timer), authSocket.close();
            let err = new Error(msg.error.message || "Deriv rejected order execution.");
            recordExecutionSocketResult(!1, err.message), reject(err);
            return;
          }
          if (msg.proposal?.id) {
            let askPrice = Number(msg.proposal.ask_price);
            if (!Number.isFinite(askPrice) || askPrice <= 0 || askPrice > maxAllowedAsk) {
              clearTimeout(timer), authSocket.close(), logger.warn("Order aborted by ask-price slippage and markup guard", {
                symbol: params.symbol,
                stake: params.stake,
                askPrice: Number.isFinite(askPrice) ? askPrice : null,
                markupPct,
                markupEstimate,
                maxAllowedAsk
              });
              let err = new Error(
                `Order aborted: Deriv ask price (${Number.isFinite(askPrice) ? askPrice : "invalid"}) exceeds permitted stake + markup limit (${maxAllowedAsk.toFixed(4)}).`
              );
              recordExecutionSocketResult(!1, err.message), reject(err);
              return;
            }
            authSocket.send(
              JSON.stringify({
                buy: msg.proposal.id,
                price: askPrice,
                req_id: 101
              })
            );
            return;
          }
          if (msg.buy) {
            if (clearTimeout(timer), authSocket.close(), !msg.buy.contract_id) {
              let err = new Error("Deriv buy response omitted contract_id.");
              recordExecutionSocketResult(!1, err.message), reject(err);
              return;
            }
            recordExecutionSocketResult(!0);
            let buyPrice = Number(msg.buy.buy_price ?? params.stake);
            resolve({
              contractId: String(msg.buy.contract_id),
              transactionRef: String(msg.buy.transaction_id || ""),
              buyPrice,
              payout: Number(msg.buy.payout || 0),
              entrySpot: msg.buy.spot !== void 0 ? Number(msg.buy.spot) : void 0,
              markupPct,
              markupEstimate
            });
          }
        } catch (err) {
          clearTimeout(timer), authSocket.close();
          let normalized = err instanceof Error ? err : new Error("Failed parsing Deriv order response.");
          recordExecutionSocketResult(!1, normalized.message), reject(normalized);
        }
      }), authSocket.on("error", (err) => {
        clearTimeout(timer);
        let normalized = new Error(err.message || "Deriv execution socket error.");
        recordExecutionSocketResult(!1, normalized.message), reject(normalized);
      });
    });
  }
  async sellOpenContract(params) {
    let otpWsUrl = await this.mintAuthenticatedWsUrl(params.userId, params.accountLoginId);
    return new Promise((resolve, reject) => {
      let authSocket = new import_ws.default(otpWsUrl), timer = setTimeout(() => {
        try {
          authSocket.close();
        } catch {
        }
        reject(new Error("Sell request timed out."));
      }, 15e3);
      authSocket.on("open", () => {
        authSocket.send(
          JSON.stringify({
            sell: Number(params.contractId) || params.contractId,
            price: params.price ?? 0,
            req_id: 202
          })
        );
      }), authSocket.on("message", (raw) => {
        try {
          let msg = JSON.parse(String(raw));
          if (msg.error) {
            clearTimeout(timer), authSocket.close(), reject(new Error(msg.error.message || "Deriv rejected sell request."));
            return;
          }
          msg.sell && (clearTimeout(timer), authSocket.close(), resolve({
            soldFor: Number(msg.sell.sold_for || 0),
            transactionId: String(msg.sell.transaction_id || "")
          }));
        } catch (err) {
          clearTimeout(timer), authSocket.close(), reject(err instanceof Error ? err : new Error("Failed parsing sell response."));
        }
      }), authSocket.on("error", (err) => {
        clearTimeout(timer), reject(new Error(err.message || "Deriv sell socket error."));
      });
    });
  }
  async checkOpenContracts(params) {
    let ids = Array.from(new Set(params.contractIds.map((c) => c.trim()).filter(Boolean)));
    if (ids.length === 0) return {};
    let otpWsUrl = await this.mintAuthenticatedWsUrl(params.userId, params.accountLoginId), results = {}, authSocket = new import_ws.default(otpWsUrl);
    try {
      await new Promise((resolve, reject) => {
        let settled = !1, reqMap = /* @__PURE__ */ new Map(), reqSeq = 3e3, done = (err) => {
          settled || (settled = !0, clearTimeout(timer), err && Object.keys(results).length === 0 ? reject(err) : resolve());
        }, timer = setTimeout(() => {
          done();
        }, 8e3);
        authSocket.on("open", () => {
          for (let cid of ids) {
            let reqId = reqSeq++;
            reqMap.set(reqId, cid), authSocket.send(
              JSON.stringify({
                proposal_open_contract: 1,
                contract_id: Number(cid) || cid,
                req_id: reqId
              })
            );
          }
        }), authSocket.on("message", (raw) => {
          try {
            let msg = JSON.parse(String(raw)), reqId = typeof msg.req_id == "number" ? msg.req_id : void 0;
            if (msg.error && reqId && reqMap.has(reqId))
              reqMap.delete(reqId);
            else if (msg.proposal_open_contract) {
              let poc = msg.proposal_open_contract, cid = String(poc.contract_id || (reqId ? reqMap.get(reqId) : "") || "");
              if (cid) {
                let isSold = poc.is_sold === 1 || poc.is_sold === !0 || poc.status === "won" || poc.status === "lost" || poc.status === "sold", rawExit = poc.exit_spot ?? poc.exit_tick;
                results[cid] = {
                  contractId: cid,
                  isSold,
                  status: typeof poc.status == "string" ? poc.status.toLowerCase() : void 0,
                  sellPrice: poc.sell_price !== void 0 ? Number(poc.sell_price) : void 0,
                  payout: poc.payout !== void 0 ? Number(poc.payout) : void 0,
                  profit: poc.profit !== void 0 ? Number(poc.profit) : void 0,
                  exitSpot: rawExit != null ? Number(rawExit) : void 0,
                  currentSpot: poc.current_spot !== void 0 ? Number(poc.current_spot) : void 0
                };
              }
              reqId && reqMap.delete(reqId);
            }
            reqMap.size === 0 && done();
          } catch {
          }
        }), authSocket.on("error", (err) => {
          done(new Error(err.message || "Deriv settlement check socket error."));
        }), authSocket.on("close", () => {
          done();
        });
      });
    } finally {
      try {
        (authSocket.readyState === import_ws.default.OPEN || authSocket.readyState === import_ws.default.CONNECTING) && authSocket.close();
      } catch {
      }
    }
    return results;
  }
  async reconcileContractsViaProfitTableOrStatement(params) {
    let ids = new Set(params.contractIds.map((c) => c.trim()).filter(Boolean));
    if (ids.size === 0) return {};
    let otpWsUrl = await this.mintAuthenticatedWsUrl(params.userId, params.accountLoginId), out = {}, authSocket = new import_ws.default(otpWsUrl);
    try {
      await new Promise((resolve, reject) => {
        let settled = !1, statementSent = !1, done = (err) => {
          settled || (settled = !0, clearTimeout(timer), err && Object.keys(out).length === 0 ? reject(err) : resolve());
        }, timer = setTimeout(() => done(), 8e3);
        authSocket.on("open", () => {
          authSocket.send(
            JSON.stringify({
              profit_table: 1,
              description: 1,
              limit: 50,
              sort: "DESC",
              ...params.dateFromEpoch ? { date_from: params.dateFromEpoch } : {},
              req_id: 4100
            })
          );
        }), authSocket.on("message", (raw) => {
          try {
            let msg = JSON.parse(String(raw));
            if (msg.profit_table && Array.isArray(msg.profit_table.transactions)) {
              for (let tx of msg.profit_table.transactions) {
                let cid = tx.contract_id !== void 0 ? String(tx.contract_id) : "";
                if (!cid || !ids.has(cid)) continue;
                let buyPrice = Number(tx.buy_price ?? 0), sellPrice = Number(tx.sell_price ?? 0), profit = Number((sellPrice - buyPrice).toFixed(2)), status = profit > 0 ? "WON" : sellPrice > 0 ? "SOLD" : "LOST";
                out[cid] = {
                  contractId: cid,
                  status,
                  payout: Number(sellPrice.toFixed(2)),
                  profit,
                  settledAt: tx.sell_time ? new Date(tx.sell_time * 1e3).toISOString() : void 0
                };
              }
              if (Array.from(ids).some((cid) => !out[cid]) && !statementSent) {
                statementSent = !0, authSocket.send(
                  JSON.stringify({
                    statement: 1,
                    description: 1,
                    limit: 50,
                    ...params.dateFromEpoch ? { date_from: params.dateFromEpoch } : {},
                    req_id: 4101
                  })
                );
                return;
              }
              done();
              return;
            }
            if (msg.statement && Array.isArray(msg.statement.transactions)) {
              for (let tx of msg.statement.transactions) {
                if (tx.action_type !== "sell") continue;
                let cid = tx.contract_id !== void 0 ? String(tx.contract_id) : "";
                if (!cid || !ids.has(cid) || out[cid]) continue;
                let amount = Number(tx.amount ?? 0);
                out[cid] = {
                  contractId: cid,
                  status: amount > 0 ? "WON" : "LOST",
                  payout: Number(Math.max(0, amount).toFixed(2)),
                  profit: Number(amount.toFixed(2)),
                  settledAt: tx.transaction_time ? new Date(tx.transaction_time * 1e3).toISOString() : void 0
                };
              }
              done();
            } else (msg.req_id === 4101 || msg.req_id === 4100 && !statementSent) && done();
          } catch {
          }
        }), authSocket.on("error", (err) => {
          done(new Error(err.message || "Deriv reconciliation socket error."));
        }), authSocket.on("close", () => done());
      });
    } finally {
      try {
        (authSocket.readyState === import_ws.default.OPEN || authSocket.readyState === import_ws.default.CONNECTING) && authSocket.close();
      } catch {
      }
    }
    return out;
  }
  subscribeTick(symbol, cb) {
    return this.ensureSymbolSubscribed(symbol).catch(() => {
    }), this.tickListeners.has(symbol) || this.tickListeners.set(symbol, /* @__PURE__ */ new Set()), this.tickListeners.get(symbol).add(cb), () => {
      this.tickListeners.get(symbol)?.delete(cb);
    };
  }
  onStatusChange(cb) {
    return this.statusListeners.add(cb), () => {
      this.statusListeners.delete(cb);
    };
  }
}, derivGateway = new DerivMarketGateway();

// src/server/workers/tradeSettler.ts
var SETTLEMENT_POLL_CONCURRENCY_CAP = 5, PRE_EXPIRY_LEEWAY_MS = 2e3, STUCK_OPEN_TIMEOUT_MS = 5 * 6e4, UNCERTAIN_RECONCILE_INTERVAL_MS = 5 * 6e4, settlingInFlight = !1, lastUncertainReconcileAt = 0, tradePollBackoff = /* @__PURE__ */ new Map();
async function runWithConcurrencyLimit(limit, tasks) {
  if (tasks.length === 0) return [];
  let results = new Array(tasks.length), cursor = 0;
  async function worker() {
    for (; cursor < tasks.length; ) {
      let idx = cursor++;
      results[idx] = await tasks[idx]();
    }
  }
  let workers = Array.from({ length: Math.min(limit, tasks.length) }, () => worker());
  return await Promise.all(workers), results;
}
function getEffectiveExpiryMs(trade) {
  if (trade.expiresAt) {
    let expMs = new Date(trade.expiresAt).getTime();
    if (Number.isFinite(expMs)) return expMs;
  }
  let openedMs = new Date(trade.openedAt).getTime();
  return Number.isFinite(openedMs) ? openedMs : Date.now();
}
async function finalizeResolvedTrade(params) {
  let settledAt = params.settledAt || (/* @__PURE__ */ new Date()).toISOString(), updated = store.transitionTradeStatusAtomic(params.trade.id, params.expectedStatuses, (current) => ({
    ...current,
    status: params.finalStatus,
    payout: params.finalPayout,
    profit: params.finalProfit,
    markupEstimate: params.finalProfit === 0 && params.finalPayout === current.stake && current.accountMode === "real" ? 0 : current.markupEstimate,
    exitSpot: params.exitSpot ?? current.exitSpot,
    settledAt
  }));
  return updated ? await settleTradeInPrisma(updated, params.expectedStatuses) ? (tradePollBackoff.delete(updated.id), updated.botId && store.updateBotFromSettlement(updated.userId, updated.botId, params.finalStatus, params.finalProfit), store.addNotification(
    updated.userId,
    "TRADE_SETTLEMENT",
    `Contract Settled (${params.finalStatus})`,
    `${updated.symbol} ${updated.contractType} closed with ${params.finalProfit >= 0 ? "+" : ""}${params.finalProfit.toFixed(2)} PnL on ${updated.accountLoginId}.`
  ), store.addAuditLog({
    userId: updated.userId,
    actorId: params.actorId,
    action: params.auditAction,
    resourceType: "trade",
    resourceId: updated.id,
    metadata: {
      symbol: updated.symbol,
      status: updated.status,
      profit: updated.profit,
      accountMode: updated.accountMode
    }
  }), !0) : (logger.warn("Skipped duplicate trade settlement side effects after DB CAS mismatch", {
    tradeId: updated.id,
    status: params.finalStatus
  }), !1) : !1;
}
async function reconcileUncertainTradesOnce(options) {
  let now = Date.now();
  if (!options?.force && now - lastUncertainReconcileAt < UNCERTAIN_RECONCILE_INTERVAL_MS)
    return 0;
  let uncertainTrades = store.listTrades().filter((t) => t.status === "UNCERTAIN" && !!t.contractId);
  if (lastUncertainReconcileAt = now, uncertainTrades.length === 0) return 0;
  let groups = /* @__PURE__ */ new Map();
  for (let trade of uncertainTrades) {
    if (!getSafeDerivConnection(trade.userId).connected) continue;
    let key = `${trade.userId}::${trade.accountLoginId}`, list = groups.get(key) || [];
    list.push(trade), groups.set(key, list);
  }
  let reconciledCount = 0, syncedUsers = /* @__PURE__ */ new Set(), tasks = Array.from(groups.values()).map((groupTrades) => async () => {
    let sample = groupTrades[0], contractIds = groupTrades.map((t) => t.contractId).filter(Boolean), oldestOpenedMs = groupTrades.reduce(
      (min, t) => Math.min(min, new Date(t.openedAt).getTime() || now),
      now
    ), resolvedMap;
    try {
      resolvedMap = await derivGateway.reconcileContractsViaProfitTableOrStatement({
        userId: sample.userId,
        accountLoginId: sample.accountLoginId,
        contractIds,
        dateFromEpoch: Math.max(0, Math.floor((oldestOpenedMs - 10 * 6e4) / 1e3))
      });
    } catch (err) {
      logger.warn("Slow reconciliation check for UNCERTAIN trades failed", {
        userId: sample.userId,
        accountLoginId: sample.accountLoginId,
        error: err instanceof Error ? err.message : "Unknown reconciliation error"
      });
      return;
    }
    for (let trade of groupTrades) {
      let rec = trade.contractId ? resolvedMap[trade.contractId] : void 0;
      if (!rec) continue;
      await finalizeResolvedTrade({
        trade,
        expectedStatuses: ["UNCERTAIN"],
        finalStatus: rec.status,
        finalPayout: rec.payout,
        finalProfit: rec.profit,
        settledAt: rec.settledAt,
        actorId: "system_reconciler",
        auditAction: "TRADE_RECONCILED"
      }) && (reconciledCount += 1, syncedUsers.add(trade.userId));
    }
  });
  await runWithConcurrencyLimit(SETTLEMENT_POLL_CONCURRENCY_CAP, tasks);
  for (let userId of syncedUsers)
    invalidateDerivBalanceCache(userId), syncDerivConnectionAccounts(userId).catch(() => {
    });
  return reconciledCount;
}
async function settleOpenTradesOnce() {
  if (settlingInFlight) return 0;
  settlingInFlight = !0;
  let settledCount = 0;
  try {
    let now = Date.now(), openTrades = store.listTrades().filter((t) => t.status === "OPEN" && !!t.contractId), groups = /* @__PURE__ */ new Map();
    for (let trade of openTrades) {
      let expiresMs = getEffectiveExpiryMs(trade);
      if (now > expiresMs + STUCK_OPEN_TIMEOUT_MS) {
        let marked = store.transitionTradeStatusAtomic(trade.id, ["OPEN"], (current) => ({
          ...current,
          status: "UNCERTAIN"
        }));
        if (marked) {
          let dbMarked = await settleTradeInPrisma(marked, ["OPEN"]);
          tradePollBackoff.delete(trade.id), dbMarked && (store.addNotification(
            trade.userId,
            "TRADE_SETTLEMENT",
            "Contract Status Pending Verification",
            `${trade.symbol} ${trade.contractType} exceeded expected expiry without final confirmation and was queued for ledger reconciliation.`
          ), store.addAuditLog({
            userId: trade.userId,
            actorId: "system_settler",
            action: "TRADE_MARKED_UNCERTAIN",
            resourceType: "trade",
            resourceId: trade.id,
            metadata: {
              symbol: trade.symbol,
              expiresAt: trade.expiresAt || trade.openedAt
            }
          }));
        }
        continue;
      }
      if (trade.expiresAt && now < expiresMs - PRE_EXPIRY_LEEWAY_MS)
        continue;
      let backoff = tradePollBackoff.get(trade.id);
      if (backoff && now < backoff.nextPollAt || !getSafeDerivConnection(trade.userId).connected) continue;
      let key = `${trade.userId}::${trade.accountLoginId}`, list = groups.get(key) || [];
      list.push(trade), groups.set(key, list);
    }
    let syncedUsers = /* @__PURE__ */ new Set(), pollTasks = Array.from(groups.values()).map((groupTrades) => async () => {
      let sample = groupTrades[0], contractIds = groupTrades.map((t) => t.contractId).filter(Boolean), snapshots;
      try {
        snapshots = await derivGateway.checkOpenContracts({
          userId: sample.userId,
          accountLoginId: sample.accountLoginId,
          contractIds
        });
      } catch (err) {
        logger.warn("Open trade settlement check failed", {
          userId: sample.userId,
          accountLoginId: sample.accountLoginId,
          error: err instanceof Error ? err.message : "Unknown settlement check error"
        });
        for (let t of groupTrades) {
          let attempts = (tradePollBackoff.get(t.id)?.attempts ?? 0) + 1, waitMs = Math.min(3e4, 2500 * Math.pow(1.6, attempts)) + Math.floor(Math.random() * 600);
          tradePollBackoff.set(t.id, { attempts, nextPollAt: Date.now() + waitMs });
        }
        return;
      }
      for (let trade of groupTrades) {
        let poc = trade.contractId ? snapshots[trade.contractId] : void 0;
        if (!poc || !poc.isSold) {
          let attempts = (tradePollBackoff.get(trade.id)?.attempts ?? 0) + 1, waitMs = Math.min(3e4, 2500 * Math.pow(1.6, attempts)) + Math.floor(Math.random() * 600);
          tradePollBackoff.set(trade.id, { attempts, nextPollAt: Date.now() + waitMs });
          continue;
        }
        let finalStatus;
        poc.status === "won" ? finalStatus = "WON" : poc.status === "lost" ? finalStatus = "LOST" : poc.status === "sold" ? finalStatus = "SOLD" : finalStatus = (poc.profit ?? (poc.sellPrice ?? 0) - trade.stake) > 0 ? "WON" : "LOST";
        let finalPayout = poc.sellPrice !== void 0 && Number.isFinite(poc.sellPrice) ? Number(poc.sellPrice.toFixed(2)) : finalStatus === "WON" ? Number((poc.payout ?? trade.payout).toFixed(2)) : 0, finalProfit = poc.profit !== void 0 && Number.isFinite(poc.profit) ? Number(poc.profit.toFixed(2)) : Number((finalPayout - trade.stake).toFixed(2));
        await finalizeResolvedTrade({
          trade,
          expectedStatuses: ["OPEN", "UNCERTAIN"],
          finalStatus,
          finalPayout,
          finalProfit,
          exitSpot: poc.exitSpot ?? poc.currentSpot ?? trade.exitSpot,
          actorId: "system_settler",
          auditAction: "TRADE_SETTLED"
        }) && (settledCount += 1, syncedUsers.add(trade.userId));
      }
    });
    await runWithConcurrencyLimit(SETTLEMENT_POLL_CONCURRENCY_CAP, pollTasks);
    for (let userId of syncedUsers)
      invalidateDerivBalanceCache(userId), syncDerivConnectionAccounts(userId).catch(() => {
      });
    let reconciled = await reconcileUncertainTradesOnce({ force: !1 });
    return settledCount + reconciled;
  } finally {
    settlingInFlight = !1;
  }
}
var TradeSettlerWorker = class {
  constructor() {
    this.timer = null;
  }
  startLoop(intervalMs = 2500) {
    this.timer || process.env.VITEST || (this.timer = setInterval(() => {
      settleOpenTradesOnce().catch(() => {
      });
    }, intervalMs));
  }
  stopLoop() {
    this.timer && (clearInterval(this.timer), this.timer = null);
  }
}, tradeSettler = new TradeSettlerWorker();

// src/server/services/indicators.ts
function computeSMA(values, period) {
  let out = new Array(values.length).fill(null);
  if (period <= 0) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++)
    sum += values[i], i >= period && (sum -= values[i - period]), i >= period - 1 && (out[i] = sum / period);
  return out;
}
function computeEMA(values, period) {
  let out = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  let k = 2 / (period + 1), seed = 0;
  for (let i = 0; i < period; i++) seed += values[i];
  let prev = seed / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++)
    prev = values[i] * k + prev * (1 - k), out[i] = prev;
  return out;
}
function computeRSI(closes, period = 14) {
  let out = new Array(closes.length).fill(null);
  if (period <= 0 || closes.length <= period) return out;
  let gainSum = 0, lossSum = 0;
  for (let i = 1; i <= period; i++) {
    let diff = closes[i] - closes[i - 1];
    diff >= 0 ? gainSum += diff : lossSum += Math.abs(diff);
  }
  let avgGain = gainSum / period, avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < closes.length; i++) {
    let diff = closes[i] - closes[i - 1], gain = diff > 0 ? diff : 0, loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period, avgLoss = (avgLoss * (period - 1) + loss) / period, out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}
function computeMACD(closes, fast = 12, slow = 26, signalPeriod = 9) {
  let emaFast = computeEMA(closes, fast), emaSlow = computeEMA(closes, slow), macdLine = closes.map(
    (_, i) => emaFast[i] !== null && emaSlow[i] !== null ? emaFast[i] - emaSlow[i] : null
  ), validStart = macdLine.findIndex((v) => v !== null), signalLine = new Array(closes.length).fill(null), histogram = new Array(closes.length).fill(null);
  if (validStart !== -1) {
    let slice = macdLine.slice(validStart).map((v) => v ?? 0), sigSlice = computeEMA(slice, signalPeriod);
    for (let i = 0; i < sigSlice.length; i++) {
      let idx = validStart + i;
      signalLine[idx] = sigSlice[i], macdLine[idx] !== null && sigSlice[i] !== null && (histogram[idx] = macdLine[idx] - sigSlice[i]);
    }
  }
  return { macd: macdLine, signal: signalLine, histogram };
}
function computeBollingerBands(closes, period = 20, multiplier = 2) {
  let middle = computeSMA(closes, period), upper = new Array(closes.length).fill(null), lower = new Array(closes.length).fill(null);
  for (let i = period - 1; i < closes.length; i++) {
    let mean = middle[i], variance = 0;
    for (let j = i - period + 1; j <= i; j++)
      variance += Math.pow(closes[j] - mean, 2);
    let std = Math.sqrt(variance / period);
    upper[i] = mean + multiplier * std, lower[i] = mean - multiplier * std;
  }
  return { upper, middle, lower };
}
function computeATR(candles, period = 14) {
  let out = new Array(candles.length).fill(null);
  if (candles.length <= period) return out;
  let trs = [candles[0].high - candles[0].low];
  for (let i = 1; i < candles.length; i++) {
    let prevClose = candles[i - 1].close, tr = Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - prevClose),
      Math.abs(candles[i].low - prevClose)
    );
    trs.push(tr);
  }
  let sum = 0;
  for (let i = 0; i < period; i++) sum += trs[i];
  let prevAtr = sum / period;
  out[period - 1] = prevAtr;
  for (let i = period; i < candles.length; i++)
    prevAtr = (prevAtr * (period - 1) + trs[i]) / period, out[i] = prevAtr;
  return out;
}
function computeStochastic(candles, kPeriod = 14, dPeriod = 3) {
  let k = new Array(candles.length).fill(null);
  for (let i = kPeriod - 1; i < candles.length; i++) {
    let low = 1 / 0, high = -1 / 0;
    for (let j = i - kPeriod + 1; j <= i; j++)
      candles[j].low < low && (low = candles[j].low), candles[j].high > high && (high = candles[j].high);
    let range = high - low;
    k[i] = range === 0 ? 50 : (candles[i].close - low) / range * 100;
  }
  let d = new Array(candles.length).fill(null);
  for (let i = kPeriod - 1 + dPeriod - 1; i < candles.length; i++) {
    let sum = 0, valid = !0;
    for (let j = i - dPeriod + 1; j <= i; j++) {
      if (k[j] === null) {
        valid = !1;
        break;
      }
      sum += k[j];
    }
    valid && (d[i] = sum / dPeriod);
  }
  return { k, d };
}
function computeVWAP(candles) {
  let out = new Array(candles.length).fill(null), cumulativeTypical = 0;
  for (let i = 0; i < candles.length; i++) {
    let tp = (candles[i].high + candles[i].low + candles[i].close) / 3;
    cumulativeTypical += tp, out[i] = cumulativeTypical / (i + 1);
  }
  return out;
}
function resolveSeriesAt(candlesSlice, name, period) {
  let closes = candlesSlice.map((c) => c.close);
  switch (name) {
    case "PRICE":
      return closes;
    case "SMA":
      return computeSMA(closes, Math.max(1, period));
    case "EMA":
      return computeEMA(closes, Math.max(1, period));
    case "RSI":
      return computeRSI(closes, Math.max(2, period));
    case "MACD":
      return computeMACD(closes).macd;
    case "BOLLINGER":
      return computeBollingerBands(closes, Math.max(2, period)).middle;
    case "ATR":
      return computeATR(candlesSlice, Math.max(2, period));
    case "STOCHASTIC":
      return computeStochastic(candlesSlice, Math.max(2, period)).k;
    case "VWAP":
      return computeVWAP(candlesSlice);
  }
}
function evaluateCondition(cond, causalCandles) {
  let idx = causalCandles.length - 1;
  if (idx < 1) return !1;
  let leftSeries = resolveSeriesAt(causalCandles, cond.leftIndicator, cond.leftPeriod), leftNow = leftSeries[idx], leftPrev = leftSeries[idx - 1];
  if (leftNow === null) return !1;
  let rightNow = null, rightPrev = null;
  if (cond.rightType === "VALUE")
    rightNow = cond.rightValue ?? 0, rightPrev = rightNow;
  else {
    let rightSeries = resolveSeriesAt(causalCandles, cond.rightIndicator || "EMA", cond.rightPeriod || 20);
    rightNow = rightSeries[idx], rightPrev = rightSeries[idx - 1];
  }
  if (rightNow === null) return !1;
  switch (cond.operator) {
    case "GT":
      return leftNow > rightNow;
    case "LT":
      return leftNow < rightNow;
    case "GTE":
      return leftNow >= rightNow;
    case "LTE":
      return leftNow <= rightNow;
    case "CROSSES_ABOVE":
      return leftPrev !== null && rightPrev !== null && leftPrev <= rightPrev && leftNow > rightNow;
    case "CROSSES_BELOW":
      return leftPrev !== null && rightPrev !== null && leftPrev >= rightPrev && leftNow < rightNow;
  }
}
function evaluateStrategySignalAtBar(dsl, allCandles, barIndex) {
  let causalSlice = allCandles.slice(0, barIndex + 1);
  if (causalSlice.length < 2 || dsl.entryConditions.length === 0)
    return { entryTriggered: !1, direction: "CALL" };
  let results = dsl.entryConditions.map((c) => evaluateCondition(c, causalSlice)), triggered = dsl.combinator === "AND" ? results.every(Boolean) : results.some(Boolean), direction = "CALL";
  if (dsl.contractDirection === "CALL" || dsl.contractDirection === "PUT")
    direction = dsl.contractDirection;
  else {
    let closes = causalSlice.map((c) => c.close), fastEma = computeEMA(closes, 9), slowEma = computeEMA(closes, 21), f = fastEma[fastEma.length - 1], s = slowEma[slowEma.length - 1];
    direction = f !== null && s !== null && f < s ? "PUT" : "CALL";
  }
  return { entryTriggered: triggered, direction };
}

// src/server/services/riskEngine.ts
function validateNoMartingaleConfig(rawConfig) {
  let forbiddenKeys = [
    "martingale",
    "martingaleMultiplier",
    "recoveryMultiplier",
    "lossMultiplier",
    "doubleOnLoss",
    "recoverLosses"
  ];
  for (let key of forbiddenKeys)
    if (key in rawConfig && rawConfig[key] !== void 0 && rawConfig[key] !== !1 && rawConfig[key] !== 0)
      return {
        valid: !1,
        reason: `Unsafe position sizing parameter "${key}" is prohibited. Martingale or loss-recovery stake escalation is blocked by QUANTIS Risk Policy.`
      };
  return { valid: !0 };
}
function evaluateTradeRisk(input) {
  let limits = store.getRiskLimit(input.userId), record = (allowed, ruleCode, reason) => (store.addRiskEvent({
    id: generateId("rsk"),
    userId: input.userId,
    botId: input.botId,
    decision: allowed ? "ALLOWED" : "BLOCKED",
    ruleCode,
    reason,
    symbol: input.symbol,
    stake: input.stake,
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  }), allowed || store.addNotification(input.userId, "RISK_ALERT", `Risk Check Blocked (${ruleCode})`, reason), { allowed, ruleCode, reason, limits });
  if (limits.emergencyStopActive)
    return record(!1, "EMERGENCY_STOP", "Emergency Stop is active. Reset risk locks before placing new trades.");
  if (!input.connectionConnected)
    return record(!1, "CONNECTION_REQUIRED", "Deriv account connection is not active.");
  if (input.executionSource === "AUTOMATED" && input.accountMode === "real" && !limits.realAutomationEnabled)
    return record(
      !1,
      "REAL_AUTOMATION_LOCKED",
      "Automated execution on Real Deriv accounts is locked until explicitly unlocked in Risk Controls."
    );
  if (!Number.isFinite(input.stake) || input.stake <= 0)
    return record(!1, "INVALID_STAKE", "Trade stake must be greater than zero.");
  if (input.stake > limits.maxStakePerTrade)
    return record(
      !1,
      "MAX_STAKE_EXCEEDED",
      `Stake $${input.stake.toFixed(2)} exceeds maximum allowed stake per trade ($${limits.maxStakePerTrade.toFixed(2)}).`
    );
  if (input.stake > input.accountBalance)
    return record(
      !1,
      "INSUFFICIENT_BALANCE",
      `Stake $${input.stake.toFixed(2)} exceeds active Deriv account balance ($${input.accountBalance.toFixed(2)}).`
    );
  let userTrades = store.listTrades(input.userId), todayStr = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10), dailyLoss = userTrades.filter((t) => t.openedAt.startsWith(todayStr) && t.profit < 0).reduce((acc, t) => acc + Math.abs(t.profit), 0);
  if (dailyLoss >= limits.maxDailyLoss)
    return record(
      !1,
      "MAX_DAILY_LOSS_REACHED",
      `Daily realized loss ($${dailyLoss.toFixed(2)}) reached daily limit ($${limits.maxDailyLoss.toFixed(2)}).`
    );
  let openTrades = userTrades.filter((t) => t.status === "OPEN" || t.status === "UNCERTAIN");
  if (openTrades.length >= limits.maxConcurrentTrades)
    return record(
      !1,
      "MAX_CONCURRENT_TRADES",
      `Open concurrent trades (${openTrades.length}) reached limit (${limits.maxConcurrentTrades}).`
    );
  let openExposure = openTrades.reduce((acc, t) => acc + t.stake, 0);
  if (openExposure + input.stake > limits.maxOpenExposure)
    return record(
      !1,
      "MAX_OPEN_EXPOSURE",
      `Projected open exposure ($${(openExposure + input.stake).toFixed(2)}) exceeds limit ($${limits.maxOpenExposure.toFixed(2)}).`
    );
  if (input.accountBalance > 0) {
    let netDaily = userTrades.filter((t) => t.openedAt.startsWith(todayStr)).reduce((acc, t) => acc + t.profit, 0);
    if (netDaily < 0) {
      let ddPct = Math.abs(netDaily) / (input.accountBalance + Math.abs(netDaily)) * 100;
      if (ddPct >= limits.maxDrawdownPct)
        return record(
          !1,
          "MAX_DRAWDOWN_EXCEEDED",
          `Session drawdown (${ddPct.toFixed(2)}%) exceeded threshold (${limits.maxDrawdownPct.toFixed(2)}%).`
        );
    }
  }
  let consecutiveLosses = input.consecutiveLossesOverride ?? 0;
  if (input.consecutiveLossesOverride === void 0) {
    for (let t of userTrades)
      if (t.status === "LOST") consecutiveLosses += 1;
      else if (t.status === "WON") break;
  }
  if (consecutiveLosses >= limits.maxConsecutiveLosses)
    return record(
      !1,
      "CONSECUTIVE_LOSS_LIMIT",
      `Consecutive losses (${consecutiveLosses}) reached risk cap (${limits.maxConsecutiveLosses}).`
    );
  if (input.executionSource === "AUTOMATED") {
    let utcHour = (/* @__PURE__ */ new Date()).getUTCHours(), start = limits.scheduleStartUtc, end = limits.scheduleEndUtc;
    if (!(start <= end ? utcHour >= start && utcHour <= end : utcHour >= start || utcHour <= end))
      return record(
        !1,
        "OUTSIDE_TRADING_HOURS",
        `Current UTC hour (${utcHour}:00) is outside permitted automation window (${start}:00-${end}:00 UTC).`
      );
    let latestAutoTrade = userTrades.find((t) => t.executionSource === "AUTOMATED");
    if (latestAutoTrade) {
      let elapsedSec = (Date.now() - new Date(latestAutoTrade.openedAt).getTime()) / 1e3;
      if (elapsedSec < limits.cooldownSeconds)
        return record(
          !1,
          "COOLDOWN_ACTIVE",
          `Automation cooldown active (${Math.ceil(limits.cooldownSeconds - elapsedSec)}s remaining).`
        );
    }
  }
  return record(!0, "OK", "Risk constraints satisfied.");
}
function activateEmergencyStop(userId, reason) {
  let updated = {
    ...store.getRiskLimit(userId),
    emergencyStopActive: !0,
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  store.saveRiskLimit(updated);
  let bots = store.listBots(userId);
  for (let bot of bots)
    (bot.state === "RUNNING" || bot.state === "READY" || bot.state === "PAUSED") && store.saveBot({
      ...bot,
      state: "RISK_LOCKED",
      haltReason: `Emergency Stop: ${reason}`,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    });
  return store.addRiskEvent({
    id: generateId("rsk"),
    userId,
    decision: "BLOCKED",
    ruleCode: "EMERGENCY_STOP_TRIGGERED",
    reason,
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  }), store.addNotification(userId, "RISK_ALERT", "Emergency Stop Activated", reason), updated;
}
function computeMartingaleProgression(baseStake, multiplier, maxSteps) {
  let safeBase = Number.isFinite(baseStake) && baseStake > 0 ? baseStake : 1, safeMult = Number.isFinite(multiplier) && multiplier >= 1.1 ? multiplier : 2, safeSteps = Math.max(0, Math.min(5, Math.floor(maxSteps))), rows = [], cumulative = 0;
  for (let step = 0; step <= safeSteps; step++) {
    let stake = Number((safeBase * Math.pow(safeMult, step)).toFixed(2));
    cumulative = Number((cumulative + stake).toFixed(2)), rows.push({ step, stake, cumulativeExposure: cumulative });
  }
  return rows;
}
function validateBotMartingaleConfig(config) {
  if (!config.useMartingale)
    return { valid: !0 };
  if (config.martingaleAcknowledged !== !0)
    return {
      valid: !1,
      reason: "Explicit risk acknowledgement checkbox is required before enabling Martingale on a bot."
    };
  let mult = Number(config.martingaleMultiplier);
  if (!Number.isFinite(mult) || mult < 1.1 || mult > 3)
    return {
      valid: !1,
      reason: "Martingale multiplier must be between 1.1x and 3.0x."
    };
  let steps = Number(config.maxMartingaleSteps);
  return !Number.isInteger(steps) || steps < 1 || steps > 5 ? {
    valid: !1,
    reason: "Martingale step cap must be an integer between 1 and 5 steps."
  } : { valid: !0 };
}
function validateBotRiskBounds(userId, config) {
  let limits = store.getRiskLimit(userId);
  if (config.stake <= 0) return { valid: !1, reason: "Stake must be greater than zero." };
  if (config.stake > limits.maxStakePerTrade)
    return {
      valid: !1,
      reason: `Bot stake ($${config.stake}) exceeds global Max Stake Per Trade ($${limits.maxStakePerTrade}).`
    };
  let mg = validateBotMartingaleConfig(config);
  if (!mg.valid) return mg;
  if (config.useMartingale) {
    let progression = computeMartingaleProgression(
      config.stake,
      config.martingaleMultiplier || 2,
      config.maxMartingaleSteps || 2
    ), worstCase = progression[progression.length - 1];
    if (worstCase.stake > limits.maxStakePerTrade)
      return {
        valid: !1,
        reason: `Martingale max-step stake ($${worstCase.stake.toFixed(2)}) exceeds your Max Stake Per Trade ($${limits.maxStakePerTrade.toFixed(2)}). Reduce steps or multiplier.`
      };
    if (worstCase.cumulativeExposure > limits.maxOpenExposure && worstCase.cumulativeExposure > limits.maxDailyLoss)
      return {
        valid: !1,
        reason: `Martingale worst-case cumulative exposure ($${worstCase.cumulativeExposure.toFixed(2)}) exceeds daily loss/exposure risk bounds ($${limits.maxDailyLoss.toFixed(2)}).`
      };
  }
  return { valid: !0 };
}

// src/server/services/backtestEngine.ts
var STRATEGY_TEMPLATES = [
  {
    key: "MA_CROSSOVER",
    name: "Moving Average Crossover",
    category: "Trend Following",
    description: "Triggers when a fast EMA(9) crosses above or below a slower EMA(21) baseline.",
    dsl: {
      combinator: "AND",
      timeframe: "60",
      contractDirection: "AUTO",
      duration: 5,
      durationUnit: "t",
      entryConditions: [
        {
          id: "ma_cross_1",
          leftIndicator: "EMA",
          leftPeriod: 9,
          operator: "CROSSES_ABOVE",
          rightType: "INDICATOR",
          rightIndicator: "EMA",
          rightPeriod: 21
        }
      ],
      exitConditions: []
    }
  },
  {
    key: "RSI_REVERSAL",
    name: "RSI Mean Reversion",
    category: "Mean Reversion",
    description: "Detects oversold exhaustion when RSI(14) drops below 30 before mean recovery.",
    dsl: {
      combinator: "AND",
      timeframe: "60",
      contractDirection: "CALL",
      duration: 5,
      durationUnit: "t",
      entryConditions: [
        {
          id: "rsi_1",
          leftIndicator: "RSI",
          leftPeriod: 14,
          operator: "LT",
          rightType: "VALUE",
          rightValue: 30
        }
      ],
      exitConditions: []
    }
  },
  {
    key: "MACD_MOMENTUM",
    name: "MACD Momentum Impulse",
    category: "Momentum",
    description: "Enters when MACD turns positive above zero and price holds above EMA(20).",
    dsl: {
      combinator: "AND",
      timeframe: "300",
      contractDirection: "CALL",
      duration: 2,
      durationUnit: "m",
      entryConditions: [
        {
          id: "macd_1",
          leftIndicator: "MACD",
          leftPeriod: 12,
          operator: "GT",
          rightType: "VALUE",
          rightValue: 0
        },
        {
          id: "macd_2",
          leftIndicator: "PRICE",
          leftPeriod: 1,
          operator: "GT",
          rightType: "INDICATOR",
          rightIndicator: "EMA",
          rightPeriod: 20
        }
      ],
      exitConditions: []
    }
  },
  {
    key: "BOLLINGER_BANDS",
    name: "Bollinger Midband Pullback",
    category: "Volatility Mean Reversion",
    description: "Monitors price crossing back above the 20-period Bollinger baseline while RSI stays balanced.",
    dsl: {
      combinator: "AND",
      timeframe: "60",
      contractDirection: "CALL",
      duration: 5,
      durationUnit: "t",
      entryConditions: [
        {
          id: "bb_1",
          leftIndicator: "PRICE",
          leftPeriod: 1,
          operator: "CROSSES_ABOVE",
          rightType: "INDICATOR",
          rightIndicator: "BOLLINGER",
          rightPeriod: 20
        }
      ],
      exitConditions: []
    }
  },
  {
    key: "TREND_FOLLOWING",
    name: "EMA + VWAP Trend Alignment",
    category: "Trend Following",
    description: "Requires price above VWAP and fast SMA(10) above slow SMA(30) for directional continuation.",
    dsl: {
      combinator: "AND",
      timeframe: "300",
      contractDirection: "CALL",
      duration: 3,
      durationUnit: "m",
      entryConditions: [
        {
          id: "tf_1",
          leftIndicator: "PRICE",
          leftPeriod: 1,
          operator: "GT",
          rightType: "INDICATOR",
          rightIndicator: "VWAP",
          rightPeriod: 1
        },
        {
          id: "tf_2",
          leftIndicator: "SMA",
          leftPeriod: 10,
          operator: "GT",
          rightType: "INDICATOR",
          rightIndicator: "SMA",
          rightPeriod: 30
        }
      ],
      exitConditions: []
    }
  },
  {
    key: "BREAKOUT",
    name: "Volatility Breakout Filter",
    category: "Breakout",
    description: "Captures directional breaks above SMA(50) supported by elevated Stochastic momentum.",
    dsl: {
      combinator: "AND",
      timeframe: "900",
      contractDirection: "CALL",
      duration: 5,
      durationUnit: "m",
      entryConditions: [
        {
          id: "brk_1",
          leftIndicator: "PRICE",
          leftPeriod: 1,
          operator: "CROSSES_ABOVE",
          rightType: "INDICATOR",
          rightIndicator: "SMA",
          rightPeriod: 50
        },
        {
          id: "brk_2",
          leftIndicator: "STOCHASTIC",
          leftPeriod: 14,
          operator: "GT",
          rightType: "VALUE",
          rightValue: 60
        }
      ],
      exitConditions: []
    }
  },
  {
    key: "VOLATILITY_BASED",
    name: "ATR Regime Expansion",
    category: "Volatility Regime",
    description: "Filters entries to active ATR(14) expansion regimes paired with EMA(12) trend direction.",
    dsl: {
      combinator: "AND",
      timeframe: "300",
      contractDirection: "AUTO",
      duration: 2,
      durationUnit: "m",
      entryConditions: [
        {
          id: "vol_1",
          leftIndicator: "ATR",
          leftPeriod: 14,
          operator: "GT",
          rightType: "VALUE",
          rightValue: 0.05
        },
        {
          id: "vol_2",
          leftIndicator: "PRICE",
          leftPeriod: 1,
          operator: "GT",
          rightType: "INDICATOR",
          rightIndicator: "EMA",
          rightPeriod: 12
        }
      ],
      exitConditions: []
    }
  },
  {
    key: "MULTI_INDICATOR",
    name: "Multi-Factor Quant Consensus",
    category: "Multi-Factor",
    description: "Combines EMA trend alignment, RSI confirmation band, and VWAP positioning.",
    dsl: {
      combinator: "AND",
      timeframe: "60",
      contractDirection: "CALL",
      duration: 1,
      durationUnit: "m",
      entryConditions: [
        {
          id: "multi_1",
          leftIndicator: "EMA",
          leftPeriod: 8,
          operator: "GT",
          rightType: "INDICATOR",
          rightIndicator: "EMA",
          rightPeriod: 21
        },
        {
          id: "multi_2",
          leftIndicator: "RSI",
          leftPeriod: 14,
          operator: "GTE",
          rightType: "VALUE",
          rightValue: 52
        },
        {
          id: "multi_3",
          leftIndicator: "PRICE",
          leftPeriod: 1,
          operator: "GT",
          rightType: "INDICATOR",
          rightIndicator: "VWAP",
          rightPeriod: 1
        }
      ],
      exitConditions: []
    }
  },
  {
    key: "CUSTOM_RULE",
    name: "Custom Declarative Builder",
    category: "Custom",
    description: "Build your own declarative AND/OR rule set from validated technical indicators.",
    dsl: {
      combinator: "AND",
      timeframe: "60",
      contractDirection: "CALL",
      duration: 5,
      durationUnit: "t",
      entryConditions: [
        {
          id: "cust_1",
          leftIndicator: "RSI",
          leftPeriod: 14,
          operator: "LT",
          rightType: "VALUE",
          rightValue: 35
        }
      ],
      exitConditions: []
    }
  }
];
function summarizeTrades(trades, initialCapital) {
  let equity = initialCapital, peak = initialCapital, maxDdUsd = 0, maxDdPct = 0, wins = 0, losses = 0, grossProfit = 0, grossLoss = 0, currentStreak = 0, maxStreak = 0, returns = [];
  for (let t of trades) {
    equity += t.pnl, equity > peak && (peak = equity);
    let dd = peak - equity;
    dd > maxDdUsd && (maxDdUsd = dd);
    let ddPct = peak > 0 ? dd / peak * 100 : 0;
    ddPct > maxDdPct && (maxDdPct = ddPct), t.pnl >= 0 ? (wins += 1, grossProfit += t.pnl, currentStreak = 0) : (losses += 1, grossLoss += Math.abs(t.pnl), currentStreak += 1, currentStreak > maxStreak && (maxStreak = currentStreak)), returns.push(t.pnl / Math.max(1, initialCapital));
  }
  let sharpe = 0;
  if (returns.length > 1) {
    let mean = returns.reduce((a, b) => a + b, 0) / returns.length, variance = returns.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / (returns.length - 1), std = Math.sqrt(variance);
    sharpe = std > 0 ? mean / std * Math.sqrt(returns.length) : 0;
  }
  let total = trades.length;
  return {
    totalTrades: total,
    wins,
    losses,
    winRatePct: total > 0 ? Number((wins / total * 100).toFixed(2)) : 0,
    netProfit: Number((equity - initialCapital).toFixed(2)),
    grossProfit: Number(grossProfit.toFixed(2)),
    grossLoss: Number(grossLoss.toFixed(2)),
    profitFactor: grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(2)) : grossProfit > 0 ? 99 : 0,
    maxDrawdownUsd: Number(maxDdUsd.toFixed(2)),
    maxDrawdownPct: Number(maxDdPct.toFixed(2)),
    sharpeRatio: Number(sharpe.toFixed(2)),
    maxConsecutiveLosses: maxStreak,
    finalBalance: Number(equity.toFixed(2))
  };
}
function runCausalBacktest(params) {
  let {
    candles,
    dsl,
    initialCapital = 1e3,
    stake = 10,
    payoutRate = 0.88,
    holdBars = 2,
    outOfSampleRatio = 0.3
  } = params;
  if (candles.length < 30)
    throw new Error("At least 30 historical candles are required for statistical backtesting.");
  let warmup = 26, step = Math.max(1, holdBars), simulatedTrades = [], equityCurve = [], runningEquity = initialCapital, i = warmup;
  for (; i + step < candles.length; ) {
    let signal = evaluateStrategySignalAtBar(dsl, candles, i);
    if (signal.entryTriggered) {
      let entryBar = candles[i + 1], exitBar = candles[i + step], won = signal.direction === "CALL" ? exitBar.close > entryBar.open : exitBar.close < entryBar.open, pnl = won ? Number((stake * payoutRate).toFixed(2)) : -stake;
      runningEquity = Number((runningEquity + pnl).toFixed(2)), simulatedTrades.push({
        barIndex: i,
        entryTime: entryBar.time,
        exitTime: exitBar.time,
        direction: signal.direction,
        entryPrice: entryBar.open,
        exitPrice: exitBar.close,
        stake,
        pnl,
        outcome: won ? "WIN" : "LOSS"
      }), equityCurve.push({ time: exitBar.time, equity: runningEquity }), i += step + 1;
    } else
      i += 1;
  }
  equityCurve.length === 0 && equityCurve.push({ time: candles[candles.length - 1].time, equity: initialCapital });
  let splitBar = Math.floor(candles.length * (1 - outOfSampleRatio)), inSampleTrades = simulatedTrades.filter((t) => t.barIndex < splitBar), outSampleTrades = simulatedTrades.filter((t) => t.barIndex >= splitBar), foldCount = 3, foldSize = Math.floor((candles.length - warmup) / foldCount), walkForwardFolds = [];
  for (let f = 0; f < foldCount; f++) {
    let startBar = warmup + f * foldSize, endBar = f === foldCount - 1 ? candles.length - 1 : startBar + foldSize - 1, foldTrades = simulatedTrades.filter((t) => t.barIndex >= startBar && t.barIndex <= endBar), foldMetrics = summarizeTrades(foldTrades, initialCapital);
    walkForwardFolds.push({
      fold: f + 1,
      bars: endBar - startBar + 1,
      trades: foldMetrics.totalTrades,
      netProfit: foldMetrics.netProfit,
      winRatePct: foldMetrics.winRatePct
    });
  }
  return {
    isSimulated: !0,
    disclaimer: "Simulated historical backtest. Past or simulated performance does not guarantee future execution results.",
    barsEvaluated: candles.length,
    initialCapital,
    stake,
    payoutRate,
    metrics: summarizeTrades(simulatedTrades, initialCapital),
    inSampleMetrics: summarizeTrades(inSampleTrades, initialCapital),
    outOfSampleMetrics: summarizeTrades(outSampleTrades, initialCapital),
    walkForwardFolds,
    equityCurve,
    trades: simulatedTrades.slice(-200)
  };
}

// src/server/workers/botEngine.ts
var ALLOWED_TRANSITIONS = {
  DRAFT: ["VALIDATING", "READY", "STOPPED"],
  VALIDATING: ["READY", "FAILED", "RISK_LOCKED"],
  READY: ["RUNNING", "STOPPED", "PAUSED", "REQUIRES_REAUTHORIZATION", "RISK_LOCKED"],
  RUNNING: ["PAUSED", "STOPPING", "STOPPED", "FAILED", "REQUIRES_REAUTHORIZATION", "RISK_LOCKED", "MARKET_UNAVAILABLE"],
  PAUSED: ["RUNNING", "STOPPING", "STOPPED", "RISK_LOCKED"],
  STOPPING: ["STOPPED"],
  STOPPED: ["VALIDATING", "READY", "RUNNING"],
  FAILED: ["VALIDATING", "READY", "STOPPED"],
  REQUIRES_REAUTHORIZATION: ["VALIDATING", "READY", "STOPPED"],
  RISK_LOCKED: ["VALIDATING", "READY", "STOPPED"],
  MARKET_UNAVAILABLE: ["RUNNING", "PAUSED", "STOPPED"]
}, BotWorkerEngine = class {
  constructor() {
    this.timer = null;
    this.isTicking = !1;
    this.lastBarExecuted = /* @__PURE__ */ new Map();
  }
  startLoop(intervalMs = 8e3) {
    this.timer || process.env.VITEST || (this.timer = setInterval(() => {
      this.tick().catch(() => {
      });
    }, intervalMs));
  }
  stopLoop() {
    this.timer && (clearInterval(this.timer), this.timer = null);
  }
  transitionBotState(userId, botId, targetState, reason) {
    let bot = store.getBot(userId, botId);
    if (!bot) throw new Error("Bot not found.");
    let allowed = ALLOWED_TRANSITIONS[bot.state] || [];
    if (bot.state !== targetState && !allowed.includes(targetState))
      throw new Error(`Invalid bot state transition from ${bot.state} to ${targetState}.`);
    if (targetState === "RUNNING") {
      let conn = getSafeDerivConnection(userId);
      if (!bot.config.paperMode && !conn.connected) {
        let reauth = {
          ...bot,
          state: "REQUIRES_REAUTHORIZATION",
          haltReason: "Connect your Deriv account before activating this live bot (or enable Paper Simulation mode).",
          updatedAt: (/* @__PURE__ */ new Date()).toISOString()
        };
        throw store.saveBot(reauth), new Error("Deriv account connection required before starting live bot.");
      }
      let boundsCheck = validateBotRiskBounds(userId, bot.config);
      if (!boundsCheck.valid)
        throw new Error(boundsCheck.reason || "Bot violates configured risk bounds.");
      let limits = store.getRiskLimit(userId);
      if (limits.emergencyStopActive)
        throw new Error("Emergency Stop is active in Risk Controls.");
      if (!bot.config.paperMode && bot.config.accountMode === "real" && !limits.realAutomationEnabled)
        throw new Error("Real-account automation is locked in Risk Controls.");
    }
    let updated = {
      ...bot,
      state: targetState,
      haltReason: reason ?? (targetState === "RUNNING" ? void 0 : bot.haltReason),
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    return store.saveBot(updated), store.addAuditLog({
      userId,
      actorId: userId,
      action: `BOT_STATE_${targetState}`,
      resourceType: "bot",
      resourceId: bot.id,
      metadata: { symbol: bot.config.symbol, reason, paperMode: !!bot.config.paperMode }
    }), (targetState === "RUNNING" || targetState === "STOPPED" || targetState === "RISK_LOCKED") && store.addNotification(
      userId,
      "BOT_STATUS",
      `Bot ${bot.config.name}: ${targetState}`,
      reason || `Automation state updated to ${targetState}.`
    ), updated;
  }
  async tick() {
    if (!this.isTicking) {
      this.isTicking = !0;
      try {
        let runningBots = store.listBots().filter((b) => b.state === "RUNNING");
        for (let bot of runningBots)
          await this.processBotCycle(bot).catch(() => {
          });
      } finally {
        this.isTicking = !1;
      }
    }
  }
  async processBotCycle(bot) {
    let conn = getSafeDerivConnection(bot.userId);
    if (!bot.config.paperMode && !conn.connected) {
      store.saveBot({
        ...bot,
        state: "REQUIRES_REAUTHORIZATION",
        haltReason: "Deriv authorization expired or disconnected.",
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      }), store.addNotification(
        bot.userId,
        "BOT_STATUS",
        `Bot Paused: ${bot.config.name}`,
        "Deriv connection lost. Reconnect to resume automated execution."
      );
      return;
    }
    let activeAccount = conn.accounts.find((a) => a.loginId === bot.config.accountLoginId) || conn.accounts.find((a) => a.accountType === bot.config.accountMode) || conn.accounts[0];
    if (!bot.config.paperMode && !activeAccount) {
      store.saveBot({
        ...bot,
        state: "REQUIRES_REAUTHORIZATION",
        haltReason: "Configured Deriv account was not found on connection.",
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      });
      return;
    }
    if (!bot.config.paperMode && activeAccount && (activeAccount.accountType !== "demo" && activeAccount.accountType !== "real" || activeAccount.balance === null || !Number.isFinite(activeAccount.balance) || !activeAccount.currency)) {
      syncDerivConnectionAccounts(bot.userId).catch(() => {
      });
      return;
    }
    if (bot.tradesCount >= bot.config.maxTradesPerSession) {
      store.saveBot({
        ...bot,
        state: "STOPPED",
        haltReason: `Session trade cap (${bot.config.maxTradesPerSession}) reached.`,
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      });
      return;
    }
    let granularity = Number(bot.config.dsl.timeframe) || 60, { candles, source } = await derivGateway.getCandles(bot.config.symbol, granularity, 120), liveTick = derivGateway.getTick(bot.config.symbol), symbolStale = derivGateway.isSymbolStale(bot.config.symbol) && !(liveTick && Date.now() - liveTick.receivedAt <= 2e4);
    if (source !== "DERIV_LIVE" || candles.length < 30 || symbolStale)
      return;
    let latestClosedBarIndex = candles.length - 2, latestBarTime = candles[latestClosedBarIndex].time;
    if (this.lastBarExecuted.get(bot.id) === latestBarTime)
      return;
    let signal = evaluateStrategySignalAtBar(bot.config.dsl, candles, latestClosedBarIndex);
    if (!signal.entryTriggered)
      return;
    let direction = bot.config.dsl.contractDirection === "AUTO" ? signal.direction : bot.config.contractType;
    if (bot.config.paperMode) {
      this.lastBarExecuted.set(bot.id, latestBarTime);
      let entrySpot = candles[candles.length - 1].close, nextCount = (bot.paperTradesCount || 0) + 1;
      store.saveBot({
        ...bot,
        paperTradesCount: nextCount,
        lastExecutionAt: (/* @__PURE__ */ new Date()).toISOString(),
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      }), bot.config.notifyOnTrade && store.addNotification(
        bot.userId,
        "TRADE_EXECUTION",
        `Paper Signal (${bot.config.symbol})`,
        `${bot.config.name} simulated ${direction} @ ${entrySpot.toFixed(4)} ($${bot.config.stake.toFixed(2)} stake).`
      );
      return;
    }
    let accountType = activeAccount.accountType, accountCurrency = activeAccount.currency, accountBalance = activeAccount.balance, risk = evaluateTradeRisk({
      userId: bot.userId,
      botId: bot.id,
      symbol: bot.config.symbol,
      stake: bot.config.stake,
      accountMode: accountType,
      executionSource: "AUTOMATED",
      accountBalance,
      connectionConnected: conn.connected,
      consecutiveLossesOverride: bot.consecutiveLosses
    });
    if (!risk.allowed) {
      (risk.ruleCode === "EMERGENCY_STOP" || risk.ruleCode === "MAX_DAILY_LOSS_REACHED" || risk.ruleCode === "MAX_DRAWDOWN_EXCEEDED" || risk.ruleCode === "CONSECUTIVE_LOSS_LIMIT" || risk.ruleCode === "REAL_AUTOMATION_LOCKED") && store.saveBot({
        ...bot,
        state: "RISK_LOCKED",
        haltReason: risk.reason,
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      });
      return;
    }
    this.lastBarExecuted.set(bot.id, latestBarTime);
    let tradeId = generateId("trd"), openedAt = (/* @__PURE__ */ new Date()).toISOString(), pendingTrade = {
      id: tradeId,
      userId: bot.userId,
      botId: bot.id,
      strategyId: bot.config.strategyId,
      accountLoginId: activeAccount.loginId,
      accountMode: accountType,
      symbol: bot.config.symbol,
      contractType: direction,
      stake: bot.config.stake,
      currency: accountCurrency,
      payout: 0,
      profit: 0,
      status: "OPEN",
      executionSource: "AUTOMATED",
      openedAt,
      expiresAt: computeTradeExpiresAt(openedAt, bot.config.dsl.duration, bot.config.dsl.durationUnit, bot.config.symbol)
    };
    try {
      let exec = await derivGateway.executeContractOrder({
        userId: bot.userId,
        accountLoginId: activeAccount.loginId,
        accountMode: accountType,
        symbol: bot.config.symbol,
        contractType: direction,
        stake: bot.config.stake,
        duration: bot.config.dsl.duration,
        durationUnit: bot.config.dsl.durationUnit,
        currency: accountCurrency
      });
      store.saveTrade({
        ...pendingTrade,
        contractId: exec.contractId,
        transactionRef: exec.transactionRef,
        buyPrice: exec.buyPrice,
        markupPct: exec.markupPct,
        markupEstimate: exec.markupEstimate,
        payout: exec.payout,
        entrySpot: exec.entrySpot
      }), store.incrementBotTradesCount(bot.userId, bot.id), bot.config.notifyOnTrade && store.addNotification(
        bot.userId,
        "TRADE_EXECUTION",
        `Automated ${direction} Opened`,
        `${bot.config.name} opened ${direction} on ${bot.config.symbol} (${bot.config.stake.toFixed(2)} ${accountCurrency}).`
      ), syncDerivConnectionAccounts(bot.userId).catch(() => {
      });
    } catch (err) {
      let message = err instanceof Error ? err.message : "Automated execution error.", isAuthErr = err instanceof DerivApiAuthError;
      store.saveTrade({
        ...pendingTrade,
        status: isAuthErr ? "FAILED" : "UNCERTAIN",
        markupPct: 0,
        markupEstimate: 0
      });
      let latestBot = store.getBot(bot.userId, bot.id) || bot;
      store.saveBot({
        ...latestBot,
        state: isAuthErr ? "REQUIRES_REAUTHORIZATION" : "FAILED",
        haltReason: message,
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      }), store.addNotification(bot.userId, "BOT_STATUS", `Bot Error: ${bot.config.name}`, message);
    }
  }
}, botEngine = new BotWorkerEngine();

// src/server/services/financialLedger.ts
var import_crypto8 = __toESM(require("crypto"), 1);
var ALLOWED_WALLET_TYPES = ["main", "p2p", "partner", "payment_agent"], WALLET_CACHE_TTL_MS = 3e4, walletsCache = /* @__PURE__ */ new Map(), inFlightWallets = /* @__PURE__ */ new Map(), walletTxCache = /* @__PURE__ */ new Map(), inFlightWalletTx = /* @__PURE__ */ new Map();
function isWalletTransfersEnabled() {
  return process.env.ENABLE_WALLET_TRANSFERS === "true";
}
function getCashierLinks() {
  let sanitizeBase = (raw, fallback) => {
    let val = raw?.trim();
    if (!val) return fallback;
    try {
      let parsed = new URL(val);
      return parsed.protocol !== "https:" && parsed.protocol !== "http:" ? fallback : `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "") || fallback;
    } catch {
      return fallback;
    }
  }, homeUrl = "https://home.deriv.com";
  return {
    depositUrl: sanitizeBase(process.env.VITE_DERIV_DEPOSIT_URL, homeUrl),
    withdrawUrl: sanitizeBase(process.env.VITE_DERIV_WITHDRAW_URL, homeUrl),
    homeUrl
  };
}
function getWalletSummaryForUser(userId) {
  let conn = getSafeDerivConnection(userId), openTrades = store.listTrades(userId).filter((t) => t.status === "OPEN" || t.status === "UNCERTAIN");
  return conn.accounts.length === 0 ? [] : conn.accounts.map((acc) => {
    let reservedBalance = openTrades.filter((t) => t.accountLoginId === acc.loginId).reduce((sum, t) => sum + t.stake, 0), availableBalance = acc.balance !== null && Number.isFinite(acc.balance) ? Math.max(0, Number((acc.balance - reservedBalance).toFixed(6))) : null;
    return {
      accountLoginId: acc.loginId,
      accountType: acc.accountType,
      currency: acc.currency,
      availableBalance,
      reservedBalance: Number(reservedBalance.toFixed(6)),
      tradingAccountBalance: acc.balance !== null && Number.isFinite(acc.balance) ? Number(acc.balance.toFixed(6)) : null
    };
  });
}
function assertPaymentScope(userId) {
  let conn = getSafeDerivConnection(userId);
  if (conn.scopes.length > 0 && !conn.scopes.includes("payment"))
    throw new Error("Deriv authorization is missing the required payment scope. Reconnect Deriv.");
}
async function fetchDerivWallets(userId, options) {
  if (!options?.forceRefresh) {
    let cached = walletsCache.get(userId);
    if (cached && Date.now() - cached.fetchedAt < WALLET_CACHE_TTL_MS)
      return { wallets: cached.wallets, cached: !0 };
  }
  let pending = inFlightWallets.get(userId);
  if (pending)
    return { wallets: await pending, cached: !0 };
  let flight = (async () => {
    let accessToken = await ensureValidDerivAccessToken(userId);
    assertPaymentScope(userId);
    let cfg = getDerivOAuthConfig(), resp = await fetch(`${cfg.apiRootUrl}/wallet/v1/wallets`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json"
      }
    });
    if (resp.status === 401 || resp.status === 403)
      throw handleDerivTokenExpired(userId, `Deriv rejected wallet API token (${resp.status}).`), new DerivApiAuthError(resp.status, "Deriv authorization expired; reconnect Deriv.");
    if (!resp.ok)
      throw new Error(`Deriv wallets endpoint returned HTTP ${resp.status}.`);
    let json = await resp.json(), { wallets } = parseDerivWalletsPayload(json);
    return walletsCache.set(userId, { wallets, fetchedAt: Date.now() }), wallets;
  })();
  inFlightWallets.set(userId, flight);
  try {
    return { wallets: await flight, cached: !1 };
  } finally {
    inFlightWallets.delete(userId);
  }
}
async function fetchDerivWalletTransactions(userId, params) {
  let walletType = ALLOWED_WALLET_TYPES.includes(
    params.walletType || "main"
  ) && params.walletType || "main", url = new URL(`${getDerivOAuthConfig().apiRootUrl}/wallet/v1/transactions/${walletType}`);
  if (params.currency?.trim() && url.searchParams.set("transaction_currency", params.currency.trim().toUpperCase()), params.startDateTime?.trim() && url.searchParams.set("start_date_time", params.startDateTime.trim()), params.endDateTime?.trim() && url.searchParams.set("end_date_time", params.endDateTime.trim()), typeof params.perPage == "number" && Number.isFinite(params.perPage)) {
    let clamped = Math.min(1e3, Math.max(100, Math.floor(params.perPage)));
    url.searchParams.set("per_page", String(clamped));
  }
  params.pageCursor?.trim() && url.searchParams.set("page_cursor", params.pageCursor.trim());
  let cacheKey = `${userId}::${url.pathname}${url.search}`;
  if (!params.forceRefresh) {
    let cached = walletTxCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < WALLET_CACHE_TTL_MS)
      return {
        transactions: cached.transactions,
        nextCursor: cached.nextCursor,
        cached: !0
      };
  }
  let pending = inFlightWalletTx.get(cacheKey);
  if (pending)
    return { ...await pending, cached: !0 };
  let flight = (async () => {
    let accessToken = await ensureValidDerivAccessToken(userId);
    assertPaymentScope(userId);
    let resp = await fetch(url.toString(), {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json"
      }
    });
    if (resp.status === 401 || resp.status === 403)
      throw handleDerivTokenExpired(userId, `Deriv rejected wallet transactions token (${resp.status}).`), new DerivApiAuthError(resp.status, "Deriv authorization expired; reconnect Deriv.");
    if (!resp.ok)
      throw new Error(`Deriv wallet transactions returned HTTP ${resp.status}.`);
    let json = await resp.json(), parsed = parseDerivWalletTransactionsPayload(json, walletType);
    return walletTxCache.set(cacheKey, { ...parsed, fetchedAt: Date.now() }), parsed;
  })();
  inFlightWalletTx.set(cacheKey, flight);
  try {
    return { ...await flight, cached: !1 };
  } finally {
    inFlightWalletTx.delete(cacheKey);
  }
}
function invalidateWalletCacheForUser(userId) {
  if (!userId) {
    walletsCache.clear(), walletTxCache.clear();
    return;
  }
  walletsCache.delete(userId);
  for (let key of Array.from(walletTxCache.keys()))
    key.startsWith(`${userId}::`) && walletTxCache.delete(key);
}
function assertTransfersFeatureEnabled() {
  if (!isWalletTransfersEnabled())
    throw new Error("Own-account wallet transfers are disabled on this deployment.");
}
async function assertOwnAccountOrWalletIds(userId, ids) {
  let conn = getSafeDerivConnection(userId), ownedIds = new Set(conn.accounts.map((a) => a.loginId));
  try {
    let { wallets } = await fetchDerivWallets(userId);
    for (let w of wallets)
      ownedIds.add(w.walletId);
  } catch {
  }
  for (let id of ids)
    if (!ownedIds.has(id))
      throw new Error(`Transfer endpoint ID "${id}" does not belong to your authorized Deriv profile.`);
}
async function fetchDerivExchangeRate(userId, params) {
  assertTransfersFeatureEnabled();
  let accessToken = await ensureValidDerivAccessToken(userId);
  assertPaymentScope(userId);
  let cfg = getDerivOAuthConfig(), url = new URL(`${cfg.apiRootUrl}/wallet/v1/exchange-rate`);
  url.searchParams.set("source_currency", params.sourceCurrency.trim().toUpperCase()), url.searchParams.set("destination_currency", params.destinationCurrency.trim().toUpperCase());
  let resp = await fetch(url.toString(), {
    method: "GET",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json"
    }
  });
  if (resp.status === 401 || resp.status === 403)
    throw handleDerivTokenExpired(userId, `Deriv rejected exchange-rate token (${resp.status}).`), new DerivApiAuthError(resp.status, "Deriv authorization expired; reconnect Deriv.");
  if (!resp.ok)
    throw new Error(`Deriv exchange-rate returned HTTP ${resp.status}.`);
  let json = await resp.json();
  return parseDerivExchangeRatePayload(json);
}
async function validateDerivTransfer(userId, payload) {
  assertTransfersFeatureEnabled();
  let accessToken = await ensureValidDerivAccessToken(userId);
  assertPaymentScope(userId), await assertOwnAccountOrWalletIds(userId, [payload.fromAccount, payload.toAccount]);
  let cfg = getDerivOAuthConfig(), requestId = payload.requestId || import_crypto8.default.randomUUID(), resp = await fetch(`${cfg.apiRootUrl}/wallet/v1/transfers/validate`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify({
      request_id: requestId,
      from_account: payload.fromAccount,
      to_account: payload.toAccount,
      amount: String(payload.amount),
      currency: payload.currency.trim().toUpperCase()
    })
  });
  if (resp.status === 401 || resp.status === 403)
    throw handleDerivTokenExpired(userId, `Deriv rejected transfer validate token (${resp.status}).`), new DerivApiAuthError(resp.status, "Deriv authorization expired; reconnect Deriv.");
  let body = await resp.json().catch(() => ({}));
  if (!resp.ok)
    throw new Error(body?.error?.message || `Deriv transfer validation failed (${resp.status}).`);
  return { valid: !0, data: body.data ?? body };
}
async function executeDerivTransfer(userId, payload) {
  assertTransfersFeatureEnabled();
  let accessToken = await ensureValidDerivAccessToken(userId);
  assertPaymentScope(userId), await assertOwnAccountOrWalletIds(userId, [payload.fromAccount, payload.toAccount]);
  let cfg = getDerivOAuthConfig(), requestId = payload.requestId || import_crypto8.default.randomUUID(), sourceCurr = payload.currency.trim().toUpperCase(), destCurr = payload.destinationCurrency?.trim().toUpperCase() || sourceCurr, isExchange = !!(payload.rateToken || destCurr !== sourceCurr), path3 = payload.platformTransfer ? "/wallet/v1/transfers/platforms" : isExchange ? "/wallet/v1/transfers/exchange" : "/wallet/v1/transfers", reqBody = {
    request_id: requestId,
    from_account: payload.fromAccount,
    to_account: payload.toAccount,
    amount: String(payload.amount),
    currency: sourceCurr,
    ...isExchange && payload.rateToken ? { rate_token: payload.rateToken } : {},
    ...isExchange && destCurr !== sourceCurr ? { destination_currency: destCurr } : {}
  }, resp = await fetch(`${cfg.apiRootUrl}${path3}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify(reqBody)
  });
  if (resp.status === 401 || resp.status === 403)
    throw handleDerivTokenExpired(userId, `Deriv rejected transfer token (${resp.status}).`), new DerivApiAuthError(resp.status, "Deriv authorization expired; reconnect Deriv.");
  let body = await resp.json().catch(() => ({}));
  if (!resp.ok)
    throw new Error(body?.error?.message || `Deriv transfer failed (${resp.status}).`);
  return invalidateWalletCacheForUser(userId), invalidateDerivBalanceCache(userId), store.addNotification(
    userId,
    "TRANSFER_UPDATE",
    "Wallet Transfer Submitted",
    `Submitted transfer of ${payload.amount} ${sourceCurr} from ${payload.fromAccount} to ${payload.toAccount}.`
  ), store.addAuditLog({
    userId,
    actorId: userId,
    action: "DERIV_WALLET_TRANSFER_EXECUTED",
    resourceType: "wallet_transfer",
    resourceId: requestId,
    metadata: {
      fromAccount: payload.fromAccount,
      toAccount: payload.toAccount,
      amount: String(payload.amount),
      currency: sourceCurr,
      endpoint: path3
    }
  }), { requestId, data: body.data ?? body };
}
async function exportTransactionsCsv(userId, walletType = "main") {
  let { transactions } = await fetchDerivWalletTransactions(userId, { walletType }), header = ["ID", "Wallet", "Date", "Type", "Currency", "Amount", "Status", "Reference", "Description"], sanitizeCell = (raw) => {
    let str = String(raw ?? "");
    return `"${(/^[=+\-@\t\r]/.test(str) ? `'${str}` : str).replace(/"/g, '""')}"`;
  }, lines = transactions.map(
    (r) => [
      r.id,
      r.walletType,
      r.createdAt || "",
      r.txType,
      r.currency || "",
      r.amount || "",
      r.status || "",
      r.referenceId || "",
      r.description || ""
    ].map(sanitizeCell).join(",")
  );
  return [header.join(","), ...lines].join(`
`);
}

// src/server/services/aiAssistant.ts
var import_genai = require("@google/genai");

// src/server/services/marketIntelligence.ts
function lastNonNull(arr) {
  for (let i = arr.length - 1; i >= 0; i--)
    if (arr[i] !== null && Number.isFinite(arr[i])) return arr[i];
  return null;
}
async function scanSingleInstrument(symbol, granularity = 60) {
  let meta = derivGateway.getActiveSymbols().find((s) => s.symbol === symbol), tick = derivGateway.getTick(symbol), gatewayStatus = derivGateway.getStatus(), displayName = meta?.displayName || symbol, marketDisplayName = meta?.marketDisplayName || "Derived", scannedAt = (/* @__PURE__ */ new Date()).toISOString();
  await derivGateway.ensureSymbolSubscribed(symbol).catch(() => {
  });
  let { candles, source } = await derivGateway.getCandles(symbol, granularity, 80);
  if (source === "UNAVAILABLE" || candles.length < 30)
    return {
      symbol,
      displayName,
      marketDisplayName,
      timeframe: `${granularity}s`,
      quote: tick?.quote ?? null,
      classification: gatewayStatus.stale ? "Stale data" : "Insufficient data",
      summary: source === "UNAVAILABLE" ? "Live historical candles are currently unavailable from Deriv WebSocket." : `Only ${candles.length} closed candle(s) retrieved; minimum 30 required for reliable indicator evaluation.`,
      invalidationLevel: null,
      indicators: {
        rsi14: null,
        ema9: null,
        ema21: null,
        sma20: null,
        atr14: null,
        macdHistogram: null
      },
      scannedAt
    };
  let closes = candles.map((c) => c.close), rsi14 = lastNonNull(computeRSI(closes, 14)), ema9Series = computeEMA(closes, 9), ema21Series = computeEMA(closes, 21), sma20Series = computeSMA(closes, 20), atrSeries = computeATR(candles, 14), macd = computeMACD(closes), ema9 = lastNonNull(ema9Series), ema21 = lastNonNull(ema21Series), sma20 = lastNonNull(sma20Series), atr14 = lastNonNull(atrSeries), macdHistogram = lastNonNull(macd.histogram), latestClose = closes[closes.length - 1], quote = tick?.quote ?? latestClose;
  if (derivGateway.isSymbolStale(symbol) && !(tick && Date.now() - tick.receivedAt <= 2e4))
    return {
      symbol,
      displayName,
      marketDisplayName,
      timeframe: `${granularity}s`,
      quote,
      classification: "Stale data",
      summary: "Last live tick is older than 20s; technical readings reflect the latest cached candles.",
      invalidationLevel: null,
      indicators: {
        rsi14: rsi14 !== null ? Number(rsi14.toFixed(2)) : null,
        ema9: ema9 !== null ? Number(ema9.toFixed(4)) : null,
        ema21: ema21 !== null ? Number(ema21.toFixed(4)) : null,
        sma20: sma20 !== null ? Number(sma20.toFixed(4)) : null,
        atr14: atr14 !== null ? Number(atr14.toFixed(4)) : null,
        macdHistogram: macdHistogram !== null ? Number(macdHistogram.toFixed(5)) : null
      },
      scannedAt
    };
  let classification = "Neutral", reasons = [], invalidationLevel = null, bullEma = ema9 !== null && ema21 !== null && ema9 > ema21, bearEma = ema9 !== null && ema21 !== null && ema9 < ema21, bullRsi = rsi14 !== null && rsi14 >= 52 && rsi14 <= 72, bearRsi = rsi14 !== null && rsi14 <= 48 && rsi14 >= 28, oversoldBounce = rsi14 !== null && rsi14 < 30, overboughtFade = rsi14 !== null && rsi14 > 70, bullMacd = macdHistogram !== null && macdHistogram > 0, bearMacd = macdHistogram !== null && macdHistogram < 0;
  return bullEma && (bullRsi || bullMacd) || oversoldBounce && bullMacd ? (classification = "Bullish", bullEma && reasons.push(`EMA(9) (${ema9.toFixed(2)}) above EMA(21) (${ema21.toFixed(2)})`), rsi14 !== null && reasons.push(`RSI(14) at ${rsi14.toFixed(1)}`), bullMacd && reasons.push("positive MACD histogram"), invalidationLevel = atr14 !== null ? Number((latestClose - atr14 * 1.5).toFixed(4)) : null) : bearEma && (bearRsi || bearMacd) || overboughtFade && bearMacd ? (classification = "Bearish", bearEma && reasons.push(`EMA(9) (${ema9.toFixed(2)}) below EMA(21) (${ema21.toFixed(2)})`), rsi14 !== null && reasons.push(`RSI(14) at ${rsi14.toFixed(1)}`), bearMacd && reasons.push("negative MACD histogram"), invalidationLevel = atr14 !== null ? Number((latestClose + atr14 * 1.5).toFixed(4)) : null) : (reasons.push("mixed trend alignment across EMA(9/21) and MACD"), rsi14 !== null && reasons.push(`RSI(14) neutral at ${rsi14.toFixed(1)}`)), {
    symbol,
    displayName,
    marketDisplayName,
    timeframe: `${granularity}s`,
    quote: Number(quote.toFixed(meta && meta.pip < 1e-3 ? 4 : 2)),
    classification,
    summary: `Observed ${reasons.join(", ")}.`,
    invalidationLevel,
    indicators: {
      rsi14: rsi14 !== null ? Number(rsi14.toFixed(2)) : null,
      ema9: ema9 !== null ? Number(ema9.toFixed(4)) : null,
      ema21: ema21 !== null ? Number(ema21.toFixed(4)) : null,
      sma20: sma20 !== null ? Number(sma20.toFixed(4)) : null,
      atr14: atr14 !== null ? Number(atr14.toFixed(4)) : null,
      macdHistogram: macdHistogram !== null ? Number(macdHistogram.toFixed(5)) : null
    },
    scannedAt
  };
}
async function runSmartScan(params) {
  let defaultTargets = ["R_100", "R_75", "1HZ100V", "frxEURUSD", "frxXAUUSD", "cryBTCUSD"], list = (params?.symbols && params.symbols.length > 0 ? params.symbols : defaultTargets).slice(0, 10), granularity = params?.granularity || 60, results = await Promise.all(list.map((sym) => scanSingleInstrument(sym, granularity))), status = derivGateway.getStatus();
  return {
    results,
    gatewayState: status.state,
    stale: status.stale,
    scannedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
}
async function evaluateSignalsLifecycle(granularity = 60) {
  let targets = ["R_100", "R_75", "1HZ100V", "frxEURUSD", "frxXAUUSD", "cryBTCUSD"], scans = await Promise.all(targets.map((s) => scanSingleInstrument(s, granularity))), existing = store.listSignals(), now = Date.now(), nowIso = new Date(now).toISOString();
  for (let sig of existing) {
    if (sig.state === "INVALIDATED" || sig.state === "EXPIRED" || sig.state === "COMPLETED")
      continue;
    if (now > new Date(sig.expiresAt).getTime()) {
      store.upsertSignal({ ...sig, state: "EXPIRED", updatedAt: nowIso });
      continue;
    }
    let match = scans.find((sc) => sc.symbol === sig.symbol);
    if (!(!match || match.quote === null)) {
      if (sig.invalidationLevel !== void 0 && (sig.direction === "CALL" && match.quote <= sig.invalidationLevel || sig.direction === "PUT" && match.quote >= sig.invalidationLevel)) {
        store.upsertSignal({ ...sig, state: "INVALIDATED", updatedAt: nowIso });
        continue;
      }
      sig.state === "DETECTED" && match.classification === sig.classification ? store.upsertSignal({ ...sig, state: "CONFIRMED", updatedAt: nowIso }) : sig.state === "CONFIRMED" && match.classification === sig.classification ? store.upsertSignal({ ...sig, state: "ACTIVE", updatedAt: nowIso }) : sig.state === "ACTIVE" && sig.entryPrice && sig.indicators.atr14 && (sig.direction === "CALL" && match.quote >= sig.entryPrice + sig.indicators.atr14 || sig.direction === "PUT" && match.quote <= sig.entryPrice - sig.indicators.atr14) && store.upsertSignal({ ...sig, state: "COMPLETED", updatedAt: nowIso });
    }
  }
  let latestAll = store.listSignals();
  for (let scan of scans) {
    if (scan.classification !== "Bullish" && scan.classification !== "Bearish") continue;
    let direction = scan.classification === "Bullish" ? "CALL" : "PUT";
    if (!latestAll.some(
      (s) => s.symbol === scan.symbol && s.direction === direction && (s.state === "DETECTED" || s.state === "CONFIRMED" || s.state === "ACTIVE")
    ) && scan.quote !== null) {
      let ruleName = scan.indicators.ema9 !== null && scan.indicators.ema21 !== null ? "EMA 9/21 + RSI/MACD Alignment" : "RSI / MACD Momentum";
      store.upsertSignal({
        id: generateId("sig"),
        symbol: scan.symbol,
        displayName: scan.displayName,
        timeframe: scan.timeframe,
        direction,
        classification: scan.classification,
        state: "DETECTED",
        ruleName,
        rationale: scan.summary,
        entryPrice: scan.quote,
        invalidationLevel: scan.invalidationLevel ?? void 0,
        indicators: {
          rsi14: scan.indicators.rsi14,
          ema9: scan.indicators.ema9,
          ema21: scan.indicators.ema21,
          macdHist: scan.indicators.macdHistogram,
          atr14: scan.indicators.atr14
        },
        detectedAt: nowIso,
        updatedAt: nowIso,
        expiresAt: new Date(now + 2700 * 1e3).toISOString()
      });
    }
  }
  return store.listSignals();
}
function isWithinQuietHours(userId, now = /* @__PURE__ */ new Date()) {
  let prefs = store.getPreferences(userId);
  if (!prefs.quietHoursEnabled) return !1;
  let start = prefs.quietStartUtc ?? 22, end = prefs.quietEndUtc ?? 6, hour = now.getUTCHours();
  return start <= end ? hour >= start && hour < end : hour >= start || hour < end;
}
async function evaluateMarketAlertsForUser(userId) {
  let alerts = store.listMarketAlerts(userId), triggeredCount = 0, quiet = isWithinQuietHours(userId);
  for (let alert of alerts) {
    if (!alert.active) continue;
    let tick = derivGateway.getTick(alert.symbol);
    if (derivGateway.isSymbolStale(alert.symbol) && !(tick && Date.now() - tick.receivedAt <= 2e4)) continue;
    let met = !1, detail = "";
    if (alert.conditionType === "PRICE_ABOVE" && tick && tick.quote >= alert.threshold)
      met = !0, detail = `${alert.symbol} reached ${tick.quote.toFixed(4)} (>= ${alert.threshold}).`;
    else if (alert.conditionType === "PRICE_BELOW" && tick && tick.quote <= alert.threshold)
      met = !0, detail = `${alert.symbol} dropped to ${tick.quote.toFixed(4)} (<= ${alert.threshold}).`;
    else if (alert.conditionType === "RSI_ABOVE" || alert.conditionType === "RSI_BELOW" || alert.conditionType === "VOLATILITY_SPIKE") {
      let scan = await scanSingleInstrument(alert.symbol, 60), rsi = scan.indicators.rsi14, atr = scan.indicators.atr14;
      alert.conditionType === "RSI_ABOVE" && rsi !== null && rsi >= alert.threshold ? (met = !0, detail = `${alert.symbol} RSI(14) reached ${rsi.toFixed(2)} (>= ${alert.threshold}).`) : alert.conditionType === "RSI_BELOW" && rsi !== null && rsi <= alert.threshold ? (met = !0, detail = `${alert.symbol} RSI(14) fell to ${rsi.toFixed(2)} (<= ${alert.threshold}).`) : alert.conditionType === "VOLATILITY_SPIKE" && atr !== null && scan.quote && atr / scan.quote * 100 >= alert.threshold && (met = !0, detail = `${alert.symbol} ATR volatility reached ${(atr / scan.quote * 100).toFixed(3)}% (>= ${alert.threshold}%).`);
    }
    met && (alert.lastTriggeredAt && Date.now() - new Date(alert.lastTriggeredAt).getTime() < 3e5 || (triggeredCount += 1, store.saveMarketAlert({
      ...alert,
      lastTriggeredAt: (/* @__PURE__ */ new Date()).toISOString()
    }), quiet || store.addNotification(
      userId,
      "RISK_ALERT",
      `Market Alert: ${alert.symbol}`,
      detail
    )));
  }
  return { alerts: store.listMarketAlerts(userId), triggeredCount };
}
async function generateDailyBriefing(userId) {
  let gateway = derivGateway.getStatus(), watchlist = userId ? store.getWatchlist(userId).slice(0, 5) : ["R_100", "R_75", "1HZ100V", "frxEURUSD", "frxXAUUSD", "cryBTCUSD"].slice(0, 5), scans = await runSmartScan({ symbols: watchlist, granularity: 60 }), trades = userId ? store.listTrades(userId) : [], today = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10), todayTrades = trades.filter((t) => t.openedAt.startsWith(today)), todayPnl = todayTrades.reduce((sum, t) => sum + t.profit, 0), bots = userId ? store.listBots(userId) : [], bullishCount = scans.results.filter((r) => r.classification === "Bullish").length, bearishCount = scans.results.filter((r) => r.classification === "Bearish").length;
  return {
    generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
    feedState: gateway.state,
    stale: gateway.stale,
    watchlistCount: watchlist.length,
    regimeSummary: scans.results.every((r) => r.classification === "Insufficient data" || r.classification === "Stale data") ? "Awaiting sufficient live Deriv candle history for multi-symbol briefing." : `Across ${scans.results.length} watched instruments: ${bullishCount} Bullish, ${bearishCount} Bearish, ${scans.results.length - bullishCount - bearishCount} Neutral/Pending.`,
    sessionSummary: {
      tradesToday: todayTrades.length,
      netPnlToday: Number(todayPnl.toFixed(2)),
      runningBots: bots.filter((b) => b.state === "RUNNING").length,
      totalBots: bots.length
    },
    highlights: scans.results.slice(0, 4)
  };
}

// src/server/services/aiAssistant.ts
function isAiConfigured() {
  return !!(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0);
}
function createGeminiClient() {
  return new import_genai.GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build"
      }
    }
  });
}
async function runQuantisAiQuery(params) {
  if (!isAiConfigured())
    throw Object.assign(
      new Error("AI Assistant is unavailable because GEMINI_API_KEY is not configured on the server."),
      { code: "AI_NOT_CONFIGURED", statusCode: 503 }
    );
  let sub = store.getSubscription(params.userId), entitlements = getPlanEntitlements(sub.planId);
  if (store.getAiUsage(params.userId) >= entitlements.aiDailyQuota)
    throw Object.assign(
      new Error(`Daily AI query quota (${entitlements.aiDailyQuota}) reached for the ${entitlements.name} plan.`),
      { code: "AI_QUOTA_EXCEEDED", statusCode: 429 }
    );
  let user = store.findUserById(params.userId), conn = getSafeDerivConnection(params.userId), risk = store.getRiskLimit(params.userId), trades = store.listTrades(params.userId).slice(0, 20), bots = store.listBots(params.userId), focusSymbol = params.symbol || store.getPreferences(params.userId).defaultSymbol || "R_100", liveScan = await scanSingleInstrument(focusSymbol, 60).catch(() => null), gatewayStatus = derivGateway.getStatus(), closedTrades = trades.filter((t) => t.status === "WON" || t.status === "LOST" || t.status === "SOLD"), netPnl = closedTrades.reduce((s, t) => s + t.profit, 0), wins = closedTrades.filter((t) => t.profit > 0).length, contextSnapshot = {
    traderName: user?.fullName || conn.activeLoginId || "Unavailable",
    plan: entitlements.name,
    currentWorkspaceRoute: params.context?.route || "/app",
    currentWorkspacePage: params.context?.pageTitle || "Workspace",
    symbolFocus: focusSymbol,
    marketFeedState: gatewayStatus.state,
    marketDataStale: gatewayStatus.stale,
    liveInstrumentAnalysis: liveScan,
    derivConnected: conn.connected,
    derivStatus: conn.status,
    activeAccountType: conn.accountType || "Unavailable",
    activeCurrency: conn.currency || "Unavailable",
    activeBalance: conn.balance ?? null,
    riskLimits: {
      maxStakePerTrade: risk.maxStakePerTrade,
      maxDailyLoss: risk.maxDailyLoss,
      maxDrawdownPct: risk.maxDrawdownPct,
      emergencyStopActive: risk.emergencyStopActive,
      realAutomationEnabled: risk.realAutomationEnabled
    },
    recentTradingSummary: {
      sampleSize: closedTrades.length,
      wins,
      netPnl: Number(netPnl.toFixed(2))
    },
    activeBotsCount: bots.filter((b) => b.state === "RUNNING").length,
    totalBotsCount: bots.length
  }, ai = createGeminiClient(), model = "gemini-4-hydrogen", response = await ai.models.generateContent({
    model,
    contents: [
      {
        role: "user",
        parts: [
          {
            text: `You are QUANTIS Quantitative Intelligence Assistant.
Rules:
- Ground every number strictly in the provided account, market feed, and trading context JSON. Never invent balances, trades, win rates, confidence percentages, or guaranteed returns.
- If liveInstrumentAnalysis shows "Insufficient data" or "Stale data", state that transparently.
- Never advise martingale, loss-recovery doubling, or bypassing risk limits.
- Clearly distinguish historical/simulated concepts from live real-money execution.
- Keep responses concise, structured, analytical, and actionable.

Workspace & Live Market Context:
${JSON.stringify(contextSnapshot, null, 2)}

User Question:
${params.prompt}`
          }
        ]
      }
    ]
  }), newUsage = store.incrementAiUsage(params.userId), answer = response.text?.trim() || "Unable to generate analysis for this request.";
  return store.addAuditLog({
    userId: params.userId,
    actorId: params.userId,
    action: "AI_ASSISTANT_QUERY",
    resourceType: "ai_assistant",
    metadata: { model, symbol: focusSymbol, route: params.context?.route }
  }), {
    answer,
    model,
    remainingQuota: Math.max(0, entitlements.aiDailyQuota - newUsage),
    groundedSymbol: focusSymbol
  };
}
async function runJournalCoach(userId) {
  let trades = store.listTrades(userId), entries = store.listJournalEntries(userId), risk = store.getRiskLimit(userId), settled = trades.filter((t) => t.status === "WON" || t.status === "LOST" || t.status === "SOLD"), wins = settled.filter((t) => t.profit > 0), netPnl = settled.reduce((s, t) => s + t.profit, 0), winRatePct = settled.length > 0 ? Number((wins.length / settled.length * 100).toFixed(1)) : 0, tagCounts = {};
  for (let e of entries) {
    let tag = e.strategyTag || "General";
    tagCounts[tag] = (tagCounts[tag] || 0) + 1;
  }
  let topStrategyTag = Object.entries(tagCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || null, metrics = {
    totalTrades: trades.length,
    settledTrades: settled.length,
    winRatePct,
    netPnl: Number(netPnl.toFixed(2)),
    journalEntriesCount: entries.length,
    topStrategyTag
  }, sub = store.getSubscription(userId), entitlements = getPlanEntitlements(sub.planId), used = store.getAiUsage(userId);
  if (isAiConfigured() && used < entitlements.aiDailyQuota)
    try {
      let response = await createGeminiClient().models.generateContent({
        model: "gemini-4-hydrogen",
        contents: [
          {
            role: "user",
            parts: [
              {
                text: `You are QUANTIS Performance & Discipline Coach.
Analyze the trader's verified journal and trade stats below. Ground all observations strictly in the numbers provided. Do not invent data or encourage martingale/increasing stakes after losses. Provide 3 concise, actionable discipline & risk observations.

Metrics:
${JSON.stringify(metrics, null, 2)}

Risk Limits:
${JSON.stringify({ maxStakePerTrade: risk.maxStakePerTrade, maxDailyLoss: risk.maxDailyLoss, maxConsecutiveLosses: risk.maxConsecutiveLosses })}

Recent Journal Notes (up to 5):
${JSON.stringify(entries.slice(0, 5).map((e) => ({ title: e.title, tag: e.strategyTag, marketObservation: e.marketObservation, reflection: e.reflection })), null, 2)}`
              }
            ]
          }
        ]
      });
      store.incrementAiUsage(userId);
      let text = response.text?.trim();
      if (text)
        return { summary: text, source: "AI", metrics };
    } catch {
    }
  return {
    summary: settled.length === 0 && entries.length === 0 ? "No settled trades or journal entries recorded yet. Log your trade setups, market regime notes, and post-trade reflections to build an objective discipline baseline." : `Recorded ${entries.length} journal note(s) and ${settled.length} settled trade(s) with a ${winRatePct}% win rate and $${metrics.netPnl.toFixed(2)} net P&L. Global cap remains $${risk.maxStakePerTrade.toFixed(2)} max stake and $${risk.maxDailyLoss.toFixed(2)} max daily loss.${topStrategyTag ? ` Most documented strategy tag: ${topStrategyTag}.` : ""}`,
    source: "DETERMINISTIC",
    metrics
  };
}

// src/server/services/notifications.ts
function getNotificationDeliveryStatus() {
  return {
    emailConfigured: !!(process.env.RESEND_API_KEY || process.env.SMTP_HOST && process.env.SMTP_USER),
    telegramConfigured: !!process.env.TELEGRAM_BOT_TOKEN
  };
}

// server.ts
var SESSION_COOKIE = "quantis_session", OAUTH_BIND_COOKIE = "quantis_oauth_bind", RATE_BUCKETS = /* @__PURE__ */ new Map(), runtimeReadiness = {
  hydrationAttempted: !1,
  hydrationComplete: !1,
  dbConnected: !1,
  hydratedUsers: 0,
  openTrades: 0,
  runningBots: 0,
  migrationsVerified: !1,
  lastError: null
};
async function getRateLimitKey(req) {
  let claims = req.auth || await extractSessionAsync(req);
  return claims?.userId ? `user:${claims.userId}:${req.path}` : `ip:${req.ip || "unknown"}:${req.path}`;
}
async function isWithinRateLimit(key, maxHits, windowMs) {
  let distResult = await checkDistributedRateLimitInPrisma(key, maxHits, windowMs).catch(() => null);
  if (distResult !== null)
    return distResult;
  let now = Date.now(), bucket = RATE_BUCKETS.get(key);
  return !bucket || now > bucket.resetAt ? (RATE_BUCKETS.set(key, { count: 1, resetAt: now + windowMs }), !0) : bucket.count >= maxHits ? !1 : (bucket.count += 1, !0);
}
function rateLimit(maxHits, windowMs) {
  return async (req, res, next) => {
    if (process.env.VITEST && process.env.ENABLE_RATE_LIMIT_TEST !== "true")
      return next();
    let key = await getRateLimitKey(req);
    if (!await isWithinRateLimit(key, maxHits, windowMs)) {
      res.status(429).json({ error: "Too many requests. Please wait a moment and retry.", code: "RATE_LIMITED" });
      return;
    }
    next();
  };
}
function getAllowedAppOrigins() {
  let candidates = [
    process.env.APP_URL,
    process.env.NEXT_PUBLIC_SITE_URL,
    process.env.FRONTEND_ORIGIN,
    ...(process.env.ALLOWED_CORS_ORIGINS || "").split(",")
  ].map((v) => v?.trim()).filter((v) => !!v), out = [];
  for (let c of candidates)
    try {
      out.push(new URL(c).origin);
    } catch {
    }
  return Array.from(new Set(out));
}
function getRequestOrigin(req) {
  let protoHeader = req.headers["x-forwarded-proto"], proto = typeof protoHeader == "string" ? protoHeader.split(",")[0].trim() : req.protocol || "http", hostHeader = req.headers["x-forwarded-host"] || req.headers.host, rawHost = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader, host = rawHost ? rawHost.split(",")[0].trim() : "", envOrigins = getAllowedAppOrigins(), envHosts = envOrigins.map((o) => {
    try {
      return new URL(o).host.toLowerCase();
    } catch {
      return "";
    }
  });
  if (host && /^[a-z0-9.-]+(:\d{1,5})?$/i.test(host)) {
    let hostname = host.split(":")[0].toLowerCase();
    if (hostname === "localhost" || hostname === "127.0.0.1" || hostname.endsWith(".vercel.app") || envHosts.includes(host.toLowerCase()) || envHosts.length === 0)
      return `${proto === "https" ? "https" : "http"}://${host}`;
  }
  return envOrigins[0] ? envOrigins[0] : `${proto === "https" ? "https" : "http"}://${host || "localhost:3000"}`;
}
function parseCookies(req) {
  let raw = req.headers.cookie || "", out = {};
  for (let part of raw.split(";")) {
    let idx = part.indexOf("=");
    if (idx > 0) {
      let k = part.slice(0, idx).trim(), v = part.slice(idx + 1).trim();
      out[k] = decodeURIComponent(v);
    }
  }
  return out;
}
function buildCookieAttrs(req, name, value, maxAgeSeconds, cookiePath = "/") {
  let isHttps = req.secure || typeof req.headers["x-forwarded-proto"] == "string" && req.headers["x-forwarded-proto"].includes("https"), allowIframeCookies = process.env.ENABLE_IFRAME_COOKIES === "true" && isHttps;
  return [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${cookiePath}`,
    "HttpOnly",
    `Max-Age=${maxAgeSeconds}`,
    allowIframeCookies ? "SameSite=None" : "SameSite=Lax",
    ...isHttps ? ["Secure"] : [],
    ...allowIframeCookies ? ["Partitioned"] : []
  ].join("; ");
}
function setSessionCookie(res, req, rawSessionToken, expiresAtIso) {
  let ttlSec = Math.max(60, Math.floor((new Date(expiresAtIso).getTime() - Date.now()) / 1e3));
  res.append("Set-Cookie", buildCookieAttrs(req, SESSION_COOKIE, rawSessionToken, ttlSec, "/"));
}
function clearSessionCookie(res, req) {
  res.append("Set-Cookie", buildCookieAttrs(req, SESSION_COOKIE, "", 0, "/"));
}
function setOAuthBindCookie(res, req, bindSecret) {
  res.append("Set-Cookie", buildCookieAttrs(req, OAUTH_BIND_COOKIE, bindSecret, 600, "/api/auth/deriv/callback"));
}
function clearOAuthBindCookie(res, req) {
  res.append("Set-Cookie", buildCookieAttrs(req, OAUTH_BIND_COOKIE, "", 0, "/api/auth/deriv/callback"));
}
function getPresentedRawSessionToken(req) {
  let authHeader = req.headers.authorization;
  return authHeader && authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : parseCookies(req)[SESSION_COOKIE] || "";
}
function getPresentedSessionId(req) {
  let rawToken = getPresentedRawSessionToken(req);
  return rawToken ? sha256Hex(rawToken) : "";
}
function parseBoolEnv(raw, defaultValue = !1) {
  return raw === void 0 || raw.trim() === "" ? defaultValue : raw.trim().toLowerCase() === "true";
}
function isRealTradingEnabled() {
  return parseBoolEnv(process.env.ENABLE_REAL_TRADING, !1);
}
function isAutomationForReferredUsersAllowed() {
  return parseBoolEnv(process.env.AUTOMATION_FOR_REFERRED_USERS, !1);
}
function checkAutomationEligibility(userId) {
  let attr = store.getUserAttribution(userId), verificationStatus = attr?.verificationStatus || "UNVERIFIED", signupInitiatedOnQuantis = !!attr?.signupInitiatedOnQuantis, isTaggedByDeriv = attr?.isTaggedByDeriv ?? null, hasAffiliateTouch = !!(attr?.referredByCode || attr?.firstTouch?.t || attr?.firstTouch?.affiliate_token || attr?.firstTouch?.sidi || attr?.firstTouch?.ca || attr?.derivPartnerReferral?.status === "INITIATED" || attr?.derivPartnerReferral?.status === "CONNECTED");
  return isAutomationForReferredUsersAllowed() ? {
    allowed: !0,
    code: "OK",
    reason: "Bot automation allowed by server policy.",
    verificationStatus,
    signupInitiatedOnQuantis,
    isTaggedByDeriv
  } : signupInitiatedOnQuantis || hasAffiliateTouch || isTaggedByDeriv === !0 || verificationStatus === "VERIFIED_TAGGED" || verificationStatus === "UNVERIFIED" || verificationStatus === "UNKNOWN" ? {
    allowed: !1,
    code: "AFFILIATE_AUTOMATION_RESTRICTED",
    reason: "Automated bot execution is disabled under partner affiliate compliance while this account is affiliate-referred, signed up via Quantis, or unverified. Live digit analytics, manual trading, and bot design remain fully available.",
    verificationStatus,
    signupInitiatedOnQuantis,
    isTaggedByDeriv
  } : {
    allowed: !0,
    code: "OK",
    reason: "Account verified non-affiliated; automated execution eligible.",
    verificationStatus,
    signupInitiatedOnQuantis,
    isTaggedByDeriv
  };
}
async function extractSessionAsync(req) {
  if (req.auth) return req.auth;
  let sid = getPresentedSessionId(req);
  if (!sid) return null;
  let session = await store.validateSessionAsync(sid);
  if (!session) return null;
  store.findUserById(session.userId) || await hydrateUserFromPrisma(session.userId);
  let user = store.findUserById(session.userId);
  if (!user || user.status === "SUSPENDED" || user.status === "DELETED")
    return null;
  store.touchSessionAsync(session.id).catch(() => {
  });
  let ctx = {
    sid: session.id,
    userId: session.userId,
    role: user.role,
    csrfToken: session.csrfToken,
    expiresAt: session.expiresAt
  };
  return req.auth = ctx, ctx;
}
async function requireAuth(req, res, next) {
  let claims = await extractSessionAsync(req);
  if (!claims) {
    res.status(401).json({ error: "Authentication required.", code: "UNAUTHORIZED" });
    return;
  }
  req.auth = claims, next();
}
function requireRoles(roles) {
  return async (req, res, next) => {
    let claims = await extractSessionAsync(req);
    if (!claims) {
      res.status(401).json({ error: "Authentication required.", code: "UNAUTHORIZED" });
      return;
    }
    if (!roles.includes(claims.role)) {
      res.status(403).json({ error: "Insufficient role permissions.", code: "FORBIDDEN" });
      return;
    }
    req.auth = claims, next();
  };
}
function sanitizeUser(u) {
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
    lastLoginAt: u.lastLoginAt
  };
}
async function createApp() {
  let app = (0, import_express.default)();
  app.disable("x-powered-by");
  let rawTrustProxy = process.env.TRUST_PROXY_HOPS?.trim(), parsedTrustProxy = rawTrustProxy !== void 0 && rawTrustProxy !== "" ? Number(rawTrustProxy) : 2, trustProxyHops = Number.isInteger(parsedTrustProxy) && parsedTrustProxy >= 0 ? parsedTrustProxy : 2;
  app.set("trust proxy", trustProxyHops);
  let redactIpValue = (raw) => raw ? raw.split(",").map((part) => {
    let trimmed = part.trim();
    if (!trimmed) return "";
    if (trimmed.includes(".")) {
      let segs = trimmed.split(".");
      return segs.length === 4 ? `${segs[0]}.${segs[1]}.x.x` : "ipv4:redacted";
    }
    return trimmed.includes(":") ? `${trimmed.split(":").filter(Boolean).slice(0, 2).join(":")}::redacted` : "redacted";
  }).filter(Boolean).join(", ") : "none", firstProxyDebugLogged = !1;
  app.use((req, _res, next) => {
    if (process.env.DEBUG_PROXY_HEADERS === "true" && !firstProxyDebugLogged && !process.env.VITEST) {
      firstProxyDebugLogged = !0;
      let xffRaw = typeof req.headers["x-forwarded-for"] == "string" ? req.headers["x-forwarded-for"] : Array.isArray(req.headers["x-forwarded-for"]) ? req.headers["x-forwarded-for"].join(", ") : "", xfhRaw = typeof req.headers["x-forwarded-host"] == "string" ? req.headers["x-forwarded-host"] : Array.isArray(req.headers["x-forwarded-host"]) && req.headers["x-forwarded-host"][0] || "";
      logger.info("First request proxy header inspection (redacted)", {
        trustProxyHops,
        reqIp: redactIpValue(req.ip),
        xForwardedFor: redactIpValue(xffRaw),
        xForwardedHost: xfhRaw || "none"
      });
    }
    next();
  }), app.use((req, res, next) => {
    let reqOrigin = req.headers.origin;
    if (reqOrigin && ((/* @__PURE__ */ new Set([getRequestOrigin(req), ...getAllowedAppOrigins()])).has(reqOrigin) && (res.setHeader("Access-Control-Allow-Origin", reqOrigin), res.setHeader("Vary", "Origin"), res.setHeader("Access-Control-Allow-Credentials", "true"), res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS"), res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization,X-CSRF-Token")), req.method === "OPTIONS")) {
      res.sendStatus(204);
      return;
    }
    next();
  }), app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff"), res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin"), res.setHeader("X-DNS-Prefetch-Control", "off"), res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()"), next();
  }), app.use(import_express.default.json({ limit: "1mb" })), app.use(requestLoggingMiddleware);
  let CSRF_EXEMPT_PATHS = /* @__PURE__ */ new Set([
    "/api/deriv/oauth/start",
    "/api/intelligence/smart-scan"
  ]);
  app.use("/api", async (req, res, next) => {
    let method = req.method.toUpperCase();
    if (method === "GET" || method === "HEAD" || method === "OPTIONS")
      return next();
    let fullPath = `/api${req.path}`;
    if (CSRF_EXEMPT_PATHS.has(fullPath))
      return next();
    let authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith("Bearer ") || !parseCookies(req)[SESSION_COOKIE])
      return next();
    let claims = await extractSessionAsync(req);
    if (!claims)
      return next();
    let requestOrigin = getRequestOrigin(req), allowedOrigins = /* @__PURE__ */ new Set([requestOrigin, ...getAllowedAppOrigins()]), originHeader = req.headers.origin, refererHeader = req.headers.referer;
    if (originHeader && !allowedOrigins.has(originHeader)) {
      res.status(403).json({ error: "Cross-site request blocked.", code: "CSRF_ORIGIN_MISMATCH" });
      return;
    }
    if (!originHeader && refererHeader)
      try {
        let refOrigin = new URL(refererHeader).origin;
        if (!allowedOrigins.has(refOrigin)) {
          res.status(403).json({ error: "Cross-site referer blocked.", code: "CSRF_REFERER_MISMATCH" });
          return;
        }
      } catch {
        res.status(403).json({ error: "Invalid referer header.", code: "CSRF_REFERER_INVALID" });
        return;
      }
    let csrfHeader = String(req.headers["x-csrf-token"] || "");
    if (!csrfHeader || !claims.csrfToken || !timingSafeEqualStrings(csrfHeader, claims.csrfToken)) {
      res.status(403).json({ error: "Invalid or missing CSRF token.", code: "CSRF_INVALID" });
      return;
    }
    next();
  }), app.get("/api/health", async (_req, res) => {
    let db = await checkDatabaseReadiness(), feedStatus = derivGateway.getStatus(), notifStatus = getNotificationDeliveryStatus(), cfg = getDerivOAuthConfig(), openTrades = store.listTrades().filter((t) => t.status === "OPEN" || t.status === "UNCERTAIN").length, runningBots = store.listBots().filter((b) => b.state === "RUNNING").length, oauthWellKnownReachable = null;
    if (!process.env.VITEST)
      try {
        let wkUrl = new URL("/.well-known/openid-configuration", cfg.authUrl).toString();
        oauthWellKnownReachable = (await fetch(wkUrl, { method: "GET", signal: AbortSignal.timeout(2e3) })).ok;
      } catch {
        oauthWellKnownReachable = !1;
      }
    res.json({
      status: "ok",
      platform: "QUANTIS",
      timestamp: (/* @__PURE__ */ new Date()).toISOString(),
      database: db,
      leader: leaderLock.hasConnectionUrl() ? leaderLock.isLeader() : !0,
      hydrated: runtimeReadiness.hydrationComplete,
      hydratedUsers: runtimeReadiness.hydratedUsers,
      openTrades,
      runningBots,
      migrationsVerified: runtimeReadiness.migrationsVerified,
      flags: {
        enableRealTrading: isRealTradingEnabled(),
        automationForReferredUsers: isAutomationForReferredUsersAllowed()
      },
      integrations: {
        derivOAuthConfigured: isDerivOAuthConfigured(),
        derivOAuthWellKnownReachable: oauthWellKnownReachable,
        derivMarketFeed: feedStatus,
        partnerReportingConnected: !!(process.env.DERIV_OWNER_PAT?.trim() && isDerivOAuthConfigured()),
        aiAssistantConfigured: isAiConfigured(),
        stripeBillingConfigured: !!process.env.STRIPE_SECRET_KEY,
        emailDeliveryConfigured: notifStatus.emailConfigured,
        telegramConfigured: notifStatus.telegramConfigured,
        walletTransfersEnabled: isWalletTransfersEnabled(),
        configuredMarkupPct: getConfiguredMarkupPct()
      }
    });
  }), app.get("/api/ready", async (_req, res) => {
    let db = await checkDatabaseReadiness(), leader = leaderLock.hasConnectionUrl() ? leaderLock.isLeader() : !0, ready = !!(db.connected && runtimeReadiness.hydrationComplete && leader);
    res.status(ready ? 200 : 503).json({
      ready,
      status: ready ? "ready" : "not_ready",
      databaseConnected: db.connected,
      hydrated: runtimeReadiness.hydrationComplete,
      migrationsVerified: runtimeReadiness.migrationsVerified,
      leader,
      hydratedUsers: runtimeReadiness.hydratedUsers,
      detail: db.detail
    });
  });
  let attributionSchema = import_zod2.z.object({
    affiliate_token: import_zod2.z.string().max(120).optional(),
    t: import_zod2.z.string().max(120).optional(),
    sidc: import_zod2.z.string().max(120).optional(),
    sidi: import_zod2.z.string().max(120).optional(),
    ca: import_zod2.z.string().max(120).optional(),
    utm_source: import_zod2.z.string().max(120).optional(),
    utm_medium: import_zod2.z.string().max(120).optional(),
    utm_campaign: import_zod2.z.string().max(120).optional(),
    landingPath: import_zod2.z.string().max(300).optional(),
    capturedAt: import_zod2.z.string().max(64).optional()
  }).optional();
  app.post("/api/auth/logout", async (req, res) => {
    let claims = await extractSessionAsync(req);
    claims && (await store.revokeSessionAsync(claims.sid), store.addAuditLog({
      userId: claims.userId,
      actorId: claims.userId,
      action: "USER_LOGOUT",
      resourceType: "session"
    })), clearSessionCookie(res, req), clearOAuthBindCookie(res, req), res.json({ ok: !0 });
  }), app.get("/api/auth/session", async (req, res) => {
    try {
      let claims = await extractSessionAsync(req);
      if (!claims) {
        res.json({ authenticated: !1, user: null });
        return;
      }
      let user = store.findUserById(claims.userId);
      if (!user) {
        res.json({ authenticated: !1, user: null });
        return;
      }
      let sub = store.getSubscription(user.id), entitlements = getPlanEntitlements(sub.planId), prefs = store.getPreferences(user.id), origin = getRequestOrigin(req), deriv = getSafeDerivConnection(user.id, origin);
      res.json({
        authenticated: !0,
        csrfToken: claims.csrfToken,
        user: sanitizeUser(user),
        preferences: prefs,
        subscription: { ...sub, entitlements },
        deriv,
        requiresReauthorization: deriv.status === "REQUIRES_REAUTHORIZATION" || deriv.status === "EXPIRED"
      });
    } catch (err) {
      logger.error("Failed to resolve auth session", {
        error: err instanceof Error ? err.message : "Unknown session error"
      }), res.status(503).json({
        authenticated: !1,
        user: null,
        error: "Session service temporarily unavailable."
      });
    }
  }), app.get("/api/auth/me", requireAuth, (req, res) => {
    let user = store.findUserById(req.auth.userId);
    if (!user) {
      res.status(404).json({ error: "Account not found." });
      return;
    }
    let sub = store.getSubscription(user.id), entitlements = getPlanEntitlements(sub.planId), prefs = store.getPreferences(user.id), deriv = getSafeDerivConnection(user.id, getRequestOrigin(req));
    res.json({
      csrfToken: req.auth.csrfToken,
      user: sanitizeUser(user),
      preferences: prefs,
      subscription: { ...sub, entitlements },
      deriv,
      requiresReauthorization: deriv.status === "REQUIRES_REAUTHORIZATION" || deriv.status === "EXPIRED"
    });
  }), app.patch("/api/auth/profile", requireAuth, async (req, res) => {
    let user = store.findUserById(req.auth.userId);
    if (!user) return res.status(404).json({ error: "Account not found." });
    let fullName = typeof req.body?.fullName == "string" && req.body.fullName.trim().length >= 2 ? req.body.fullName.trim().slice(0, 120) : user.fullName, country = typeof req.body?.country == "string" && req.body.country.trim().length >= 2 ? req.body.country.trim().toUpperCase().slice(0, 8) : user.country, next = { ...user, fullName, country, updatedAt: (/* @__PURE__ */ new Date()).toISOString() };
    await store.upsertUserAsync(next), res.json({ user: sanitizeUser(next) });
  }), app.patch("/api/auth/preferences", requireAuth, (req, res) => {
    let parsed = import_zod2.z.object({
      theme: import_zod2.z.enum(["light", "dark", "system"]).optional(),
      defaultSymbol: import_zod2.z.string().min(1).max(32).optional(),
      defaultTimeframe: import_zod2.z.string().min(1).max(16).optional(),
      notifyTrades: import_zod2.z.boolean().optional(),
      notifyBots: import_zod2.z.boolean().optional(),
      notifyRisk: import_zod2.z.boolean().optional(),
      notifyFinancial: import_zod2.z.boolean().optional(),
      notifySecurity: import_zod2.z.boolean().optional(),
      notifySignals: import_zod2.z.boolean().optional(),
      emailNotifications: import_zod2.z.boolean().optional(),
      telegramChatId: import_zod2.z.string().max(64).optional(),
      quietHoursEnabled: import_zod2.z.boolean().optional(),
      quietStartUtc: import_zod2.z.number().int().min(0).max(23).optional(),
      quietEndUtc: import_zod2.z.number().int().min(0).max(23).optional(),
      digestFrequency: import_zod2.z.enum(["IMMEDIATE", "HOURLY", "DAILY"]).optional(),
      dashboardWidgets: import_zod2.z.array(import_zod2.z.string().max(40)).max(12).optional(),
      onboardingCompletedSteps: import_zod2.z.array(import_zod2.z.string().max(40)).max(20).optional(),
      onboardingDismissed: import_zod2.z.boolean().optional()
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid preferences payload." });
      return;
    }
    let updated = store.updatePreferences(req.auth.userId, parsed.data);
    res.json({ preferences: updated });
  }), app.delete("/api/auth/account", requireAuth, async (req, res) => {
    if (req.body?.confirmDelete !== !0) {
      res.status(400).json({ error: "Explicit delete confirmation is required (confirmDelete: true)." });
      return;
    }
    let user = store.findUserById(req.auth.userId);
    if (!user) {
      res.status(404).json({ error: "Account not found." });
      return;
    }
    await store.revokeSessionAsync(req.auth.sid), await store.deleteUserDataAsync(user.id), clearSessionCookie(res, req), clearOAuthBindCookie(res, req), res.json({ ok: !0 });
  });
  let handleOAuthStart = async (req, res) => {
    let claims = await extractSessionAsync(req), origin = getRequestOrigin(req), body = req.body && typeof req.body == "object" ? req.body : {}, destination = typeof req.query.destination == "string" ? req.query.destination : typeof body.destination == "string" ? body.destination : "/app/connections", action = (req.query.action || body.action) === "signup" ? "signup" : "connect", attrRaw = body.attribution && typeof body.attribution == "object" ? body.attribution : {}, attribution = {
      affiliate_token: typeof req.query.affiliate_token == "string" ? req.query.affiliate_token : typeof attrRaw.affiliate_token == "string" ? attrRaw.affiliate_token : void 0,
      t: typeof req.query.t == "string" ? req.query.t : typeof attrRaw.t == "string" ? attrRaw.t : void 0,
      sidc: typeof req.query.sidc == "string" ? req.query.sidc : typeof attrRaw.sidc == "string" ? attrRaw.sidc : void 0,
      sidi: typeof req.query.sidi == "string" ? req.query.sidi : typeof attrRaw.sidi == "string" ? attrRaw.sidi : void 0,
      ca: typeof req.query.ca == "string" ? req.query.ca : typeof attrRaw.ca == "string" ? attrRaw.ca : void 0,
      utm_source: typeof req.query.utm_source == "string" ? req.query.utm_source : typeof attrRaw.utm_source == "string" ? attrRaw.utm_source : void 0,
      utm_medium: typeof req.query.utm_medium == "string" ? req.query.utm_medium : typeof attrRaw.utm_medium == "string" ? attrRaw.utm_medium : void 0,
      utm_campaign: typeof req.query.utm_campaign == "string" ? req.query.utm_campaign : typeof attrRaw.utm_campaign == "string" ? attrRaw.utm_campaign : void 0
    };
    try {
      let init = await initiateDerivOAuthAsync({
        origin,
        userId: claims?.userId,
        action,
        destination,
        attribution
      });
      if (!init.configured || !init.authorizationUrl) {
        res.status(init.configured ? 400 : 503).json({
          configured: init.configured,
          error: init.error || "Deriv OAuth client ID is not configured.",
          redirectUri: init.redirectUri,
          correlationId: init.correlationId
        });
        return;
      }
      if (init.browserBindSecret && setOAuthBindCookie(res, req, init.browserBindSecret), req.query.redirect === "1") {
        res.redirect(init.authorizationUrl);
        return;
      }
      res.json({
        configured: !0,
        action,
        authorizationUrl: init.authorizationUrl,
        redirectUri: init.redirectUri,
        scopes: init.scopes,
        correlationId: init.correlationId
      });
    } catch (err) {
      logger.error("Failed to initiate Deriv OAuth flow", {
        action,
        error: err instanceof Error ? err.message : "Unknown OAuth start error"
      }), res.status(503).json({
        configured: isDerivOAuthConfigured(),
        error: "Unable to start Deriv authorization right now. Verify server OAuth and database configuration."
      });
    }
  };
  app.get("/api/deriv/oauth/start", rateLimit(30, 6e4), handleOAuthStart), app.post("/api/deriv/oauth/start", rateLimit(30, 6e4), handleOAuthStart), app.get("/api/auth/deriv/callback", async (req, res) => {
    let code = typeof req.query.code == "string" ? req.query.code : "", state = typeof req.query.state == "string" ? req.query.state : "", oauthError = typeof req.query.error == "string" ? req.query.error : "", origin = getRequestOrigin(req), browserBindSecret = parseCookies(req)[OAUTH_BIND_COOKIE], rawExistingSessionToken = getPresentedRawSessionToken(req) || void 0, existingSessionId = rawExistingSessionToken ? sha256Hex(rawExistingSessionToken) : void 0;
    if (oauthError) {
      clearOAuthBindCookie(res, req);
      let cid = generateId("oauth");
      store.addOAuthAttempt({
        correlationId: cid,
        action: "connect",
        stage: "FAILED",
        success: !1,
        errorCode: oauthError.slice(0, 64),
        errorMessage: "Deriv returned an authorization error on callback.",
        redirectUri: getDerivOAuthConfig(origin).redirectUri,
        createdAt: (/* @__PURE__ */ new Date()).toISOString()
      }), res.redirect(
        302,
        `/auth/error?code=${encodeURIComponent(oauthError.slice(0, 64))}&cid=${encodeURIComponent(cid)}`
      );
      return;
    }
    if (!code || !state) {
      clearOAuthBindCookie(res, req);
      let cid = generateId("oauth");
      res.redirect(302, `/auth/error?code=MISSING_PARAMS&cid=${encodeURIComponent(cid)}`);
      return;
    }
    try {
      let existingSession = existingSessionId ? await store.validateSessionAsync(existingSessionId) : null, ipHash = req.ip ? sha256Hex(req.ip).slice(0, 32) : null, uaRaw = req.headers["user-agent"], userAgentHash = typeof uaRaw == "string" && uaRaw ? sha256Hex(uaRaw).slice(0, 32) : null, result = await exchangeDerivAuthorizationCode({
        code,
        state,
        origin,
        browserBindSecret,
        existingSessionId: existingSession?.id,
        existingRawSessionToken: rawExistingSessionToken,
        fallbackUserId: existingSession?.userId,
        ipHash,
        userAgentHash
      });
      clearOAuthBindCookie(res, req), result.rawSessionToken && setSessionCookie(res, req, result.rawSessionToken, result.session.expiresAt);
      let finalDestination = sanitizeDestinationPath(
        result.destination,
        result.isNewUser || result.action === "signup" ? "/app" : "/app/connections"
      );
      logger.info("Deriv OAuth connected successfully", {
        userId: result.userId,
        activeLoginId: result.connection.activeLoginId,
        accountType: result.connection.accountType,
        accountsCount: result.connection.accounts.length,
        correlationId: result.correlationId,
        action: result.action,
        idempotentReplay: result.idempotentReplay
      }), res.redirect(302, finalDestination);
    } catch (err) {
      clearOAuthBindCookie(res, req);
      let errCode = err instanceof DerivOAuthFlowError ? err.code : "OAUTH_CALLBACK_FAILED", cid = err instanceof DerivOAuthFlowError ? err.correlationId : generateId("oauth");
      logger.error("Deriv OAuth callback verification failed", {
        code: errCode,
        correlationId: cid,
        error: err instanceof Error ? err.message : "Unknown OAuth error"
      }), res.redirect(
        302,
        `/auth/error?code=${encodeURIComponent(errCode)}&cid=${encodeURIComponent(cid)}`
      );
    }
  }), app.get("/api/deriv/connection", requireAuth, (req, res) => {
    let origin = getRequestOrigin(req), cfg = getDerivOAuthConfig(origin);
    res.json({
      oauthConfigured: isDerivOAuthConfigured(),
      connection: getSafeDerivConnection(req.auth.userId, origin),
      oauthConfig: {
        activeRedirectUri: cfg.redirectUri,
        scopes: cfg.scopes,
        droppedLegacyScopes: cfg.droppedLegacyScopes,
        tokenEndpointAuthMethod: cfg.tokenEndpointAuthMethod,
        affiliateConfigured: !!cfg.affiliateToken
      }
    });
  }), app.post("/api/deriv/sync", requireAuth, async (req, res) => {
    try {
      invalidateDerivBalanceCache(req.auth.userId);
      let connection = await syncDerivConnectionAccounts(req.auth.userId);
      res.json({ connection });
    } catch (err) {
      if (err instanceof DerivApiAuthError) {
        res.status(401).json({
          error: err.message,
          code: "REQUIRES_REAUTHORIZATION",
          connection: getSafeDerivConnection(req.auth.userId, getRequestOrigin(req))
        });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to sync Deriv accounts." });
    }
  }), app.get("/api/deriv/balance", requireAuth, rateLimit(60, 6e4), async (req, res) => {
    let userId = req.auth.userId, currentConn = getSafeDerivConnection(userId, getRequestOrigin(req));
    if (!currentConn.connected) {
      let isReauth = currentConn.status === "REQUIRES_REAUTHORIZATION" || currentConn.status === "EXPIRED";
      res.status(isReauth ? 401 : 400).json({
        error: isReauth ? "Deriv authorization expired. Please reconnect Deriv." : "Deriv account is not connected.",
        code: isReauth ? "REQUIRES_REAUTHORIZATION" : "DERIV_NOT_CONNECTED"
      });
      return;
    }
    try {
      let { payload, cached } = await getOrFetchDerivBalance(userId, async () => {
        let fresh = await syncDerivConnectionAccounts(userId);
        return {
          balance: fresh.balance ?? null,
          currency: fresh.currency ?? null,
          activeLoginId: fresh.activeLoginId || fresh.primaryLoginId || "",
          accountType: fresh.accountType ?? null,
          accounts: fresh.accounts,
          lastSyncedAt: fresh.lastSyncedAt || (/* @__PURE__ */ new Date()).toISOString()
        };
      });
      res.json({
        balance: payload.balance,
        currency: payload.currency,
        activeLoginId: payload.activeLoginId,
        accountType: payload.accountType,
        accounts: payload.accounts,
        lastSyncedAt: payload.lastSyncedAt,
        cached
      });
    } catch (err) {
      if (err instanceof DerivApiAuthError) {
        res.status(401).json({
          error: err.message,
          code: "REQUIRES_REAUTHORIZATION"
        });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to fetch Deriv balance." });
    }
  }), app.post("/api/deriv/switch-account", requireAuth, async (req, res) => {
    let loginId = String(req.body?.loginId || "");
    if (!loginId) {
      res.status(400).json({ error: "loginId is required." });
      return;
    }
    try {
      invalidateDerivBalanceCache(req.auth.userId);
      let connection = switchDerivActiveAccount(req.auth.userId, loginId);
      await syncDerivToPrisma(req.auth.userId), logger.info("Deriv active account switched", {
        userId: req.auth.userId,
        activeLoginId: connection.activeLoginId,
        accountType: connection.accountType
      }), res.json({ connection });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to switch active account." });
    }
  }), app.post("/api/deriv/accounts/:accountId/otp", requireAuth, rateLimit(45, 6e4), async (req, res) => {
    let userId = req.auth.userId, accountId = String(req.params.accountId || "").trim();
    if (!accountId) {
      res.status(400).json({ error: "accountId is required." });
      return;
    }
    let conn = getSafeDerivConnection(userId, getRequestOrigin(req));
    if (!conn.connected) {
      let isReauth = conn.status === "REQUIRES_REAUTHORIZATION" || conn.status === "EXPIRED";
      res.status(isReauth ? 401 : 400).json({
        error: isReauth ? "Deriv authorization expired. Reconnect Deriv." : "Deriv account is not connected.",
        code: isReauth ? "REQUIRES_REAUTHORIZATION" : "DERIV_NOT_CONNECTED"
      });
      return;
    }
    let ownedAccount = conn.accounts.find((a) => a.loginId === accountId);
    if (!ownedAccount) {
      res.status(403).json({
        error: "Target Deriv account does not belong to your authorized session.",
        code: "ACCOUNT_OWNERSHIP_FORBIDDEN"
      });
      return;
    }
    try {
      let wsUrl = await derivGateway.mintAuthenticatedWsUrl(userId, ownedAccount.loginId);
      store.addAuditLog({
        userId,
        actorId: userId,
        action: "DERIV_ACCOUNT_OTP_MINTED",
        resourceType: "deriv_account",
        resourceId: ownedAccount.loginId,
        metadata: { accountType: ownedAccount.accountType }
      }), res.json({
        wsUrl,
        accountId: ownedAccount.loginId,
        accountType: ownedAccount.accountType,
        currency: ownedAccount.currency,
        expiresIn: 120
      });
    } catch (err) {
      if (err instanceof DerivApiAuthError) {
        res.status(401).json({ error: err.message, code: "REQUIRES_REAUTHORIZATION" });
        return;
      }
      res.status(502).json({
        error: err instanceof Error ? err.message : "Unable to mint authenticated Deriv WebSocket URL."
      });
    }
  }), app.delete("/api/deriv/connection", requireAuth, async (req, res) => {
    invalidateDerivBalanceCache(req.auth.userId), disconnectDerivConnection(req.auth.userId), await deleteDerivFromPrisma(req.auth.userId), res.json({ ok: !0, connection: getSafeDerivConnection(req.auth.userId, getRequestOrigin(req)) });
  }), app.get("/api/partners/summary", requireAuth, (req, res) => {
    let origin = getRequestOrigin(req), cfg = getDerivOAuthConfig(origin), attribution = store.ensureUserAttribution(req.auth.userId), conn = getSafeDerivConnection(req.auth.userId, origin), referredUsersCount = store.listAllAttributions().filter(
      (a) => a.referredByCode && a.referredByCode === attribution.referralCode && a.userId !== req.auth.userId
    ).length;
    res.json({
      attribution,
      affiliateConfigured: !!cfg.affiliateToken,
      referredUsersCount,
      derivConnected: conn.connected,
      activeOrigin: origin,
      referralLink: `${origin}/register?t=${encodeURIComponent(attribution.referralCode)}&utm_source=quantis_partner`
    });
  }), app.post("/api/partners/attribution", requireAuth, (req, res) => {
    let parsed = attributionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid attribution payload." });
      return;
    }
    let attribution = store.ensureUserAttribution(req.auth.userId, parsed.data);
    res.json({ attribution });
  }), app.get("/api/market/config", (_req, res) => {
    res.json({
      publicWsUrl: derivGateway.getPublicWsUrl(),
      gateway: derivGateway.getStatus()
    });
  }), app.get("/api/market/symbols", async (req, res) => {
    try {
      let q = String(req.query.q || "").trim().toLowerCase(), market = String(req.query.market || "").trim().toLowerCase();
      await derivGateway.ensureFreshSymbols();
      let meta = derivGateway.getActiveSymbolsMeta(), list = meta.symbols;
      market && market !== "all" && (list = list.filter((s) => s.market.toLowerCase() === market || s.marketDisplayName.toLowerCase() === market)), q && (list = list.filter((s) => s.symbol.toLowerCase().includes(q) || s.displayName.toLowerCase().includes(q))), res.json({
        symbols: list,
        source: meta.source,
        stale: meta.stale,
        gateway: derivGateway.getStatus()
      });
    } catch (err) {
      logger.warn("Failed to fetch market symbols", {
        error: err instanceof Error ? err.message : "Unknown symbols error"
      }), res.json({
        symbols: [],
        source: "UNAVAILABLE",
        stale: !0,
        gateway: derivGateway.getStatus()
      });
    }
  }), app.get("/api/market/ticks", async (req, res) => {
    let symbol = typeof req.query.symbol == "string" ? req.query.symbol.trim() : void 0;
    if (symbol) {
      derivGateway.ensureSymbolSubscribed(symbol).catch(() => {
      });
      let tick = await derivGateway.getOrFetchLatestTick(symbol) || null;
      res.json({ tick, gateway: derivGateway.getStatus() });
      return;
    }
    res.json({ ticks: derivGateway.getLatestTicks(), gateway: derivGateway.getStatus() });
  }), app.get("/api/market/candles", async (req, res) => {
    let symbol = String(req.query.symbol || "R_100"), granularity = Math.min(86400, Math.max(60, Number(req.query.granularity || 60))), count = Math.min(1e3, Math.max(30, Number(req.query.count || 200)));
    derivGateway.ensureSymbolSubscribed(symbol).catch(() => {
    });
    let result = await derivGateway.getCandles(symbol, granularity, count);
    if (result.source === "UNAVAILABLE" || result.candles.length === 0) {
      res.json({
        symbol,
        granularity,
        source: "UNAVAILABLE",
        message: "Live historical candles are currently unavailable from Deriv WebSocket.",
        candles: [],
        gateway: derivGateway.getStatus()
      });
      return;
    }
    let closes = result.candles.map((c) => c.close);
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
        vwap: computeVWAP(result.candles)
      },
      gateway: derivGateway.getStatus()
    });
  }), app.get("/api/market/contracts", async (req, res) => {
    let symbol = String(req.query.symbol || "R_100"), currency = String(req.query.currency || "USD"), contracts = await derivGateway.getContractsFor(symbol, currency);
    res.json({ symbol, currency, contracts });
  }), app.get("/api/watchlist", requireAuth, (req, res) => {
    res.json({ symbols: store.getWatchlist(req.auth.userId) });
  }), app.put("/api/watchlist", requireAuth, (req, res) => {
    let arr = Array.isArray(req.body?.symbols) ? req.body.symbols.map(String) : [], symbols = store.setWatchlist(req.auth.userId, arr);
    res.json({ symbols });
  }), app.get("/api/watchlists", requireAuth, (req, res) => {
    res.json({
      groups: store.getWatchlistGroups(req.auth.userId),
      symbols: store.getWatchlist(req.auth.userId)
    });
  }), app.put("/api/watchlists", requireAuth, (req, res) => {
    let parsed = import_zod2.z.object({
      groups: import_zod2.z.array(
        import_zod2.z.object({
          id: import_zod2.z.string().max(64).optional(),
          name: import_zod2.z.string().trim().min(1).max(48),
          symbols: import_zod2.z.array(import_zod2.z.string().max(32)).max(50)
        })
      ).min(1).max(12)
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid watchlist groups payload." });
      return;
    }
    let groups = store.saveWatchlistGroups(
      req.auth.userId,
      parsed.data.groups.map((g) => ({
        id: g.id || generateId("wl"),
        name: g.name,
        symbols: g.symbols,
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      }))
    );
    res.json({ groups, symbols: groups[0]?.symbols || [] });
  }), app.get("/api/intelligence/scanner", async (req, res) => {
    let claims = await extractSessionAsync(req), rawSymbols = typeof req.query.symbols == "string" ? req.query.symbols.split(",").map((s) => s.trim()).filter(Boolean) : void 0, granularity = Math.min(3600, Math.max(60, Number(req.query.granularity || 60))), defaultSymbols = claims ? store.getWatchlist(claims.userId) : void 0, data = await runSmartScan({
      symbols: rawSymbols && rawSymbols.length > 0 ? rawSymbols : defaultSymbols,
      granularity
    });
    res.json(data);
  }), app.post("/api/intelligence/smart-scan", rateLimit(25, 6e4), async (req, res) => {
    let claims = await extractSessionAsync(req), symbol = typeof req.body?.symbol == "string" ? req.body.symbol.trim() : "", symbols = Array.isArray(req.body?.symbols) ? req.body.symbols.map(String) : void 0, granularity = Math.min(3600, Math.max(60, Number(req.body?.granularity || 60))), defaultSymbols = claims ? store.getWatchlist(claims.userId) : void 0, targetList = symbol ? [symbol] : symbols && symbols.length > 0 ? symbols : defaultSymbols, data = await runSmartScan({ symbols: targetList, granularity });
    res.json(data);
  }), app.get("/api/intelligence/briefing", async (req, res) => {
    let claims = await extractSessionAsync(req), briefing = await generateDailyBriefing(claims?.userId);
    res.json({ briefing });
  }), app.get("/api/intelligence/alerts", requireAuth, (req, res) => {
    res.json({ alerts: store.listMarketAlerts(req.auth.userId) });
  }), app.post("/api/intelligence/alerts", requireAuth, (req, res) => {
    let parsed = import_zod2.z.object({
      symbol: import_zod2.z.string().trim().min(1).max(32),
      conditionType: import_zod2.z.enum(["PRICE_ABOVE", "PRICE_BELOW", "RSI_ABOVE", "RSI_BELOW", "VOLATILITY_SPIKE"]),
      threshold: import_zod2.z.number().finite(),
      active: import_zod2.z.boolean().default(!0)
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid market alert payload." });
      return;
    }
    let alert = store.saveMarketAlert({
      id: generateId("alr"),
      userId: req.auth.userId,
      symbol: parsed.data.symbol,
      conditionType: parsed.data.conditionType,
      threshold: parsed.data.threshold,
      active: parsed.data.active,
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    });
    res.status(201).json({ alert });
  }), app.delete("/api/intelligence/alerts/:id", requireAuth, (req, res) => {
    if (!store.deleteMarketAlert(req.auth.userId, String(req.params.id))) return res.status(404).json({ error: "Alert rule not found." });
    res.json({ ok: !0 });
  }), app.post("/api/intelligence/alerts/evaluate", requireAuth, async (req, res) => {
    let result = await evaluateMarketAlertsForUser(req.auth.userId);
    res.json(result);
  }), app.get("/api/signals", requireAuth, (_req, res) => {
    res.json({ signals: store.listSignals() });
  }), app.post("/api/signals/evaluate", requireAuth, rateLimit(20, 6e4), async (req, res) => {
    let granularity = Math.min(3600, Math.max(60, Number(req.body?.granularity || 60))), signals = await evaluateSignalsLifecycle(granularity);
    res.json({ signals });
  });
  let tradeContractSchema = import_zod2.z.enum([
    "CALL",
    "PUT",
    "DIGITOVER",
    "DIGITUNDER",
    "DIGITMATCH",
    "DIGITDIFF",
    "DIGITEVEN",
    "DIGITODD"
  ]);
  app.get("/api/trade/eligibility", requireAuth, (req, res) => {
    let userId = req.auth.userId, auto = checkAutomationEligibility(userId);
    res.json({
      enableRealTrading: isRealTradingEnabled(),
      automationForReferredUsers: isAutomationForReferredUsersAllowed(),
      botExecutionAllowed: auto.allowed,
      botBlockedCode: auto.allowed ? null : auto.code,
      botBlockedReason: auto.allowed ? null : auto.reason,
      verificationStatus: auto.verificationStatus,
      signupInitiatedOnQuantis: auto.signupInitiatedOnQuantis,
      isTaggedByDeriv: auto.isTaggedByDeriv
    });
  }), app.post("/api/trade/proposal", requireAuth, async (req, res) => {
    let parsed = import_zod2.z.object({
      symbol: import_zod2.z.string().min(1),
      contractType: tradeContractSchema,
      stake: import_zod2.z.number().positive(),
      duration: import_zod2.z.number().int().positive(),
      durationUnit: import_zod2.z.enum(["t", "s", "m"]),
      barrier: import_zod2.z.string().max(16).optional(),
      currency: import_zod2.z.string().min(2).max(6).optional(),
      accountLoginId: import_zod2.z.string().optional()
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid proposal parameters." });
      return;
    }
    if (isDigitBarrierRequired(parsed.data.contractType) && !/^[0-9]$/.test(String(parsed.data.barrier || ""))) {
      res.status(400).json({
        error: `Contract ${parsed.data.contractType} requires a single barrier digit (0-9).`,
        code: "BARRIER_REQUIRED"
      });
      return;
    }
    let userId = req.auth.userId, conn = getSafeDerivConnection(userId, getRequestOrigin(req));
    if (!conn.connected) {
      let isReauth = conn.status === "REQUIRES_REAUTHORIZATION" || conn.status === "EXPIRED";
      res.status(isReauth ? 401 : 400).json({
        error: isReauth ? "Deriv authorization expired. Please reconnect Deriv." : "Connect your Deriv account to preview live authenticated quotes.",
        code: isReauth ? "REQUIRES_REAUTHORIZATION" : "DERIV_NOT_CONNECTED"
      });
      return;
    }
    let account = parsed.data.accountLoginId ? conn.accounts.find((a) => a.loginId === parsed.data.accountLoginId) : conn.accounts.find((a) => a.loginId === conn.activeLoginId);
    if (!account) {
      res.status(400).json({ error: "Target Deriv account not found on your connection.", code: "INVALID_ACCOUNT" });
      return;
    }
    if (account.accountType !== "demo" && account.accountType !== "real" || !account.currency) {
      res.status(400).json({ error: "Account type or currency unavailable from Deriv. Sync accounts and retry." });
      return;
    }
    try {
      let proposal = await derivGateway.getAuthenticatedPriceProposal({
        userId,
        accountLoginId: account.loginId,
        accountMode: account.accountType,
        symbol: parsed.data.symbol,
        contractType: parsed.data.contractType,
        stake: parsed.data.stake,
        duration: parsed.data.duration,
        durationUnit: parsed.data.durationUnit,
        currency: parsed.data.currency || account.currency,
        barrier: parsed.data.barrier
      });
      res.json({ proposal });
    } catch (err) {
      if (err instanceof DerivApiAuthError) {
        res.status(401).json({ error: err.message, code: "REQUIRES_REAUTHORIZATION" });
        return;
      }
      res.status(503).json({ error: err instanceof Error ? err.message : "Unable to fetch proposal from Deriv." });
    }
  }), app.post("/api/trade/execute", requireAuth, rateLimit(30, 6e4), async (req, res) => {
    let parsed = import_zod2.z.object({
      symbol: import_zod2.z.string().min(1),
      contractType: tradeContractSchema,
      stake: import_zod2.z.number().positive(),
      duration: import_zod2.z.number().int().positive(),
      durationUnit: import_zod2.z.enum(["t", "s", "m"]),
      barrier: import_zod2.z.string().max(16).optional(),
      targetDigit: import_zod2.z.number().int().min(0).max(9).optional(),
      confirmPhrase: import_zod2.z.string().max(64).optional(),
      accountLoginId: import_zod2.z.string().optional(),
      strategyId: import_zod2.z.string().optional()
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid trade execution payload." });
      return;
    }
    if (isDigitBarrierRequired(parsed.data.contractType) && !/^[0-9]$/.test(String(parsed.data.barrier || ""))) {
      res.status(400).json({
        error: `Contract ${parsed.data.contractType} requires a single barrier digit (0-9).`,
        code: "BARRIER_REQUIRED"
      });
      return;
    }
    let userId = req.auth.userId, conn = getSafeDerivConnection(userId);
    if (!conn.connected) {
      let isReauth = conn.status === "REQUIRES_REAUTHORIZATION" || conn.status === "EXPIRED";
      res.status(isReauth ? 401 : 400).json({
        error: isReauth ? "Deriv authorization expired. Reconnect via Deriv before executing trades." : "Connect your Deriv account before executing trades.",
        code: isReauth ? "REQUIRES_REAUTHORIZATION" : "DERIV_NOT_CONNECTED"
      });
      return;
    }
    let account = parsed.data.accountLoginId ? conn.accounts.find((a) => a.loginId === parsed.data.accountLoginId) : conn.accounts.find((a) => a.loginId === conn.activeLoginId);
    if (!account) {
      res.status(400).json({
        error: "Target Deriv account not found on your authorized connection.",
        code: "INVALID_ACCOUNT"
      });
      return;
    }
    if (account.accountType === "real") {
      if (!isRealTradingEnabled()) {
        res.status(403).json({
          error: "Real-money trading is disabled on this environment (ENABLE_REAL_TRADING=false). Switch to DEMO to trade.",
          code: "REAL_TRADING_DISABLED"
        });
        return;
      }
      let phrase = String(parsed.data.confirmPhrase || "").trim();
      if (phrase !== "CONFIRM REAL TRADE" && phrase.toUpperCase() !== account.loginId.toUpperCase()) {
        res.status(400).json({
          error: `Real-account order requires typed confirmation phrase: "CONFIRM REAL TRADE" or "${account.loginId}".`,
          code: "REAL_CONFIRMATION_REQUIRED"
        });
        return;
      }
    }
    if (account.accountType !== "demo" && account.accountType !== "real" || account.balance === null || !Number.isFinite(account.balance) || !account.currency) {
      res.status(400).json({
        error: "Live balance, currency, or account type is unavailable for this account. Sync accounts and retry.",
        code: "ACCOUNT_METADATA_UNAVAILABLE"
      });
      return;
    }
    let risk = evaluateTradeRisk({
      userId,
      symbol: parsed.data.symbol,
      stake: parsed.data.stake,
      accountMode: account.accountType,
      executionSource: "MANUAL",
      accountBalance: account.balance,
      connectionConnected: conn.connected
    });
    if (!risk.allowed) {
      res.status(403).json({ error: risk.reason, code: risk.ruleCode });
      return;
    }
    try {
      let exec = await derivGateway.executeContractOrder({
        userId,
        accountLoginId: account.loginId,
        accountMode: account.accountType,
        symbol: parsed.data.symbol,
        contractType: parsed.data.contractType,
        stake: parsed.data.stake,
        duration: parsed.data.duration,
        durationUnit: parsed.data.durationUnit,
        currency: account.currency,
        barrier: parsed.data.barrier
      }), openedAt = (/* @__PURE__ */ new Date()).toISOString(), expiresAt = computeTradeExpiresAt(
        openedAt,
        parsed.data.duration,
        parsed.data.durationUnit,
        parsed.data.symbol
      ), targetDigitVal = parsed.data.targetDigit ?? (parsed.data.barrier !== void 0 && /^[0-9]$/.test(parsed.data.barrier) ? Number(parsed.data.barrier) : void 0), trade = store.saveTrade({
        id: generateId("trd"),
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
        status: "OPEN",
        executionSource: "MANUAL",
        openedAt,
        expiresAt
      });
      store.addNotification(
        userId,
        "TRADE_EXECUTION",
        `Trade Opened (${parsed.data.symbol})`,
        `${parsed.data.contractType} ${parsed.data.stake.toFixed(2)} ${account.currency} on ${account.loginId}.`
      ), store.addAuditLog({
        userId,
        actorId: userId,
        action: "MANUAL_TRADE_EXECUTED",
        resourceType: "trade",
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
          markupEstimate: trade.markupEstimate
        }
      }), invalidateDerivBalanceCache(userId), syncDerivConnectionAccounts(userId).catch(() => {
      }), res.status(201).json({ trade });
    } catch (err) {
      if (err instanceof DerivApiAuthError) {
        res.status(401).json({ error: err.message, code: "REQUIRES_REAUTHORIZATION" });
        return;
      }
      let message = err instanceof Error ? err.message : "Deriv rejected trade execution.", isTimeoutOrUncertain = /timed out|uncertain|closed/i.test(message);
      res.status(isTimeoutOrUncertain ? 504 : 502).json({
        error: isTimeoutOrUncertain ? `${message} Outcome uncertain \u2014 check your Deriv statement before retrying.` : message,
        uncertain: isTimeoutOrUncertain
      });
    }
  }), app.post("/api/trade/sell", requireAuth, async (req, res) => {
    let tradeId = String(req.body?.tradeId || ""), trade = store.listTrades(req.auth.userId).find((t) => t.id === tradeId);
    if (!trade || !trade.contractId) {
      res.status(404).json({ error: "Open contract not found." });
      return;
    }
    if (trade.status !== "OPEN" && trade.status !== "UNCERTAIN") {
      res.status(409).json({ error: "Contract is already settled.", trade });
      return;
    }
    try {
      let sold = await derivGateway.sellOpenContract({
        userId: req.auth.userId,
        accountLoginId: trade.accountLoginId,
        contractId: trade.contractId
      }), profit = Number((sold.soldFor - trade.stake).toFixed(2)), settledAt = (/* @__PURE__ */ new Date()).toISOString(), updated = store.transitionTradeStatusAtomic(trade.id, ["OPEN", "UNCERTAIN"], (current) => ({
        ...current,
        payout: sold.soldFor,
        profit,
        status: "SOLD",
        settledAt
      }));
      if (!updated) {
        let latest = store.listTrades(req.auth.userId).find((t) => t.id === trade.id);
        res.status(409).json({ error: "Contract was already settled by the background worker.", trade: latest || trade });
        return;
      }
      if (!await settleTradeInPrisma(updated, ["OPEN", "UNCERTAIN"]) && getPrismaClient() !== null) {
        await hydrateUserFromPrisma(req.auth.userId).catch(() => {
        });
        let latest = store.listTrades(req.auth.userId).find((t) => t.id === trade.id);
        res.status(409).json({ error: "Contract settlement already finalized.", trade: latest || updated });
        return;
      }
      updated.botId && store.updateBotFromSettlement(req.auth.userId, updated.botId, "SOLD", profit), invalidateDerivBalanceCache(req.auth.userId), syncDerivConnectionAccounts(req.auth.userId).catch(() => {
      }), res.json({ trade: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to close contract early." });
    }
  }), app.get("/api/trade/history", requireAuth, (req, res) => {
    let trades = store.listTrades(req.auth.userId);
    res.json({ trades });
  }), app.get("/api/trade/analytics", requireAuth, (req, res) => {
    let trades = store.listTrades(req.auth.userId), settled = trades.filter((t) => t.status === "WON" || t.status === "LOST" || t.status === "SOLD"), wins = settled.filter((t) => t.profit > 0), losses = settled.filter((t) => t.profit < 0), grossProfit = wins.reduce((s, t) => s + t.profit, 0), grossLoss = Math.abs(losses.reduce((s, t) => s + t.profit, 0)), netPnl = settled.reduce((s, t) => s + t.profit, 0), bySymbol = {};
    for (let t of settled)
      bySymbol[t.symbol] || (bySymbol[t.symbol] = { trades: 0, netPnl: 0, wins: 0 }), bySymbol[t.symbol].trades += 1, bySymbol[t.symbol].netPnl = Number((bySymbol[t.symbol].netPnl + t.profit).toFixed(2)), t.profit > 0 && (bySymbol[t.symbol].wins += 1);
    res.json({
      totalTrades: trades.length,
      settledTrades: settled.length,
      openTrades: trades.filter((t) => t.status === "OPEN").length,
      winRatePct: settled.length > 0 ? Number((wins.length / settled.length * 100).toFixed(2)) : 0,
      netPnl: Number(netPnl.toFixed(2)),
      grossProfit: Number(grossProfit.toFixed(2)),
      grossLoss: Number(grossLoss.toFixed(2)),
      profitFactor: grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(2)) : grossProfit > 0 ? 99 : 0,
      bySymbol
    });
  }), app.get("/api/strategies/templates", (_req, res) => {
    res.json({ templates: STRATEGY_TEMPLATES });
  }), app.get("/api/strategies", requireAuth, (req, res) => {
    res.json({ strategies: store.listStrategies(req.auth.userId) });
  }), app.post("/api/strategies", requireAuth, (req, res) => {
    let martingaleCheck = validateNoMartingaleConfig(req.body || {});
    if (!martingaleCheck.valid) {
      res.status(400).json({ error: martingaleCheck.reason });
      return;
    }
    let parsed = import_zod2.z.object({
      id: import_zod2.z.string().optional(),
      name: import_zod2.z.string().trim().min(2).max(100),
      templateKey: import_zod2.z.string().min(2),
      description: import_zod2.z.string().max(400).default(""),
      dsl: import_zod2.z.object({
        combinator: import_zod2.z.enum(["AND", "OR"]),
        timeframe: import_zod2.z.enum(["60", "300", "900", "3600"]),
        contractDirection: import_zod2.z.enum(["CALL", "PUT", "AUTO"]),
        duration: import_zod2.z.number().int().positive(),
        durationUnit: import_zod2.z.enum(["t", "s", "m"]),
        entryConditions: import_zod2.z.array(import_zod2.z.any()).min(1),
        exitConditions: import_zod2.z.array(import_zod2.z.any()).default([])
      })
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid strategy DSL." });
      return;
    }
    let now = (/* @__PURE__ */ new Date()).toISOString(), existing = parsed.data.id ? store.getStrategy(req.auth.userId, parsed.data.id) : void 0, saved = store.saveStrategy({
      id: existing?.id || generateId("str"),
      userId: req.auth.userId,
      name: parsed.data.name,
      templateKey: parsed.data.templateKey,
      description: parsed.data.description,
      dsl: parsed.data.dsl,
      version: existing ? (existing.version || 1) + 1 : 1,
      parentStrategyId: existing?.parentStrategyId,
      createdAt: existing?.createdAt || now,
      updatedAt: now
    });
    res.status(existing ? 200 : 201).json({ strategy: saved });
  }), app.post("/api/strategies/:id/duplicate", requireAuth, (req, res) => {
    let orig = store.getStrategy(req.auth.userId, String(req.params.id));
    if (!orig) return res.status(404).json({ error: "Strategy not found." });
    let nextVersion = (orig.version || 1) + 1, now = (/* @__PURE__ */ new Date()).toISOString(), clone = store.saveStrategy({
      ...orig,
      id: generateId("str"),
      name: `${orig.name.replace(/\s+v\d+$/i, "")} v${nextVersion}`,
      version: nextVersion,
      parentStrategyId: orig.parentStrategyId || orig.id,
      createdAt: now,
      updatedAt: now
    });
    res.status(201).json({ strategy: clone });
  }), app.delete("/api/strategies/:id", requireAuth, (req, res) => {
    if (!store.deleteStrategy(req.auth.userId, String(req.params.id))) return res.status(404).json({ error: "Strategy not found." });
    res.json({ ok: !0 });
  }), app.post("/api/lab/backtest", requireAuth, async (req, res) => {
    let sub = store.getSubscription(req.auth.userId), entitlements = getPlanEntitlements(sub.planId), parsed = import_zod2.z.object({
      symbol: import_zod2.z.string().default("R_100"),
      dsl: import_zod2.z.any(),
      initialCapital: import_zod2.z.number().positive().default(1e3),
      stake: import_zod2.z.number().positive().default(10),
      payoutRate: import_zod2.z.number().positive().max(2).default(0.88),
      bars: import_zod2.z.number().int().min(30).max(5e3).default(300),
      candles: import_zod2.z.array(import_zod2.z.any()).optional()
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid backtest parameters." });
      return;
    }
    let cappedBars = Math.min(parsed.data.bars, entitlements.historicalBacktestBars), granularity = Number(parsed.data.dsl?.timeframe || 60), candles = parsed.data.candles;
    if (!candles || candles.length === 0) {
      let live = await derivGateway.getCandles(parsed.data.symbol, granularity, cappedBars);
      if (live.source === "UNAVAILABLE" || live.candles.length < 30) {
        res.status(503).json({
          error: "Live historical Deriv candles are currently unavailable for backtesting. Ensure market feed connectivity and retry.",
          code: "MARKET_DATA_UNAVAILABLE"
        });
        return;
      }
      candles = live.candles;
    }
    try {
      let report = runCausalBacktest({
        candles,
        dsl: parsed.data.dsl,
        initialCapital: parsed.data.initialCapital,
        stake: parsed.data.stake,
        payoutRate: parsed.data.payoutRate
      });
      res.json({ report, planMaxBars: entitlements.historicalBacktestBars });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Backtest failed." });
    }
  }), app.get("/api/bots", requireAuth, (req, res) => {
    res.json({ bots: store.listBots(req.auth.userId) });
  }), app.post("/api/bots/validate-xml", requireAuth, (req, res) => {
    let rawXml = typeof req.body?.xml == "string" ? req.body.xml : "", fileName = typeof req.body?.fileName == "string" ? req.body.fileName : "strategy.xml", parsed = parseDerivXmlBot(rawXml, fileName);
    if (!parsed.valid) {
      res.status(400).json(parsed);
      return;
    }
    res.json(parsed);
  }), app.post("/api/bots", requireAuth, (req, res) => {
    let sub = store.getSubscription(req.auth.userId), entitlements = getPlanEntitlements(sub.planId);
    if (store.listBots(req.auth.userId).filter((b) => b.state === "RUNNING").length >= entitlements.maxActiveBots) {
      res.status(403).json({
        error: `Active bot cap (${entitlements.maxActiveBots}) reached for your ${entitlements.name} plan.`,
        code: "PLAN_BOT_LIMIT"
      });
      return;
    }
    let digitTriggerSchema = import_zod2.z.object({
      kind: import_zod2.z.enum([
        "DIGIT_FREQ_BELOW",
        "DIGIT_FREQ_ABOVE",
        "EVEN_STREAK_GTE",
        "ODD_STREAK_GTE",
        "LAST_DIGIT_EQUALS"
      ]),
      digit: import_zod2.z.number().int().min(0).max(9).optional(),
      thresholdPct: import_zod2.z.number().min(0).max(100).optional(),
      minStreak: import_zod2.z.number().int().min(1).max(25).optional(),
      sampleWindow: import_zod2.z.union([import_zod2.z.literal(100), import_zod2.z.literal(200), import_zod2.z.literal(500), import_zod2.z.literal(1e3)]).optional()
    }).optional(), parsed = import_zod2.z.object({
      name: import_zod2.z.string().trim().min(2).max(80),
      description: import_zod2.z.string().max(300).default(""),
      symbol: import_zod2.z.string().min(1),
      accountLoginId: import_zod2.z.string().min(1),
      accountMode: import_zod2.z.enum(["demo", "real"]),
      contractType: tradeContractSchema,
      strategyId: import_zod2.z.string().optional(),
      templateKey: import_zod2.z.string().min(2),
      dsl: import_zod2.z.any(),
      stake: import_zod2.z.number().positive(),
      maxTradesPerSession: import_zod2.z.number().int().min(1).max(500).default(20),
      maxDailyLoss: import_zod2.z.number().positive().default(100),
      maxDrawdownPct: import_zod2.z.number().positive().max(100).default(10),
      maxConsecutiveLosses: import_zod2.z.number().int().min(1).max(20).default(4),
      cooldownSeconds: import_zod2.z.number().int().min(1).max(3600).default(15),
      scheduleStartUtc: import_zod2.z.number().int().min(0).max(23).default(0),
      scheduleEndUtc: import_zod2.z.number().int().min(0).max(23).default(23),
      notifyOnTrade: import_zod2.z.boolean().default(!0),
      paperMode: import_zod2.z.boolean().default(!1),
      runnerMode: import_zod2.z.enum(["SERVER", "BROWSER_OTP"]).default("BROWSER_OTP"),
      barrier: import_zod2.z.string().max(16).optional(),
      targetDigit: import_zod2.z.number().int().min(0).max(9).optional(),
      digitTrigger: digitTriggerSchema,
      useMartingale: import_zod2.z.boolean().default(!1),
      martingaleMultiplier: import_zod2.z.number().min(1.1).max(3).optional(),
      maxMartingaleSteps: import_zod2.z.number().int().min(1).max(5).optional(),
      martingaleAcknowledged: import_zod2.z.boolean().default(!1),
      takeProfitUsd: import_zod2.z.number().positive().optional(),
      stopLossUsd: import_zod2.z.number().positive().optional(),
      xmlSourceName: import_zod2.z.string().max(120).optional()
    }).safeParse(req.body?.config || req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid bot configuration." });
      return;
    }
    if (isDigitBarrierRequired(parsed.data.contractType) && !/^[0-9]$/.test(String(parsed.data.barrier || ""))) {
      res.status(400).json({
        error: `Contract type ${parsed.data.contractType} requires a single barrier digit (0-9).`
      });
      return;
    }
    let mgCheck = validateBotMartingaleConfig(parsed.data);
    if (!mgCheck.valid) {
      res.status(400).json({ error: mgCheck.reason });
      return;
    }
    let bounds = validateBotRiskBounds(req.auth.userId, parsed.data);
    if (!bounds.valid) {
      res.status(400).json({ error: bounds.reason });
      return;
    }
    let now = (/* @__PURE__ */ new Date()).toISOString(), bot = store.saveBot({
      id: generateId("bot"),
      userId: req.auth.userId,
      config: parsed.data,
      state: "READY",
      tradesCount: 0,
      paperTradesCount: 0,
      winsCount: 0,
      lossesCount: 0,
      consecutiveLosses: 0,
      realizedPnl: 0,
      createdAt: now,
      updatedAt: now
    });
    res.status(201).json({ bot });
  }), app.post("/api/bots/:id/transition", requireAuth, (req, res) => {
    let targetState = String(req.body?.state || ""), reason = typeof req.body?.reason == "string" ? req.body.reason : void 0, botRecord = store.getBot(req.auth.userId, String(req.params.id));
    if (!botRecord) {
      res.status(404).json({ error: "Bot not found." });
      return;
    }
    if (targetState === "RUNNING" && !botRecord.config.paperMode) {
      let autoCheck = checkAutomationEligibility(req.auth.userId);
      if (!autoCheck.allowed) {
        res.status(403).json({
          error: autoCheck.reason,
          code: autoCheck.code,
          verificationStatus: autoCheck.verificationStatus
        });
        return;
      }
      if (botRecord.config.accountMode === "real" && !isRealTradingEnabled()) {
        res.status(403).json({
          error: "Real-money automation is disabled on this environment (ENABLE_REAL_TRADING=false). Use a DEMO account.",
          code: "REAL_TRADING_DISABLED"
        });
        return;
      }
    }
    try {
      let bot = botEngine.transitionBotState(req.auth.userId, String(req.params.id), targetState, reason);
      res.json({ bot });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to update bot state." });
    }
  }), app.post("/api/bots/:id/preflight", requireAuth, (req, res) => {
    let userId = req.auth.userId, bot = store.getBot(userId, String(req.params.id));
    if (!bot) {
      res.status(404).json({ error: "Bot not found." });
      return;
    }
    if (!bot.config.paperMode) {
      let autoCheck = checkAutomationEligibility(userId);
      if (!autoCheck.allowed) {
        res.status(403).json({ allowed: !1, code: autoCheck.code, error: autoCheck.reason });
        return;
      }
      if (bot.config.accountMode === "real" && !isRealTradingEnabled()) {
        res.status(403).json({
          allowed: !1,
          code: "REAL_TRADING_DISABLED",
          error: "Real-money automation is disabled (ENABLE_REAL_TRADING=false)."
        });
        return;
      }
    }
    let stake = Number(req.body?.stake ?? bot.config.stake), conn = getSafeDerivConnection(userId), account = conn.accounts.find((a) => a.loginId === bot.config.accountLoginId) || conn.accounts.find((a) => a.loginId === conn.activeLoginId), risk = evaluateTradeRisk({
      userId,
      botId: bot.id,
      symbol: bot.config.symbol,
      stake,
      accountMode: account?.accountType || bot.config.accountMode,
      executionSource: "AUTOMATED",
      accountBalance: account?.balance ?? 0,
      connectionConnected: conn.connected,
      consecutiveLossesOverride: bot.consecutiveLosses
    });
    if (!risk.allowed) {
      res.status(403).json({ allowed: !1, code: risk.ruleCode, error: risk.reason });
      return;
    }
    res.json({ allowed: !0, code: "OK" });
  }), app.post("/api/bots/:id/browser-trade", requireAuth, (req, res) => {
    let userId = req.auth.userId, bot = store.getBot(userId, String(req.params.id));
    if (!bot) {
      res.status(404).json({ error: "Bot not found." });
      return;
    }
    let parsed = import_zod2.z.object({
      contractId: import_zod2.z.string().min(1),
      transactionRef: import_zod2.z.string().optional(),
      accountLoginId: import_zod2.z.string().min(1),
      accountMode: import_zod2.z.enum(["demo", "real"]),
      symbol: import_zod2.z.string().min(1),
      contractType: tradeContractSchema,
      barrier: import_zod2.z.string().max(16).optional(),
      stake: import_zod2.z.number().positive(),
      buyPrice: import_zod2.z.number().nonnegative().optional(),
      payout: import_zod2.z.number().nonnegative(),
      profit: import_zod2.z.number().optional(),
      entrySpot: import_zod2.z.number().optional(),
      exitSpot: import_zod2.z.number().optional(),
      currency: import_zod2.z.string().min(2).max(6),
      status: import_zod2.z.enum(["OPEN", "WON", "LOST", "SOLD", "UNCERTAIN"])
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid browser bot trade payload." });
      return;
    }
    let existing = store.listTrades(userId).find((t) => t.contractId === parsed.data.contractId && t.botId === bot.id), now = (/* @__PURE__ */ new Date()).toISOString(), isSettled = parsed.data.status === "WON" || parsed.data.status === "LOST" || parsed.data.status === "SOLD", saved = store.saveTrade({
      id: existing?.id || generateId("trd"),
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
      targetDigit: parsed.data.barrier !== void 0 && /^[0-9]$/.test(parsed.data.barrier) ? Number(parsed.data.barrier) : void 0,
      stake: parsed.data.stake,
      buyPrice: parsed.data.buyPrice ?? parsed.data.stake,
      currency: parsed.data.currency,
      payout: parsed.data.payout,
      profit: parsed.data.profit ?? 0,
      entrySpot: parsed.data.entrySpot,
      exitSpot: parsed.data.exitSpot,
      status: parsed.data.status,
      executionSource: "AUTOMATED",
      openedAt: existing?.openedAt || now,
      expiresAt: computeTradeExpiresAt(
        existing?.openedAt || now,
        bot.config.dsl?.duration || 1,
        bot.config.dsl?.durationUnit || "t",
        parsed.data.symbol
      ),
      settledAt: isSettled ? now : existing?.settledAt,
      reconciledAt: isSettled ? now : existing?.reconciledAt
    });
    existing || store.incrementBotTradesCount(userId, bot.id), isSettled && (!existing || existing.status !== "WON" && existing.status !== "LOST" && existing.status !== "SOLD") && store.updateBotFromSettlement(
      userId,
      bot.id,
      parsed.data.status,
      parsed.data.profit ?? 0
    ), res.status(existing ? 200 : 201).json({ trade: saved, bot: store.getBot(userId, bot.id) });
  }), app.delete("/api/bots/:id", requireAuth, (req, res) => {
    if (!store.deleteBot(req.auth.userId, String(req.params.id))) return res.status(404).json({ error: "Bot not found." });
    res.json({ ok: !0 });
  }), app.get("/api/risk/limits", requireAuth, (req, res) => {
    res.json({ limits: store.getRiskLimit(req.auth.userId) });
  }), app.put("/api/risk/limits", requireAuth, (req, res) => {
    let parsed = import_zod2.z.object({
      maxStakePerTrade: import_zod2.z.number().positive().max(1e4),
      maxDailyLoss: import_zod2.z.number().positive().max(1e5),
      maxDrawdownPct: import_zod2.z.number().positive().max(100),
      maxOpenExposure: import_zod2.z.number().positive().max(1e5),
      maxConcurrentTrades: import_zod2.z.number().int().min(1).max(25),
      maxConsecutiveLosses: import_zod2.z.number().int().min(1).max(25),
      cooldownSeconds: import_zod2.z.number().int().min(5).max(3600),
      scheduleStartUtc: import_zod2.z.number().int().min(0).max(23),
      scheduleEndUtc: import_zod2.z.number().int().min(0).max(23),
      realAutomationEnabled: import_zod2.z.boolean()
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid risk limit parameters." });
      return;
    }
    let current = store.getRiskLimit(req.auth.userId), saved = store.saveRiskLimit({
      ...current,
      ...parsed.data,
      userId: req.auth.userId,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    });
    store.addAuditLog({
      userId: req.auth.userId,
      actorId: req.auth.userId,
      action: "RISK_LIMITS_UPDATED",
      resourceType: "risk_limits",
      resourceId: req.auth.userId
    }), res.json({ limits: saved });
  }), app.post("/api/risk/emergency-stop", requireAuth, (req, res) => {
    let reason = String(req.body?.reason || "Manual emergency stop triggered by user."), limits = activateEmergencyStop(req.auth.userId, reason);
    res.json({ limits });
  }), app.post("/api/risk/reset-emergency-stop", requireAuth, (req, res) => {
    let current = store.getRiskLimit(req.auth.userId), updated = store.saveRiskLimit({
      ...current,
      emergencyStopActive: !1,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    });
    store.addAuditLog({
      userId: req.auth.userId,
      actorId: req.auth.userId,
      action: "EMERGENCY_STOP_RESET",
      resourceType: "risk_limits",
      resourceId: req.auth.userId
    }), res.json({ limits: updated });
  }), app.get("/api/risk/events", requireAuth, (req, res) => {
    res.json({ events: store.listRiskEvents(req.auth.userId) });
  }), app.get("/api/wallet/summary", requireAuth, async (req, res) => {
    let userId = req.auth.userId, accounts = getWalletSummaryForUser(userId), cashierLinks = getCashierLinks(), conn = getSafeDerivConnection(userId, getRequestOrigin(req)), paymentScopeGranted = conn.scopes.includes("payment"), forceRefresh = req.query.refresh === "1", wallets = [], walletsCached = !1, walletsError = null;
    if (conn.connected && paymentScopeGranted)
      try {
        let wRes = await fetchDerivWallets(userId, { forceRefresh });
        wallets = wRes.wallets, walletsCached = wRes.cached;
      } catch (err) {
        err instanceof DerivApiAuthError ? walletsError = "REQUIRES_REAUTHORIZATION" : walletsError = err instanceof Error ? err.message : "Unable to fetch Deriv wallets.";
      }
    else (conn.status === "REQUIRES_REAUTHORIZATION" || conn.status === "EXPIRED") && (walletsError = "REQUIRES_REAUTHORIZATION");
    res.json({
      accounts,
      cashierLinks,
      wallets,
      walletsCached,
      walletsError,
      paymentScopeGranted,
      transfersEnabled: isWalletTransfersEnabled()
    });
  }), app.get("/api/wallet/transactions", requireAuth, async (req, res) => {
    let walletType = typeof req.query.walletType == "string" ? req.query.walletType : "main", currency = typeof req.query.currency == "string" ? req.query.currency : void 0, startDateTime = typeof req.query.startDateTime == "string" ? req.query.startDateTime : void 0, endDateTime = typeof req.query.endDateTime == "string" ? req.query.endDateTime : void 0, perPageRaw = req.query.perPage !== void 0 ? Number(req.query.perPage) : void 0, pageCursor = typeof req.query.pageCursor == "string" ? req.query.pageCursor : void 0, forceRefresh = req.query.refresh === "1";
    try {
      let result = await fetchDerivWalletTransactions(req.auth.userId, {
        walletType,
        currency,
        startDateTime,
        endDateTime,
        perPage: Number.isFinite(perPageRaw) ? perPageRaw : void 0,
        pageCursor,
        forceRefresh
      });
      res.json(result);
    } catch (err) {
      if (err instanceof DerivApiAuthError) {
        res.status(401).json({ error: err.message, code: "REQUIRES_REAUTHORIZATION" });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to load wallet transactions." });
    }
  }), app.get("/api/wallet/export", requireAuth, async (req, res) => {
    let walletType = typeof req.query.walletType == "string" ? req.query.walletType : "main";
    try {
      let csv = await exportTransactionsCsv(req.auth.userId, walletType);
      res.setHeader("Content-Type", "text/csv; charset=utf-8"), res.setHeader("Content-Disposition", `attachment; filename="quantis-wallet-${walletType}.csv"`), res.send(csv);
    } catch (err) {
      if (err instanceof DerivApiAuthError) {
        res.status(401).json({ error: err.message, code: "REQUIRES_REAUTHORIZATION" });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to export wallet transactions." });
    }
  }), app.get("/api/wallet/exchange-rate", requireAuth, async (req, res) => {
    if (!isWalletTransfersEnabled()) {
      res.status(403).json({ error: "Own-account wallet transfers are disabled on this deployment." });
      return;
    }
    let sourceCurrency = String(req.query.sourceCurrency || "").trim(), destinationCurrency = String(req.query.destinationCurrency || "").trim();
    if (!sourceCurrency || !destinationCurrency) {
      res.status(400).json({ error: "sourceCurrency and destinationCurrency are required." });
      return;
    }
    try {
      let rate = await fetchDerivExchangeRate(req.auth.userId, {
        sourceCurrency,
        destinationCurrency
      });
      res.json(rate);
    } catch (err) {
      if (err instanceof DerivApiAuthError) {
        res.status(401).json({ error: err.message, code: "REQUIRES_REAUTHORIZATION" });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : "Unable to fetch exchange rate." });
    }
  });
  let transferPayloadSchema = import_zod2.z.object({
    requestId: import_zod2.z.string().min(4).max(120).optional(),
    fromAccount: import_zod2.z.string().min(1).max(64),
    toAccount: import_zod2.z.string().min(1).max(64),
    amount: import_zod2.z.union([import_zod2.z.number().positive(), import_zod2.z.string().regex(/^\d+(\.\d+)?$/)]),
    currency: import_zod2.z.string().min(2).max(10),
    destinationCurrency: import_zod2.z.string().min(2).max(10).optional(),
    rateToken: import_zod2.z.string().min(1).optional(),
    platformTransfer: import_zod2.z.boolean().optional()
  });
  app.post("/api/wallet/transfers/validate", requireAuth, async (req, res) => {
    if (!isWalletTransfersEnabled()) {
      res.status(403).json({ error: "Own-account wallet transfers are disabled on this deployment." });
      return;
    }
    let parsed = transferPayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid transfer validation payload." });
      return;
    }
    if (parsed.data.amount === void 0) {
      res.status(400).json({ error: "Transfer amount is required." });
      return;
    }
    let transferPayload = {
      ...parsed.data,
      amount: parsed.data.amount
    };
    try {
      let result = await validateDerivTransfer(req.auth.userId, transferPayload);
      res.json(result);
    } catch (err) {
      if (err instanceof DerivApiAuthError) {
        res.status(401).json({ error: err.message, code: "REQUIRES_REAUTHORIZATION" });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : "Transfer validation failed." });
    }
  }), app.post("/api/wallet/transfers", requireAuth, rateLimit(20, 6e4), async (req, res) => {
    if (!isWalletTransfersEnabled()) {
      res.status(403).json({ error: "Own-account wallet transfers are disabled on this deployment." });
      return;
    }
    let parsed = transferPayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid transfer payload." });
      return;
    }
    if (parsed.data.amount === void 0) {
      res.status(400).json({ error: "Transfer amount is required." });
      return;
    }
    let transferPayload = {
      ...parsed.data,
      amount: parsed.data.amount
    };
    try {
      let result = await executeDerivTransfer(req.auth.userId, transferPayload);
      res.status(201).json(result);
    } catch (err) {
      if (err instanceof DerivApiAuthError) {
        res.status(401).json({ error: err.message, code: "REQUIRES_REAUTHORIZATION" });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : "Transfer execution failed." });
    }
  }), app.get("/api/journal", requireAuth, (req, res) => {
    res.json({ entries: store.listJournalEntries(req.auth.userId) });
  }), app.post("/api/journal", requireAuth, (req, res) => {
    let parsed = import_zod2.z.object({
      id: import_zod2.z.string().optional(),
      tradeId: import_zod2.z.string().optional(),
      title: import_zod2.z.string().trim().min(2).max(160),
      notes: import_zod2.z.string().max(4e3).default(""),
      strategyTag: import_zod2.z.string().max(60).default("General"),
      marketObservation: import_zod2.z.string().max(2e3).default(""),
      reflection: import_zod2.z.string().max(2e3).default("")
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid journal entry." });
      return;
    }
    let now = (/* @__PURE__ */ new Date()).toISOString(), entry = store.saveJournalEntry({
      id: parsed.data.id || generateId("jrn"),
      userId: req.auth.userId,
      tradeId: parsed.data.tradeId,
      title: parsed.data.title,
      notes: parsed.data.notes,
      strategyTag: parsed.data.strategyTag,
      marketObservation: parsed.data.marketObservation,
      reflection: parsed.data.reflection,
      createdAt: now,
      updatedAt: now
    });
    res.status(201).json({ entry });
  }), app.delete("/api/journal/:id", requireAuth, (req, res) => {
    if (!store.deleteJournalEntry(req.auth.userId, String(req.params.id))) return res.status(404).json({ error: "Journal entry not found." });
    res.json({ ok: !0 });
  }), app.get("/api/notifications", requireAuth, (req, res) => {
    res.json({ notifications: store.listNotifications(req.auth.userId) });
  }), app.post("/api/notifications/:id/read", requireAuth, (req, res) => {
    if (!store.markNotificationRead(req.auth.userId, String(req.params.id))) return res.status(404).json({ error: "Notification not found." });
    res.json({ ok: !0 });
  }), app.post("/api/notifications/read-all", requireAuth, (req, res) => {
    store.markAllNotificationsRead(req.auth.userId), res.json({ ok: !0 });
  }), app.get("/api/billing/plans", (_req, res) => {
    res.json({
      plans: Object.values(PLAN_ENTITLEMENTS),
      stripeConfigured: !!process.env.STRIPE_SECRET_KEY
    });
  }), app.get("/api/billing/subscription", requireAuth, (req, res) => {
    let sub = store.getSubscription(req.auth.userId);
    res.json({ subscription: { ...sub, entitlements: getPlanEntitlements(sub.planId) } });
  }), app.post("/api/billing/select-plan", requireAuth, (req, res) => {
    let planId = String(req.body?.planId || "");
    if (!(planId in PLAN_ENTITLEMENTS)) {
      res.status(400).json({ error: "Unknown subscription tier." });
      return;
    }
    if (planId !== "free" && !process.env.STRIPE_SECRET_KEY) {
      res.status(503).json({
        error: "Paid plan checkout requires STRIPE_SECRET_KEY configuration on the server.",
        code: "BILLING_PROVIDER_UNCONFIGURED"
      });
      return;
    }
    let sub = store.setSubscription({
      userId: req.auth.userId,
      planId,
      status: "ACTIVE",
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    });
    res.json({ subscription: { ...sub, entitlements: getPlanEntitlements(sub.planId) } });
  });
  let resolveSenderLabel = (userId) => {
    let u = store.findUserById(userId), conn = getSafeDerivConnection(userId);
    return u?.fullName || conn.activeLoginId || userId;
  };
  app.get("/api/support/tickets", requireAuth, (req, res) => {
    res.json({ tickets: store.listSupportTickets(req.auth.userId) });
  }), app.post("/api/support/tickets", requireAuth, (req, res) => {
    let parsed = import_zod2.z.object({
      subject: import_zod2.z.string().trim().min(3).max(160),
      category: import_zod2.z.string().trim().min(2).max(60).default("General"),
      priority: import_zod2.z.enum(["LOW", "NORMAL", "HIGH"]).default("NORMAL"),
      message: import_zod2.z.string().trim().min(5).max(4e3)
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid ticket submission." });
      return;
    }
    let now = (/* @__PURE__ */ new Date()).toISOString(), ticket = store.saveSupportTicket({
      id: generateId("tkt"),
      userId: req.auth.userId,
      subject: parsed.data.subject,
      category: parsed.data.category,
      priority: parsed.data.priority,
      status: "OPEN",
      messages: [
        {
          id: generateId("msg"),
          senderRole: req.auth.role,
          senderLabel: resolveSenderLabel(req.auth.userId),
          body: parsed.data.message,
          createdAt: now
        }
      ],
      createdAt: now,
      updatedAt: now
    });
    res.status(201).json({ ticket });
  }), app.post("/api/support/tickets/:id/reply", requireAuth, (req, res) => {
    let ticket = store.listSupportTickets(req.auth.userId).find((t) => t.id === req.params.id);
    if (!ticket) return res.status(404).json({ error: "Support ticket not found." });
    let body = String(req.body?.message || "").trim();
    if (body.length < 2) return res.status(400).json({ error: "Reply cannot be empty." });
    let now = (/* @__PURE__ */ new Date()).toISOString(), updated = store.saveSupportTicket({
      ...ticket,
      messages: [
        ...ticket.messages,
        {
          id: generateId("msg"),
          senderRole: req.auth.role,
          senderLabel: resolveSenderLabel(req.auth.userId),
          body,
          createdAt: now
        }
      ],
      updatedAt: now
    });
    res.json({ ticket: updated });
  }), app.get("/api/ai/status", requireAuth, (req, res) => {
    let sub = store.getSubscription(req.auth.userId), entitlements = getPlanEntitlements(sub.planId), used = store.getAiUsage(req.auth.userId);
    res.json({
      configured: isAiConfigured(),
      dailyQuota: entitlements.aiDailyQuota,
      usedToday: used,
      remainingQuota: Math.max(0, entitlements.aiDailyQuota - used)
    });
  }), app.post("/api/ai/query", requireAuth, rateLimit(20, 6e4), async (req, res) => {
    let prompt = String(req.body?.prompt || "").trim(), symbol = typeof req.body?.symbol == "string" ? req.body.symbol : void 0, context = req.body?.context && typeof req.body.context == "object" ? {
      route: typeof req.body.context.route == "string" ? req.body.context.route.slice(0, 120) : void 0,
      pageTitle: typeof req.body.context.pageTitle == "string" ? req.body.context.pageTitle.slice(0, 80) : void 0
    } : void 0;
    if (prompt.length < 2 || prompt.length > 2e3) {
      res.status(400).json({ error: "Prompt must be between 2 and 2000 characters." });
      return;
    }
    try {
      let result = await runQuantisAiQuery({ userId: req.auth.userId, prompt, symbol, context });
      res.json(result);
    } catch (err) {
      let status = err.statusCode || 500, code = err.code || "AI_ERROR";
      res.status(status).json({ error: err instanceof Error ? err.message : "AI request failed.", code });
    }
  }), app.post("/api/ai/journal-coach", requireAuth, rateLimit(12, 6e4), async (req, res) => {
    let coach = await runJournalCoach(req.auth.userId);
    res.json(coach);
  });
  let adminGuard = requireRoles(["SUPPORT", "MODERATOR", "ADMIN", "SUPER_ADMIN"]);
  app.get("/api/admin/overview", adminGuard, async (_req, res) => {
    let users = store.listUsers(), connections = store.listAllDerivConnections(), bots = store.listBots(), trades = store.listTrades(), tickets = store.listSupportTickets(), db = await checkDatabaseReadiness();
    res.json({
      stats: {
        totalUsers: users.length,
        activeUsers: users.filter((u) => u.status === "ACTIVE").length,
        connectedDerivAccounts: connections.filter((c) => c.status === "CONNECTED").length,
        runningBots: bots.filter((b) => b.state === "RUNNING").length,
        riskLockedBots: bots.filter((b) => b.state === "RISK_LOCKED").length,
        totalTrades: trades.length,
        realTradesCount: trades.filter((t) => t.accountMode === "real" && t.status !== "FAILED").length,
        configuredMarkupPct: getConfiguredMarkupPct(),
        schemaMismatchesCount: getSchemaMismatchDiagnostics().totalMismatches,
        openSupportTickets: tickets.filter((t) => t.status === "OPEN" || t.status === "IN_PROGRESS").length
      },
      database: db,
      feed: derivGateway.getStatus()
    });
  }), app.get("/api/admin/users", adminGuard, (_req, res) => {
    let subs = store.listAllSubscriptions(), conns = store.listAllDerivConnections(), users = store.listUsers().map((u) => {
      let sub = subs.find((s) => s.userId === u.id), conn = conns.find((c) => c.userId === u.id);
      return {
        ...sanitizeUser(u),
        planId: sub?.planId || "free",
        derivStatus: conn?.status || "DISCONNECTED",
        derivAccountsCount: conn?.accounts.length || 0
      };
    });
    res.json({ users });
  }), app.patch("/api/admin/users/:id/status", requireRoles(["ADMIN", "SUPER_ADMIN"]), (req, res) => {
    let target = store.findUserById(String(req.params.id));
    if (!target) return res.status(404).json({ error: "User not found." });
    let status = String(req.body?.status || "");
    if (!["ACTIVE", "SUSPENDED"].includes(status)) {
      res.status(400).json({ error: "Status must be ACTIVE or SUSPENDED." });
      return;
    }
    let updated = store.upsertUser({ ...target, status, updatedAt: (/* @__PURE__ */ new Date()).toISOString() });
    store.addAuditLog({
      userId: target.id,
      actorId: req.auth.userId,
      action: `ADMIN_USER_STATUS_${status}`,
      resourceType: "user",
      resourceId: target.id
    }), res.json({ user: sanitizeUser(updated) });
  }), app.patch("/api/admin/users/:id/role", requireRoles(["SUPER_ADMIN"]), (req, res) => {
    let target = store.findUserById(String(req.params.id));
    if (!target) return res.status(404).json({ error: "User not found." });
    let role = String(req.body?.role || "");
    if (!["USER", "SUPPORT", "MODERATOR", "ADMIN", "SUPER_ADMIN"].includes(role)) {
      res.status(400).json({ error: "Invalid role." });
      return;
    }
    let updated = store.upsertUser({ ...target, role, updatedAt: (/* @__PURE__ */ new Date()).toISOString() });
    store.addAuditLog({
      userId: target.id,
      actorId: req.auth.userId,
      action: `ADMIN_ROLE_ASSIGNED_${role}`,
      resourceType: "user",
      resourceId: target.id
    }), res.json({ user: sanitizeUser(updated) });
  }), app.get("/api/admin/connections", adminGuard, (_req, res) => {
    let connections = store.listAllDerivConnections().map((c) => ({
      userId: c.userId,
      primaryLoginId: c.primaryLoginId,
      activeLoginId: c.activeLoginId,
      status: c.status,
      scopes: c.scopes,
      accounts: c.accounts,
      lastSyncedAt: c.lastSyncedAt
    }));
    res.json({ connections });
  }), app.get("/api/admin/bots", adminGuard, (_req, res) => {
    res.json({ bots: store.listBots() });
  }), app.post("/api/admin/bots/:id/halt", requireRoles(["ADMIN", "SUPER_ADMIN", "MODERATOR"]), (req, res) => {
    let bot = store.listBots().find((b) => b.id === req.params.id);
    if (!bot) return res.status(404).json({ error: "Bot not found." });
    let updated = store.saveBot({
      ...bot,
      state: "RISK_LOCKED",
      haltReason: String(req.body?.reason || "Halted by platform administrator."),
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    });
    store.addNotification(bot.userId, "BOT_STATUS", `Bot Halted by Admin (${bot.config.name})`, updated.haltReason || "Risk review."), store.addAuditLog({
      userId: bot.userId,
      actorId: req.auth.userId,
      action: "ADMIN_BOT_HALTED",
      resourceType: "bot",
      resourceId: bot.id
    }), res.json({ bot: updated });
  }), app.get("/api/admin/subscriptions", adminGuard, (_req, res) => {
    res.json({ subscriptions: store.listAllSubscriptions() });
  }), app.get("/api/admin/commissions", adminGuard, async (req, res) => {
    let fromDate = typeof req.query.from == "string" && req.query.from.trim() ? req.query.from.trim().slice(0, 10) : void 0, toDate = typeof req.query.to == "string" && req.query.to.trim() ? req.query.to.trim().slice(0, 10) : void 0, statistics = await store.listMarkupStatisticsAsync(fromDate, toDate), report = buildCommissionsReport({
      trades: store.listTrades(),
      statistics,
      fromDate,
      toDate
    });
    res.json(report);
  }), app.post("/api/admin/commissions/reconcile", requireRoles(["ADMIN", "SUPER_ADMIN"]), async (req, res) => {
    let fromDate = typeof req.body?.from == "string" && req.body.from.trim() ? req.body.from.trim().slice(0, 10) : void 0, toDate = typeof req.body?.to == "string" && req.body.to.trim() ? req.body.to.trim().slice(0, 10) : void 0, adminConn = store.getDerivConnection(req.auth.userId), adminAccessToken = adminConn?.accessToken && adminConn.scopes.includes("application_read") ? adminConn.accessToken : void 0;
    try {
      let outcome = await reconcileMarkupStatistics({
        fromDate,
        toDate,
        adminAccessToken
      });
      res.json(outcome);
    } catch (err) {
      res.status(502).json({
        reconciled: !1,
        error: err instanceof Error ? err.message : "Unable to reconcile Deriv markup statistics."
      });
    }
  }), app.get("/api/admin/commissions/export", adminGuard, async (req, res) => {
    let fromDate = typeof req.query.from == "string" && req.query.from.trim() ? req.query.from.trim().slice(0, 10) : void 0, toDate = typeof req.query.to == "string" && req.query.to.trim() ? req.query.to.trim().slice(0, 10) : void 0, statistics = await store.listMarkupStatisticsAsync(fromDate, toDate), report = buildCommissionsReport({
      trades: store.listTrades(),
      statistics,
      fromDate,
      toDate
    }), csv = exportCommissionsCsv(report);
    res.setHeader("Content-Type", "text/csv; charset=utf-8"), res.setHeader("Content-Disposition", 'attachment; filename="quantis-commissions-report.csv"'), res.send(csv);
  }), app.get("/api/admin/partner-overview", adminGuard, async (req, res) => {
    let cfg = getDerivOAuthConfig(), pat = process.env.DERIV_OWNER_PAT?.trim(), startDate = typeof req.query.start_date == "string" && req.query.start_date.trim() ? req.query.start_date.trim().slice(0, 10) : new Date(Date.now() - 29 * 864e5).toISOString().slice(0, 10), endDate = typeof req.query.end_date == "string" && req.query.end_date.trim() ? req.query.end_date.trim().slice(0, 10) : (/* @__PURE__ */ new Date()).toISOString().slice(0, 10), attrs = store.listAllAttributions(), localSummary = {
      signupsInitiated: attrs.filter((a) => a.signupInitiatedOnQuantis).length,
      verifiedTagged: attrs.filter((a) => a.verificationStatus === "VERIFIED_TAGGED").length,
      notTagged: attrs.filter((a) => a.verificationStatus === "NOT_TAGGED").length,
      unverified: attrs.filter((a) => !a.verificationStatus || a.verificationStatus === "UNVERIFIED").length
    };
    if (!pat || !cfg.clientId) {
      res.json({
        connected: !1,
        status: "PARTNER REPORTING NOT CONNECTED",
        reason: "DERIV_OWNER_PAT and DERIV_CLIENT_ID must be configured to query live Deriv partner analytics.",
        overview: null,
        localSummary
      });
      return;
    }
    try {
      let overviewUrl = new URL(`${cfg.apiRootUrl}/partners/analytics/v1/overview`);
      overviewUrl.searchParams.set("start_date", startDate), overviewUrl.searchParams.set("end_date", endDate);
      let ovResp = await fetch(overviewUrl.toString(), {
        method: "GET",
        headers: {
          Authorization: `Bearer ${pat}`,
          "Deriv-App-ID": cfg.clientId,
          Accept: "application/json"
        },
        signal: AbortSignal.timeout(5e3)
      });
      if (!ovResp.ok) {
        let errDetail = await ovResp.text().catch(() => "");
        res.json({
          connected: !1,
          status: "PARTNER REPORTING NOT CONNECTED",
          reason: `Deriv partner overview returned HTTP ${ovResp.status}: ${errDetail.slice(0, 160) || ovResp.statusText}`,
          overview: null,
          localSummary
        });
        return;
      }
      let rawJson = await ovResp.json(), parsed = PartnerAnalyticsOverviewEnvelopeSchema.safeParse(rawJson);
      res.json({
        connected: !0,
        status: "CONNECTED",
        overview: parsed.success ? parsed.data.data : rawJson,
        localSummary
      });
    } catch (err) {
      res.json({
        connected: !1,
        status: "PARTNER REPORTING NOT CONNECTED",
        reason: err instanceof Error ? err.message : "Unable to reach Deriv partner reporting API.",
        overview: null,
        localSummary
      });
    }
  }), app.post("/api/admin/partner-tags/check", requireRoles(["ADMIN", "SUPER_ADMIN"]), async (req, res) => {
    let cfg = getDerivOAuthConfig(), pat = process.env.DERIV_OWNER_PAT?.trim();
    if (!pat || !cfg.clientId) {
      res.json({
        connected: !1,
        status: "PARTNER REPORTING NOT CONNECTED",
        reason: "DERIV_OWNER_PAT and DERIV_CLIENT_ID are required to verify client tags with Deriv.",
        checkedCount: 0,
        results: []
      });
      return;
    }
    let requestedIds = Array.isArray(req.body?.loginIds) ? req.body.loginIds.filter((x) => typeof x == "string" && x.trim().length > 0).map((x) => x.trim()) : [], defaultLoginIds = store.listAllDerivConnections().flatMap((c) => c.accounts.map((a) => a.loginId)), loginIds = Array.from(new Set(requestedIds.length > 0 ? requestedIds : defaultLoginIds)).slice(0, 100);
    if (loginIds.length === 0) {
      res.json({
        connected: !0,
        status: "CONNECTED",
        checkedCount: 0,
        results: []
      });
      return;
    }
    try {
      let resp = await fetch(`${cfg.apiRootUrl}/partners/client-tags/check`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${pat}`,
          "Deriv-App-ID": cfg.clientId,
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        body: JSON.stringify({ account_ids: loginIds }),
        signal: AbortSignal.timeout(6e3)
      });
      if (!resp.ok) {
        let errText = await resp.text().catch(() => "");
        res.json({
          connected: !1,
          status: "PARTNER REPORTING NOT CONNECTED",
          reason: `Deriv client-tags/check returned HTTP ${resp.status}: ${errText.slice(0, 180) || resp.statusText}`,
          checkedCount: 0,
          results: []
        });
        return;
      }
      let payload = await resp.json(), parsed = parsePartnerClientTagsPayload(payload), checkedAt = (/* @__PURE__ */ new Date()).toISOString();
      for (let row of parsed) {
        let ownerId = store.findUserIdByDerivAccounts([row.accountId]);
        if (ownerId) {
          let verificationStatus = row.isTagged === !0 ? "VERIFIED_TAGGED" : row.isTagged === !1 ? "NOT_TAGGED" : "UNKNOWN";
          store.updateAttributionVerification(ownerId, {
            verificationStatus,
            isTaggedByDeriv: row.isTagged,
            checkedAt
          });
        }
      }
      res.json({
        connected: !0,
        status: "CONNECTED",
        checkedCount: parsed.length,
        checkedAt,
        results: parsed
      });
    } catch (err) {
      res.json({
        connected: !1,
        status: "PARTNER REPORTING NOT CONNECTED",
        reason: err instanceof Error ? err.message : "Unable to reach Deriv client-tags API.",
        checkedCount: 0,
        results: []
      });
    }
  }), app.get("/api/admin/audit", adminGuard, (_req, res) => {
    res.json({ logs: store.listAuditLogs() });
  }), app.get("/api/admin/support", adminGuard, (_req, res) => {
    res.json({ tickets: store.listSupportTickets() });
  }), app.post("/api/admin/support/:id/reply", adminGuard, (req, res) => {
    let ticket = store.listSupportTickets().find((t) => t.id === req.params.id);
    if (!ticket) return res.status(404).json({ error: "Ticket not found." });
    let body = String(req.body?.message || "").trim();
    if (!body) return res.status(400).json({ error: "Message required." });
    let now = (/* @__PURE__ */ new Date()).toISOString(), updated = store.saveSupportTicket({
      ...ticket,
      status: req.body?.status || "IN_PROGRESS",
      messages: [
        ...ticket.messages,
        {
          id: generateId("msg"),
          senderRole: req.auth.role,
          senderLabel: resolveSenderLabel(req.auth.userId),
          body,
          createdAt: now
        }
      ],
      updatedAt: now
    });
    res.json({ ticket: updated });
  }), app.get("/api/admin/system", adminGuard, async (_req, res) => {
    let db = await checkDatabaseReadiness(), notif = getNotificationDeliveryStatus();
    res.json({
      runtime: {
        nodeVersion: process.version,
        uptimeSeconds: Math.floor(process.uptime()),
        env: "production"
      },
      database: db,
      integrations: {
        derivOAuthConfigured: isDerivOAuthConfigured(),
        aiConfigured: isAiConfigured(),
        stripeConfigured: !!process.env.STRIPE_SECRET_KEY,
        emailConfigured: notif.emailConfigured,
        telegramConfigured: notif.telegramConfigured,
        ownerPatConfigured: !!process.env.DERIV_OWNER_PAT?.trim(),
        walletTransfersEnabled: isWalletTransfersEnabled(),
        configuredMarkupPct: getConfiguredMarkupPct()
      },
      feed: derivGateway.getStatus(),
      schemaMismatches: getSchemaMismatchDiagnostics()
    });
  }), app.get("/api/admin/diagnostics", adminGuard, async (_req, res) => {
    let users = store.listUsers(), bots = store.listBots(), attributions = store.listAllAttributions(), attempts = await store.listOAuthAttemptsAsync(50), totalAiUsedToday = users.reduce((sum, u) => sum + store.getAiUsage(u.id), 0);
    res.json({
      oauthAttempts: attempts,
      schemaMismatches: getSchemaMismatchDiagnostics(),
      attributionsSummary: {
        totalAttributedUsers: attributions.length,
        partnerSignupsInitiated: attributions.filter((a) => a.derivPartnerReferral?.status === "INITIATED").length,
        partnerSignupsConnected: attributions.filter((a) => a.derivPartnerReferral?.status === "CONNECTED").length
      },
      botHealth: {
        total: bots.length,
        running: bots.filter((b) => b.state === "RUNNING").length,
        riskLocked: bots.filter((b) => b.state === "RISK_LOCKED").length,
        requiresReauth: bots.filter((b) => b.state === "REQUIRES_REAUTHORIZATION").length,
        paperModeBots: bots.filter((b) => !!b.config.paperMode).length
      },
      aiUsageToday: totalAiUsedToday
    });
  }), app.use("/api/*", (_req, res) => {
    res.status(404).json({ error: "API endpoint not found." });
  }), app.use((err, req, res, _next) => {
    logger.error("Unhandled Express API error", {
      method: req.method,
      path: req.path,
      error: err instanceof Error ? err.message : "Unknown error"
    }), !res.headersSent && res.status(500).json({ error: "Internal server error.", code: "INTERNAL_SERVER_ERROR" });
  });
  let isProd = !0, distDir = import_path2.default.join(process.cwd(), "dist");
  if (!isProd && !process.env.VITEST && !process.env.VERCEL) {
    let vitePkg = "vite", { createServer: createViteServer } = await import(
      /* @vite-ignore */
      vitePkg
    ), vite = await createViteServer({
      server: { middlewareMode: !0, hmr: !1 },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else !process.env.VERCEL && import_fs2.default.existsSync(distDir) && (app.use(import_express.default.static(distDir)), app.get("*", (_req, res) => {
    res.sendFile(import_path2.default.join(distDir, "index.html"));
  }));
  return app;
}
var serverlessReadinessPromise = null;
async function syncServerlessReadinessOnce() {
  return serverlessReadinessPromise || (serverlessReadinessPromise = (async () => {
    runtimeReadiness.hydrationAttempted = !0;
    try {
      let db = await checkDatabaseReadiness();
      if (runtimeReadiness.dbConnected = db.connected, !db.connected) {
        runtimeReadiness.hydrationComplete = !1, runtimeReadiness.lastError = db.detail || "PostgreSQL unavailable.";
        return;
      }
      let mig = await verifyMigrationsAppliedInPrisma();
      if (runtimeReadiness.migrationsVerified = mig.applied, !mig.applied) {
        runtimeReadiness.hydrationComplete = !1, runtimeReadiness.lastError = mig.reason || "Prisma migrations not applied.";
        return;
      }
      await store.hydrateSignalsFromPrisma().catch(() => {
      }), runtimeReadiness.hydrationComplete = !0, runtimeReadiness.lastError = null;
    } catch (err) {
      runtimeReadiness.hydrationComplete = !1, runtimeReadiness.lastError = err instanceof Error ? err.message : "Readiness probe failed.";
    }
  })(), serverlessReadinessPromise);
}
async function hydratePersistentRuntimeState() {
  let isStrictProd = !process.env.VITEST;
  runtimeReadiness.hydrationAttempted = !0;
  let db = await checkDatabaseReadiness();
  if (runtimeReadiness.dbConnected = db.connected, !db.connected) {
    if (runtimeReadiness.hydrationComplete = !1, runtimeReadiness.lastError = db.detail || "PostgreSQL unavailable.", isStrictProd)
      throw logger.error("Startup hydration aborted: PostgreSQL unavailable", { detail: db.detail }), new Error(`Startup hydration failed: ${db.detail || "PostgreSQL unavailable."}`);
    logger.info("PostgreSQL unavailable in non-production mode; continuing with local transactional persistence", {
      detail: db.detail
    });
    return;
  }
  let mig = await verifyMigrationsAppliedInPrisma();
  if (runtimeReadiness.migrationsVerified = mig.applied, !mig.applied) {
    if (runtimeReadiness.hydrationComplete = !1, runtimeReadiness.lastError = mig.reason || "Prisma migrations not applied.", isStrictProd)
      throw logger.error("Startup migration check failed", { reason: mig.reason }), new Error(`Startup migration check failed: ${mig.reason}`);
    logger.info("Startup migration check skipped in non-production mode", { reason: mig.reason });
  }
  let hydrated = await fetchActiveWorkspacesFromPrisma();
  store.hydrateActiveWorkspacesFromPersistence(hydrated.workspaces, hydrated.derivConnections), await store.hydrateSignalsFromPrisma(), runtimeReadiness.hydrationComplete = !0, runtimeReadiness.hydratedUsers = hydrated.counts.hydratedUsers, runtimeReadiness.openTrades = hydrated.counts.openTrades, runtimeReadiness.runningBots = hydrated.counts.runningBots, runtimeReadiness.lastError = null, logger.info("Hydrated active worker workspaces from PostgreSQL", hydrated.counts);
}
async function startServer() {
  assertProductionEnvValidOrExit();
  let port = Number(process.env.PORT || 3e3);
  await hydratePersistentRuntimeState();
  let app = await createApp(), server = import_http.default.createServer(app), signalEvalRunning = !1, alertEvalRunning = !1, cleanupRunning = !1, markupReconcileRunning = !1, signalTimer = null, alertTimer = null, cleanupTimer = null, markupReconcileTimer = null, loopsActive = !1, startLeaderLoops = () => {
    loopsActive || (loopsActive = !0, logger.info("Starting active QUANTIS worker loops and Deriv gateway"), derivGateway.connect().catch(() => {
    }), botEngine.startLoop(8e3), tradeSettler.startLoop(2500), signalTimer = setInterval(async () => {
      if (!signalEvalRunning) {
        signalEvalRunning = !0;
        try {
          await evaluateSignalsLifecycle(60);
        } catch {
        } finally {
          signalEvalRunning = !1;
        }
      }
    }, 6e4), alertTimer = setInterval(async () => {
      if (!alertEvalRunning) {
        alertEvalRunning = !0;
        try {
          let userIds = Array.from(new Set(store.listMarketAlerts().filter((a) => a.active).map((a) => a.userId)));
          for (let uid of userIds)
            await evaluateMarketAlertsForUser(uid);
        } catch {
        } finally {
          alertEvalRunning = !1;
        }
      }
    }, 3e4), cleanupTimer = setInterval(async () => {
      if (!cleanupRunning) {
        cleanupRunning = !0;
        try {
          await cleanupExpiredPersistenceRowsInPrisma();
        } catch {
        } finally {
          cleanupRunning = !1;
        }
      }
    }, 10 * 6e4), cleanupTimer.unref?.(), process.env.DERIV_OWNER_PAT?.trim() && (markupReconcileTimer = setInterval(async () => {
      if (!markupReconcileRunning) {
        markupReconcileRunning = !0;
        try {
          await reconcileMarkupStatistics();
        } catch {
        } finally {
          markupReconcileRunning = !1;
        }
      }
    }, 60 * 6e4), markupReconcileTimer.unref?.()));
  }, stopLeaderLoops = () => {
    loopsActive && (loopsActive = !1, signalTimer && (clearInterval(signalTimer), signalTimer = null), alertTimer && (clearInterval(alertTimer), alertTimer = null), cleanupTimer && (clearInterval(cleanupTimer), cleanupTimer = null), markupReconcileTimer && (clearInterval(markupReconcileTimer), markupReconcileTimer = null), botEngine.stopLoop(), tradeSettler.stopLoop(), derivGateway.disconnect());
  };
  server.listen(port, "0.0.0.0", () => {
    console.log(`[QUANTIS] Server listening on http://0.0.0.0:${port}`), leaderLock.hasConnectionUrl() && !0 ? leaderLock.start({
      onAcquire: () => startLeaderLoops(),
      onLose: () => stopLeaderLoops()
    }) : startLeaderLoops();
  });
  let shutdown = () => {
    stopLeaderLoops(), leaderLock.stop().catch(() => {
    }).finally(() => {
      server.close(() => process.exit(0));
    });
  };
  process.once("SIGTERM", shutdown), process.once("SIGINT", shutdown);
}
var isDirectRun = typeof process < "u" && Array.isArray(process.argv) && (process.argv[1]?.endsWith("server.ts") || process.argv[1]?.endsWith("server.cjs"));
isDirectRun && !process.env.VERCEL && !process.env.VITEST && startServer().catch((err) => {
  console.error("[QUANTIS] Failed to start server:", err), process.exit(1);
});

// api/_handler.ts
var appPromise = null;
async function getServerlessApp() {
  return appPromise || (appPromise = (async () => (await syncServerlessReadinessOnce(), createApp()))().catch((err) => {
    throw appPromise = null, err;
  })), appPromise;
}
function normalizeVercelApiRequestUrl(req) {
  let rawUrl = req.url || "/", parsedUrl;
  try {
    parsedUrl = new URL(rawUrl, "https://localhost");
  } catch {
    parsedUrl = new URL("/", "https://localhost");
  }
  let query = req.query || {}, pathParam = query.__path ?? query["...path"] ?? query.path ?? parsedUrl.searchParams.get("__path") ?? parsedUrl.searchParams.get("...path") ?? parsedUrl.searchParams.get("path"), hasRewritePathParam = pathParam != null;
  if (parsedUrl.pathname.startsWith("/api/") && parsedUrl.pathname !== "/api/index" && !hasRewritePathParam || parsedUrl.pathname === "/api" && !hasRewritePathParam)
    return `${parsedUrl.pathname}${parsedUrl.search}`;
  let segments = Array.isArray(pathParam) ? pathParam.flatMap((s) => s.split("/")).filter(Boolean) : typeof pathParam == "string" && pathParam ? pathParam.split("/").filter(Boolean) : [], cleanParams = new URLSearchParams(parsedUrl.searchParams);
  cleanParams.delete("__path"), cleanParams.delete("...path"), cleanParams.delete("path");
  let queryString = cleanParams.toString(), pathname = segments.length > 0 ? `/api/${segments.join("/")}` : "/api";
  return queryString ? `${pathname}?${queryString}` : pathname;
}
async function handler(req, res) {
  try {
    if (req.url = normalizeVercelApiRequestUrl(req), !req._body && req.body !== void 0) {
      if (typeof req.body == "string" && String(req.headers["content-type"] || "").toLowerCase().includes("application/json"))
        try {
          req.body = req.body.trim() ? JSON.parse(req.body) : {};
        } catch {
        }
      req._body = !0;
    }
    let app = await getServerlessApp();
    await new Promise((resolve, reject) => {
      let settled = !1, done = () => {
        settled || (settled = !0, resolve());
      };
      res.once("finish", done), res.once("close", done), app(req, res, (err) => {
        if (err && !settled) {
          settled = !0, reject(err);
          return;
        }
        if (!res.headersSent) {
          res.statusCode = 404, res.setHeader("Content-Type", "application/json"), res.end(JSON.stringify({ error: "API endpoint not found." }));
          return;
        }
        done();
      });
    });
  } catch (err) {
    logger.error("Vercel serverless API invocation failed", {
      path: req.url,
      method: req.method,
      error: err instanceof Error ? err.message : "Unknown serverless error"
    }), res.headersSent ? res.writableEnded || res.end() : (res.statusCode = 500, res.setHeader("Content-Type", "application/json"), res.end(
      JSON.stringify({
        error: "Internal API service error.",
        code: "SERVERLESS_API_ERROR"
      })
    ));
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  normalizeVercelApiRequestUrl
});
