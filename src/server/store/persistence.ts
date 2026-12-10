import fs from 'fs';
import os from 'os';
import path from 'path';
import pkg from 'pg';
const { Pool } = pkg;
import type {
  AttributionParams,
  AuditLogRecord,
  BotRecord,
  DerivAccountInfo,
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
  StrategyRecord,
  SupportTicketRecord,
  TradeRecord,
  UserAttributionRecord,
  UserPreferences,
  UserProfile,
  WatchlistGroup,
} from '../../shared/types.ts';
import { decryptSensitive, encryptSensitive, generateId } from '../services/crypto.ts';
import { classifyDatabaseError, getLastDbErrorMessage, probePrismaConnectivity } from '../../lib/db/client.ts';
import {
  claimOAuthTransactionInPrisma,
  type ClaimOAuthTransactionResult,
  completeOAuthTransactionInPrisma,
  createSessionInPrisma,
  deleteAllUserDataFromPrisma,
  deleteBotFromPrisma,
  deleteJournalEntryFromPrisma,
  deleteMarketAlertFromPrisma,
  deleteStrategyFromPrisma,
  fetchFullWorkspaceFromPrisma,
  fetchLatestOAuthAttemptsFromPrisma,
  fetchSignalsFromPrisma,
  findUserIdByDerivSubInPrisma,
  findUserIdByEmailInPrisma,
  getSessionInPrisma,
  type HydratedWorkspacePayload,
  incrementAiUsageInPrisma,
  isOAuthNonceConsumedInPrisma,
  isSessionRevokedInPrisma,
  listMarkupStatisticsFromPrisma,
  markNotificationReadInPrisma,
  markOAuthNonceConsumedInPrisma,
  revokeSessionInPrisma,
  revokeUserSessionsInPrisma,
  saveAttributionToPrisma,
  saveAuditLogToPrisma,
  saveBotToPrisma,
  saveJournalEntryToPrisma,
  saveMarketAlertToPrisma,
  saveNotificationToPrisma,
  saveOAuthAttemptInPrisma,
  saveOAuthTransactionInPrisma,
  savePreferencesToPrisma,
  saveRiskEventToPrisma,
  saveRiskLimitToPrisma,
  saveSignalToPrisma,
  saveStrategyToPrisma,
  saveSubscriptionToPrisma,
  saveSupportTicketToPrisma,
  saveTradeToPrisma,
  saveWatchlistToPrisma,
  syncUserToPrisma,
  touchSessionInPrisma,
  upsertMarkupStatisticInPrisma,
} from '../../lib/db/prismaRepo.ts';

export type StoredAuthUser = UserProfile;

export interface StoredSession {
  id: string;
  userId: string;
  csrfToken: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  ipHash?: string | null;
  userAgentHash?: string | null;
  revokedAt?: string | null;
}

export interface StoredDerivConnection {
  userId: string;
  primaryLoginId: string;
  activeLoginId: string;
  encryptedAccessToken: string;
  encryptedRefreshToken?: string | null;
  scopes: string[];
  status: DerivConnectionStatus;
  expiresAt?: string | null;
  lastSyncedAt: string;
  lastError?: string | null;
  lastCorrelationId?: string | null;
  redirectUri?: string;
  accounts: DerivAccountInfo[];
}

export interface StoredSubscription {
  userId: string;
  planId: PlanId;
  status: 'ACTIVE' | 'CANCELLED' | 'PAST_DUE';
  providerRef?: string;
  updatedAt: string;
}

export interface StoredOAuthTransaction {
  stateHash: string;
  correlationId: string;
  codeVerifier: string;
  redirectUri: string;
  origin?: string;
  action: 'connect' | 'signup';
  destination: string;
  userId?: string;
  browserBindHash?: string;
  status: 'PENDING' | 'PROCESSING' | 'SUCCESS' | 'FAILED';
  sessionId?: string;
  attribution?: AttributionParams;
  createdAt: number;
  expiresAt: number;
  completedAt?: number;
}

export interface QuantisStoreData {
  users: StoredAuthUser[];
  sessions: Record<string, StoredSession>;
  preferences: Record<string, UserPreferences>;
  revokedSessionIds: string[];
  derivConnections: Record<string, StoredDerivConnection>;
  oauthTransactions: Record<string, StoredOAuthTransaction>;
  consumedOAuthNonces: Record<string, number>;
  oauthAttempts: OAuthAttemptLog[];
  userAttributions: Record<string, UserAttributionRecord>;
  strategies: StrategyRecord[];
  bots: BotRecord[];
  riskLimits: Record<string, RiskLimitConfig>;
  riskEvents: RiskEventRecord[];
  trades: TradeRecord[];
  markupStatistics: MarkupStatisticRecord[];
  notifications: NotificationRecord[];
  journalEntries: JournalEntryRecord[];
  subscriptions: Record<string, StoredSubscription>;
  supportTickets: SupportTicketRecord[];
  auditLogs: AuditLogRecord[];
  watchlists: Record<string, string[]>;
  watchlistGroups: Record<string, WatchlistGroup[]>;
  marketAlerts: MarketAlertRule[];
  signals: SignalRecord[];
  aiUsageDaily: Record<string, number>; // `${userId}:${YYYY-MM-DD}` -> count
}

const DEFAULT_DATA_DIR = process.env.VERCEL
  ? path.join(os.tmpdir(), 'quantis-data')
  : path.join(process.cwd(), '.quantis-data');
const DATA_FILE = path.join(DEFAULT_DATA_DIR, 'store.json');

let pgPool: pkg.Pool | null = null;
let pgAvailable: boolean | null = null;

export function getPostgresPool(): pkg.Pool | null {
  if (pgPool) return pgPool;
  const conn = process.env.DATABASE_URL?.trim();
  if (!conn) return null;
  const isProduction = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
  const isRemote = !conn.includes('localhost') && !conn.includes('127.0.0.1');

  let sslConfig: boolean | { rejectUnauthorized: boolean; ca?: string } | undefined = undefined;
  if (isRemote || conn.includes('supabase') || conn.includes('neon') || isProduction) {
    const caCert = process.env.PG_CA_CERT || process.env.POSTGRES_CA_CERT;
    sslConfig = {
      rejectUnauthorized: isProduction ? true : (process.env.PG_REJECT_UNAUTHORIZED === 'false' ? false : true),
      ...(caCert ? { ca: caCert } : {}),
    };
  }

  pgPool = new Pool({
    connectionString: conn,
    ssl: sslConfig,
    max: process.env.VERCEL ? 2 : 10,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 3000,
  });
  pgPool.on('error', () => {});
  return pgPool;
}

export async function checkDatabaseReadiness(): Promise<{
  mode: 'POSTGRES' | 'POSTGRES_UNAVAILABLE' | 'LOCAL_PERSISTENCE';
  connected: boolean;
  supabaseConfigured: boolean;
  detail: string;
  errorCode?: string;
  hint?: string;
}> {
  const isStrictProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
  const supabaseConfigured = Boolean(process.env.SUPABASE_URL && (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY));
  const rawDbUrl = process.env.DATABASE_URL?.trim();

  if (!rawDbUrl) {
    return {
      mode: isStrictProd ? 'POSTGRES_UNAVAILABLE' : 'LOCAL_PERSISTENCE',
      connected: false,
      supabaseConfigured,
      detail: isStrictProd
        ? 'DATABASE_URL is not configured; PostgreSQL is required in production.'
        : 'DATABASE_URL is not configured; using local transactional persistence store.',
      errorCode: 'DB_URL_MISSING',
      hint: 'Set DATABASE_URL to your Supabase IPv4 Transaction Pooler URI (*.pooler.supabase.com:6543?pgbouncer=true&connection_limit=1) in Vercel Environment Variables.',
    };
  }

  const prismaHealthy = await probePrismaConnectivity().catch(() => false);
  if (prismaHealthy) {
    pgAvailable = true;
    return {
      mode: 'POSTGRES',
      connected: true,
      supabaseConfigured,
      detail: 'Connected to PostgreSQL (Prisma).',
    };
  }

  const pool = process.env.VERCEL ? null : getPostgresPool();
  if (pool) {
    try {
      const client = await pool.connect();
      try {
        await client.query('SELECT 1');
        pgAvailable = true;
        return {
          mode: 'POSTGRES',
          connected: true,
          supabaseConfigured,
          detail: 'Connected to PostgreSQL.',
        };
      } finally {
        client.release();
      }
    } catch (err: unknown) {
      pgAvailable = false;
      const classified = classifyDatabaseError(err);
      return {
        mode: isStrictProd ? 'POSTGRES_UNAVAILABLE' : 'LOCAL_PERSISTENCE',
        connected: false,
        supabaseConfigured,
        detail: `PostgreSQL unreachable: ${classified.summary}`,
        errorCode: classified.code,
        hint: classified.hint,
      };
    }
  }

  pgAvailable = false;
  const classified = classifyDatabaseError(getLastDbErrorMessage() || rawDbUrl);
  return {
    mode: isStrictProd ? 'POSTGRES_UNAVAILABLE' : 'LOCAL_PERSISTENCE',
    connected: false,
    supabaseConfigured,
    detail: `PostgreSQL unreachable: ${classified.summary}`,
    errorCode: classified.code,
    hint: classified.hint,
  };
}

function emptyStore(): QuantisStoreData {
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
    aiUsageDaily: {},
  };
}

class PersistenceStore {
  private data: QuantisStoreData;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.data = this.loadFromDisk();
  }

  private loadFromDisk(): QuantisStoreData {
    if (process.env.NODE_ENV === 'production' || process.env.VERCEL) {
      return emptyStore();
    }
    try {
      if (fs.existsSync(DATA_FILE)) {
        const raw = fs.readFileSync(DATA_FILE, 'utf8');
        const parsed = JSON.parse(raw) as Partial<QuantisStoreData>;
        return { ...emptyStore(), ...parsed };
      }
    } catch {
      // Fallback to fresh store
    }
    return emptyStore();
  }

  public flushSync(): void {
    try {
      if (process.env.NODE_ENV === 'production' || process.env.VERCEL) return;
      if (!fs.existsSync(DEFAULT_DATA_DIR)) {
        fs.mkdirSync(DEFAULT_DATA_DIR, { recursive: true });
      }
      const tmpFile = `${DATA_FILE}.${process.pid}.tmp`;
      fs.writeFileSync(tmpFile, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmpFile, DATA_FILE);
    } catch {
      // Non-fatal in read-only environments
    }
  }

  private scheduleSave(): void {
    if (process.env.NODE_ENV === 'production' || process.env.VERCEL) {
      return;
    }
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushSync();
    }, 50);
  }

  // Decimal-safe minor-unit arithmetic helper (6 decimal places precision)
  public static addDecimals(a: number, b: number): number {
    const scale = 1_000_000;
    return Math.round((a * scale) + (b * scale)) / scale;
  }

  public static subDecimals(a: number, b: number): number {
    const scale = 1_000_000;
    return Math.round((a * scale) - (b * scale)) / scale;
  }

  // --- Users & Preferences ---
  public listUsers(): StoredAuthUser[] {
    return [...this.data.users];
  }

  public findUserByEmail(email: string): StoredAuthUser | undefined {
    const normalized = email.trim().toLowerCase();
    return this.data.users.find((u) => Boolean(u.email) && u.email!.toLowerCase() === normalized && u.status !== 'DELETED');
  }

  public async findUserByEmailAsync(email: string): Promise<StoredAuthUser | undefined> {
    const local = this.findUserByEmail(email);
    if (local) return local;
    const foundId = await findUserIdByEmailInPrisma(email);
    if (!foundId) return undefined;
    await this.hydrateWorkspaceFromPrisma(foundId);
    return this.findUserById(foundId);
  }

  public findUserById(userId: string): StoredAuthUser | undefined {
    return this.data.users.find((u) => u.id === userId && u.status !== 'DELETED');
  }

  public findUserByDerivSub(derivSub: string): StoredAuthUser | undefined {
    const clean = derivSub.trim();
    if (!clean) return undefined;
    return this.data.users.find((u) => u.derivSub === clean && u.status !== 'DELETED');
  }

  public async findUserByDerivSubAsync(derivSub: string): Promise<StoredAuthUser | undefined> {
    const local = this.findUserByDerivSub(derivSub);
    if (local) return local;
    const foundId = await findUserIdByDerivSubInPrisma(derivSub);
    if (!foundId) return undefined;
    await this.hydrateWorkspaceFromPrisma(foundId);
    return this.findUserById(foundId);
  }

  public async hydrateWorkspaceFromPrisma(userId: string): Promise<boolean> {
    if (!userId) return false;
    const payload = await fetchFullWorkspaceFromPrisma(userId);
    if (!payload) return false;

    const uIdx = this.data.users.findIndex((u) => u.id === payload.user.id);
    if (uIdx >= 0) this.data.users[uIdx] = payload.user;
    else this.data.users.push(payload.user);

    if (payload.preferences) this.data.preferences[userId] = payload.preferences;
    if (payload.subscription) this.data.subscriptions[userId] = payload.subscription;
    if (payload.riskLimit) this.data.riskLimits[userId] = payload.riskLimit;
    if (payload.attribution) this.data.userAttributions[userId] = payload.attribution;
    if (payload.watchlistSymbols) this.data.watchlists[userId] = payload.watchlistSymbols;
    if (payload.watchlistGroups && payload.watchlistGroups.length > 0) {
      this.data.watchlistGroups[userId] = payload.watchlistGroups;
    }

    const mergeById = <T extends { id: string }>(target: T[], incoming: T[], userIdField?: keyof T) => {
      const filtered = userIdField ? target.filter((item) => String(item[userIdField]) !== userId) : target;
      return [...incoming, ...filtered];
    };
    this.data.strategies = mergeById(this.data.strategies, payload.strategies, 'userId');
    this.data.bots = mergeById(this.data.bots, payload.bots, 'userId');
    this.data.trades = mergeById(this.data.trades, payload.trades, 'userId');
    this.data.notifications = mergeById(this.data.notifications, payload.notifications, 'userId');
    this.data.journalEntries = mergeById(this.data.journalEntries, payload.journalEntries, 'userId');
    this.data.supportTickets = mergeById(this.data.supportTickets, payload.supportTickets, 'userId');
    this.data.riskEvents = mergeById(this.data.riskEvents, payload.riskEvents, 'userId');
    this.data.marketAlerts = mergeById(this.data.marketAlerts, payload.marketAlerts, 'userId');
    return true;
  }

  public hydrateActiveWorkspacesFromPersistence(
    workspaces: HydratedWorkspacePayload[],
    derivConnections: StoredDerivConnection[]
  ): void {
    const mergeById = <T extends { id: string }>(target: T[], incoming: T[], userId: string, userIdField: keyof T) => {
      const filtered = target.filter((item) => String(item[userIdField]) !== userId);
      return [...incoming, ...filtered];
    };

    for (const payload of workspaces) {
      const userId = payload.user.id;
      const uIdx = this.data.users.findIndex((u) => u.id === userId);
      if (uIdx >= 0) this.data.users[uIdx] = payload.user;
      else this.data.users.push(payload.user);

      if (payload.preferences) this.data.preferences[userId] = payload.preferences;
      if (payload.subscription) this.data.subscriptions[userId] = payload.subscription;
      if (payload.riskLimit) this.data.riskLimits[userId] = payload.riskLimit;
      if (payload.attribution) this.data.userAttributions[userId] = payload.attribution;
      if (payload.watchlistSymbols) this.data.watchlists[userId] = payload.watchlistSymbols;
      if (payload.watchlistGroups && payload.watchlistGroups.length > 0) {
        this.data.watchlistGroups[userId] = payload.watchlistGroups;
      }

      this.data.strategies = mergeById(this.data.strategies, payload.strategies, userId, 'userId');
      this.data.bots = mergeById(this.data.bots, payload.bots, userId, 'userId');
      this.data.trades = mergeById(this.data.trades, payload.trades, userId, 'userId');
      this.data.notifications = mergeById(this.data.notifications, payload.notifications, userId, 'userId');
      this.data.journalEntries = mergeById(this.data.journalEntries, payload.journalEntries, userId, 'userId');
      this.data.supportTickets = mergeById(this.data.supportTickets, payload.supportTickets, userId, 'userId');
      this.data.riskEvents = mergeById(this.data.riskEvents, payload.riskEvents, userId, 'userId');
      this.data.marketAlerts = mergeById(this.data.marketAlerts, payload.marketAlerts, userId, 'userId');
    }

    for (const conn of derivConnections) {
      this.data.derivConnections[conn.userId] = conn;
    }
  }

  public async hydrateSignalsFromPrisma(): Promise<void> {
    const signals = await fetchSignalsFromPrisma();
    if (signals.length > 0) {
      this.data.signals = signals;
    }
  }

  public upsertUser(user: StoredAuthUser): StoredAuthUser {
    const idx = this.data.users.findIndex((u) => u.id === user.id);
    if (idx >= 0) {
      this.data.users[idx] = user;
    } else {
      this.data.users.push(user);
    }
    if (!this.data.preferences[user.id]) {
      this.data.preferences[user.id] = {
        userId: user.id,
        theme: 'system',
        defaultSymbol: 'R_100',
        defaultTimeframe: '60',
        notifyTrades: true,
        notifyBots: true,
        notifyRisk: true,
        notifyFinancial: true,
        notifySecurity: true,
        emailNotifications: true,
      };
    }
    if (!this.data.riskLimits[user.id]) {
      this.data.riskLimits[user.id] = {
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
        realAutomationEnabled: false,
        emergencyStopActive: false,
        updatedAt: new Date().toISOString(),
      };
    }
    if (!this.data.subscriptions[user.id]) {
      this.data.subscriptions[user.id] = {
        userId: user.id,
        planId: 'free',
        status: 'ACTIVE',
        updatedAt: new Date().toISOString(),
      };
    }
    if (!this.data.watchlists[user.id]) {
      this.data.watchlists[user.id] = ['R_100', 'R_75', '1HZ100V', 'frxEURUSD', 'frxXAUUSD', 'cryBTCUSD'];
    }
    this.scheduleSave();
    void syncUserToPrisma(user);
    void savePreferencesToPrisma(this.data.preferences[user.id]);
    void saveRiskLimitToPrisma(this.data.riskLimits[user.id]);
    void saveSubscriptionToPrisma(this.data.subscriptions[user.id]);
    return user;
  }

  public async upsertUserAsync(user: StoredAuthUser): Promise<StoredAuthUser> {
    this.upsertUser(user);
    await syncUserToPrisma(user);
    await Promise.all([
      savePreferencesToPrisma(this.data.preferences[user.id]),
      saveRiskLimitToPrisma(this.data.riskLimits[user.id]),
      saveSubscriptionToPrisma(this.data.subscriptions[user.id]),
    ]);
    return user;
  }

  public getPreferences(userId: string): UserPreferences {
    return (
      this.data.preferences[userId] || {
        userId,
        theme: 'system',
        defaultSymbol: 'R_100',
        defaultTimeframe: '60',
        notifyTrades: true,
        notifyBots: true,
        notifyRisk: true,
        notifyFinancial: true,
        notifySecurity: true,
        emailNotifications: true,
      }
    );
  }

  public updatePreferences(userId: string, patch: Partial<UserPreferences>): UserPreferences {
    const next: UserPreferences = { ...this.getPreferences(userId), ...patch, userId };
    this.data.preferences[userId] = next;
    this.scheduleSave();
    void savePreferencesToPrisma(next);
    return next;
  }

  // --- Sessions ---
  public createSession(session: StoredSession): StoredSession {
    this.data.sessions[session.id] = session;
    this.scheduleSave();
    void createSessionInPrisma(session);
    return session;
  }

  public async createSessionAsync(session: StoredSession): Promise<StoredSession> {
    this.data.sessions[session.id] = session;
    this.scheduleSave();
    await createSessionInPrisma(session);
    return session;
  }

  public async validateSessionAsync(sid: string): Promise<StoredSession | null> {
    if (!sid) return null;
    if (this.data.revokedSessionIds.includes(sid)) return null;

    let session: StoredSession | null = this.data.sessions[sid] ?? null;
    const remote = await getSessionInPrisma(sid);
    if (remote) {
      session = remote;
      this.data.sessions[sid] = remote;
    } else if (!session) {
      return null;
    }

    if (session.revokedAt) {
      this.revokeSessionLocal(sid);
      return null;
    }
    if (new Date(session.expiresAt).getTime() <= Date.now()) {
      return null;
    }
    if (await isSessionRevokedInPrisma(sid)) {
      this.revokeSessionLocal(sid);
      return null;
    }
    return session;
  }

  public async touchSessionAsync(sid: string): Promise<void> {
    const existing = this.data.sessions[sid];
    const now = new Date();
    if (existing) {
      const prevSeenMs = new Date(existing.lastSeenAt).getTime();
      if (Number.isFinite(prevSeenMs) && now.getTime() - prevSeenMs < 60_000) {
        return;
      }
      existing.lastSeenAt = now.toISOString();
      this.scheduleSave();
    }
    await touchSessionInPrisma(sid, now);
  }

  private revokeSessionLocal(sid: string): void {
    if (!this.data.revokedSessionIds.includes(sid)) {
      this.data.revokedSessionIds.push(sid);
      if (this.data.revokedSessionIds.length > 5000) {
        this.data.revokedSessionIds = this.data.revokedSessionIds.slice(-2500);
      }
    }
    if (this.data.sessions[sid]) {
      this.data.sessions[sid] = {
        ...this.data.sessions[sid],
        revokedAt: this.data.sessions[sid].revokedAt || new Date().toISOString(),
      };
    }
    this.scheduleSave();
  }

  public revokeSession(sid: string): void {
    this.revokeSessionLocal(sid);
    void revokeSessionInPrisma(sid);
  }

  public async revokeSessionAsync(sid: string): Promise<void> {
    this.revokeSessionLocal(sid);
    await revokeSessionInPrisma(sid);
  }

  public async revokeUserSessionsAsync(userId: string): Promise<void> {
    const nowIso = new Date().toISOString();
    for (const [sid, session] of Object.entries(this.data.sessions)) {
      if (session.userId === userId) {
        session.revokedAt = session.revokedAt || nowIso;
        if (!this.data.revokedSessionIds.includes(sid)) {
          this.data.revokedSessionIds.push(sid);
        }
      }
    }
    this.scheduleSave();
    await revokeUserSessionsInPrisma(userId);
  }

  public isSessionRevoked(sid: string): boolean {
    if (this.data.revokedSessionIds.includes(sid)) return true;
    const s = this.data.sessions[sid];
    return Boolean(s && (s.revokedAt || new Date(s.expiresAt).getTime() <= Date.now()));
  }

  public async isSessionRevokedAsync(sid: string): Promise<boolean> {
    if (this.isSessionRevoked(sid)) return true;
    const remote = await isSessionRevokedInPrisma(sid);
    if (remote && !this.data.revokedSessionIds.includes(sid)) {
      this.data.revokedSessionIds.push(sid);
    }
    return remote;
  }

  // --- OAuth Transactions (hashed stateHash PK + 2m post-SUCCESS replay) ---
  public saveOAuthTransaction(tx: StoredOAuthTransaction): void {
    const now = Date.now();
    for (const [key, item] of Object.entries(this.data.oauthTransactions)) {
      const keepReplay =
        item.status === 'SUCCESS' && item.completedAt && now - item.completedAt <= 2 * 60 * 1000;
      if (!keepReplay && (item.expiresAt || item.createdAt + 10 * 60 * 1000) < now) {
        delete this.data.oauthTransactions[key];
      }
    }
    this.data.oauthTransactions[tx.stateHash] = tx;
    this.scheduleSave();
    void saveOAuthTransactionInPrisma(tx);
  }

  public async saveOAuthTransactionAsync(tx: StoredOAuthTransaction): Promise<void> {
    this.saveOAuthTransaction(tx);
    await saveOAuthTransactionInPrisma(tx);
  }

  public peekOAuthTransaction(stateHash: string): StoredOAuthTransaction | null {
    const tx = this.data.oauthTransactions[stateHash];
    if (!tx) return null;
    if (Date.now() > (tx.expiresAt || tx.createdAt + 10 * 60 * 1000)) return null;
    return tx;
  }

  public async claimOAuthTransactionAsync(stateHash: string): Promise<ClaimOAuthTransactionResult> {
    const remote = await claimOAuthTransactionInPrisma(stateHash);
    if (remote) {
      if (remote.outcome === 'CLAIMED' || remote.outcome === 'ALREADY_SUCCESS') {
        this.data.oauthTransactions[stateHash] = remote.tx;
      } else if (remote.outcome === 'EXPIRED' || remote.outcome === 'REPLAY_BLOCKED') {
        this.data.oauthTransactions[stateHash] = remote.tx;
      }
      return remote;
    }

    const existing = this.data.oauthTransactions[stateHash];
    if (!existing) {
      return { outcome: 'NOT_FOUND' };
    }
    if (existing.status === 'SUCCESS') {
      return { outcome: 'ALREADY_SUCCESS', tx: existing };
    }
    if (existing.status !== 'PENDING') {
      return { outcome: 'REPLAY_BLOCKED', tx: existing };
    }
    if (Date.now() > (existing.expiresAt || existing.createdAt + 10 * 60 * 1000)) {
      existing.status = 'FAILED';
      existing.completedAt = Date.now();
      this.scheduleSave();
      return { outcome: 'EXPIRED', tx: existing };
    }
    existing.status = 'PROCESSING';
    this.scheduleSave();
    return { outcome: 'CLAIMED', tx: existing };
  }

  public async completeOAuthTransactionAsync(
    stateHash: string,
    outcome: { status: 'SUCCESS' | 'FAILED'; sessionId?: string | null; userId?: string | null }
  ): Promise<void> {
    const now = Date.now();
    const existing = this.data.oauthTransactions[stateHash];
    if (existing) {
      existing.status = outcome.status;
      existing.sessionId = outcome.sessionId ?? existing.sessionId;
      if (outcome.userId) existing.userId = outcome.userId;
      existing.completedAt = now;
      existing.expiresAt = outcome.status === 'SUCCESS' ? now + 2 * 60 * 1000 : now;
      this.scheduleSave();
    }
    await completeOAuthTransactionInPrisma(stateHash, outcome);
  }

  public isOAuthNonceConsumed(nonce: string): boolean {
    const exp = this.data.consumedOAuthNonces[nonce];
    if (!exp) return false;
    if (Date.now() > exp) {
      delete this.data.consumedOAuthNonces[nonce];
      return false;
    }
    return true;
  }

  public async isOAuthNonceConsumedAsync(nonce: string): Promise<boolean> {
    if (this.isOAuthNonceConsumed(nonce)) return true;
    return isOAuthNonceConsumedInPrisma(nonce);
  }

  public markOAuthNonceConsumed(nonce: string, ttlMs = 15 * 60 * 1000): boolean {
    const now = Date.now();
    for (const [k, exp] of Object.entries(this.data.consumedOAuthNonces)) {
      if (now > exp) delete this.data.consumedOAuthNonces[k];
    }
    if (this.data.consumedOAuthNonces[nonce] && now <= this.data.consumedOAuthNonces[nonce]) {
      return false;
    }
    this.data.consumedOAuthNonces[nonce] = now + ttlMs;
    this.scheduleSave();
    void markOAuthNonceConsumedInPrisma(nonce, ttlMs);
    return true;
  }

  public async markOAuthNonceConsumedAsync(nonce: string, ttlMs = 15 * 60 * 1000): Promise<boolean> {
    const localOk = this.markOAuthNonceConsumed(nonce, ttlMs);
    if (!localOk) return false;
    return markOAuthNonceConsumedInPrisma(nonce, ttlMs);
  }

  // --- Deriv Connections ---
  public setDerivConnection(
    conn: Omit<StoredDerivConnection, 'encryptedAccessToken' | 'encryptedRefreshToken'> & {
      accessToken: string;
      refreshToken?: string | null;
      encryptedRefreshToken?: string | null;
    }
  ): StoredDerivConnection {
    const encryptedRefreshToken =
      conn.refreshToken !== undefined
        ? conn.refreshToken
          ? encryptSensitive(conn.refreshToken)
          : null
        : conn.encryptedRefreshToken ?? null;

    const stored: StoredDerivConnection = {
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
      accounts: conn.accounts,
    };
    this.data.derivConnections[conn.userId] = stored;
    this.scheduleSave();
    return stored;
  }

  public hydrateDerivConnection(stored: StoredDerivConnection): void {
    this.data.derivConnections[stored.userId] = stored;
  }

  public getDerivConnection(userId: string): (StoredDerivConnection & { accessToken?: string; refreshToken?: string }) | null {
    const stored = this.data.derivConnections[userId];
    if (!stored) return null;
    let accessToken: string | undefined;
    let refreshToken: string | undefined;
    try {
      accessToken = decryptSensitive(stored.encryptedAccessToken);
    } catch {
      accessToken = undefined;
    }
    if (stored.encryptedRefreshToken) {
      try {
        refreshToken = decryptSensitive(stored.encryptedRefreshToken);
      } catch {
        refreshToken = undefined;
      }
    }
    return { ...stored, accessToken, refreshToken };
  }

  public updateDerivAccounts(userId: string, accounts: DerivAccountInfo[], activeLoginId?: string): StoredDerivConnection | null {
    const existing = this.data.derivConnections[userId];
    if (!existing) return null;
    existing.accounts = accounts;
    if (activeLoginId) existing.activeLoginId = activeLoginId;
    existing.lastSyncedAt = new Date().toISOString();
    existing.lastError = null;
    this.scheduleSave();
    return existing;
  }

  public updateDerivStatus(
    userId: string,
    status: StoredDerivConnection['status'],
    lastError?: string | null,
    correlationId?: string | null
  ): void {
    const existing = this.data.derivConnections[userId];
    if (!existing) return;
    existing.status = status;
    if (lastError !== undefined) existing.lastError = lastError;
    if (correlationId !== undefined) existing.lastCorrelationId = correlationId;
    this.scheduleSave();
  }

  public removeDerivConnection(userId: string): void {
    delete this.data.derivConnections[userId];
    this.scheduleSave();
  }

  public listAllDerivConnections(): StoredDerivConnection[] {
    return Object.values(this.data.derivConnections);
  }

  public findAllUserIdsByDerivAccounts(loginIds: string[]): string[] {
    const normalized = new Set(loginIds.map((id) => id.trim().toUpperCase()).filter(Boolean));
    if (normalized.size === 0) return [];
    const matched = new Set<string>();
    for (const conn of Object.values(this.data.derivConnections)) {
      if (
        normalized.has(conn.primaryLoginId.toUpperCase()) ||
        normalized.has(conn.activeLoginId.toUpperCase()) ||
        conn.accounts.some((acc) => normalized.has(acc.loginId.toUpperCase()))
      ) {
        if (this.findUserById(conn.userId)) {
          matched.add(conn.userId);
        }
      }
    }
    return Array.from(matched);
  }

  public findUserIdByDerivAccounts(loginIds: string[]): string | undefined {
    return this.findAllUserIdsByDerivAccounts(loginIds)[0];
  }

  // --- OAuth Attempts & Attribution ---
  public addOAuthAttempt(attempt: OAuthAttemptLog): void {
    this.data.oauthAttempts.unshift(attempt);
    if (this.data.oauthAttempts.length > 1000) {
      this.data.oauthAttempts = this.data.oauthAttempts.slice(0, 800);
    }
    this.scheduleSave();
    void saveOAuthAttemptInPrisma(attempt);
  }

  public listOAuthAttempts(userId?: string): OAuthAttemptLog[] {
    if (!userId) return [...this.data.oauthAttempts];
    return this.data.oauthAttempts.filter((a) => a.userId === userId);
  }

  public async listOAuthAttemptsAsync(limit = 50): Promise<OAuthAttemptLog[]> {
    const remote = await fetchLatestOAuthAttemptsFromPrisma(limit);
    const seen = new Set<string>();
    const combined: OAuthAttemptLog[] = [];
    for (const item of [...remote, ...this.data.oauthAttempts]) {
      const k = `${item.correlationId}::${item.stage}::${item.createdAt}`;
      if (!seen.has(k)) {
        seen.add(k);
        combined.push(item);
      }
    }
    combined.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    return combined.slice(0, limit);
  }

  public getUserAttribution(userId: string): UserAttributionRecord | undefined {
    return this.data.userAttributions[userId];
  }

  public ensureUserAttribution(userId: string, firstTouch?: AttributionParams): UserAttributionRecord {
    const existing = this.data.userAttributions[userId];
    if (existing) {
      // Preserve first-touch attribution cleanly without overwriting existing attribution
      return existing;
    }
    const cleanTouch: AttributionParams = {
      affiliate_token: firstTouch?.affiliate_token?.trim() || undefined,
      t: firstTouch?.t?.trim() || undefined,
      sidc: firstTouch?.sidc?.trim() || undefined,
      sidi: firstTouch?.sidi?.trim() || undefined,
      ca: firstTouch?.ca?.trim() || undefined,
      utm_source: firstTouch?.utm_source?.trim() || undefined,
      utm_medium: firstTouch?.utm_medium?.trim() || undefined,
      utm_campaign: firstTouch?.utm_campaign?.trim() || undefined,
      landingPath: firstTouch?.landingPath?.trim() || undefined,
      capturedAt: firstTouch?.capturedAt || new Date().toISOString(),
    };
    const record: UserAttributionRecord = {
      userId,
      firstTouch: cleanTouch,
      referralCode: `QNT-${userId.replace(/^usr_/, '').slice(0, 8).toUpperCase()}`,
      referredByCode: cleanTouch.t || cleanTouch.affiliate_token || cleanTouch.sidi || cleanTouch.ca,
      signupInitiatedOnQuantis: false,
      verificationStatus: 'UNVERIFIED',
      isTaggedByDeriv: null,
    };
    this.data.userAttributions[userId] = record;
    this.scheduleSave();
    void saveAttributionToPrisma(record);
    return record;
  }

  public updateDerivPartnerReferral(
    userId: string,
    patch: NonNullable<UserAttributionRecord['derivPartnerReferral']>,
    flags?: { signupInitiatedOnQuantis?: boolean }
  ): UserAttributionRecord {
    const base = this.ensureUserAttribution(userId);
    const updated: UserAttributionRecord = {
      ...base,
      ...(flags?.signupInitiatedOnQuantis !== undefined
        ? { signupInitiatedOnQuantis: flags.signupInitiatedOnQuantis }
        : {}),
      derivPartnerReferral: patch,
    };
    this.data.userAttributions[userId] = updated;
    this.scheduleSave();
    void saveAttributionToPrisma(updated);
    return updated;
  }

  public updateAttributionVerification(
    userId: string,
    patch: {
      verificationStatus: UserAttributionRecord['verificationStatus'];
      isTaggedByDeriv: boolean | null;
      checkedAt: string;
    }
  ): UserAttributionRecord {
    const base = this.ensureUserAttribution(userId);
    const updated: UserAttributionRecord = {
      ...base,
      verificationStatus: patch.verificationStatus,
      isTaggedByDeriv: patch.isTaggedByDeriv,
      checkedAt: patch.checkedAt,
    };
    this.data.userAttributions[userId] = updated;
    this.scheduleSave();
    void saveAttributionToPrisma(updated);
    return updated;
  }

  public listAllAttributions(): UserAttributionRecord[] {
    return Object.values(this.data.userAttributions);
  }

  // --- Watchlists & Multi-Watchlist Groups ---
  public getWatchlist(userId: string): string[] {
    return this.data.watchlists[userId] || ['R_100', 'R_75', '1HZ100V', 'frxEURUSD', 'frxXAUUSD'];
  }

  public setWatchlist(userId: string, symbols: string[]): string[] {
    const clean = Array.from(new Set(symbols.map((s) => s.trim()).filter(Boolean))).slice(0, 50);
    this.data.watchlists[userId] = clean;
    this.scheduleSave();
    void saveWatchlistToPrisma(userId, clean, this.data.watchlistGroups[userId] || []);
    return clean;
  }

  public getWatchlistGroups(userId: string): WatchlistGroup[] {
    const existing = this.data.watchlistGroups[userId];
    if (existing && existing.length > 0) return existing;
    const defaultSymbols = this.getWatchlist(userId);
    const defaultList: WatchlistGroup[] = [
      {
        id: 'wl_default',
        name: 'Core Watchlist',
        symbols: defaultSymbols,
        updatedAt: new Date().toISOString(),
      },
    ];
    this.data.watchlistGroups[userId] = defaultList;
    this.scheduleSave();
    void saveWatchlistToPrisma(userId, defaultSymbols, defaultList);
    return defaultList;
  }

  public saveWatchlistGroups(userId: string, groups: WatchlistGroup[]): WatchlistGroup[] {
    const sanitized = groups.slice(0, 12).map((g) => ({
      id: g.id || generateId('wl'),
      name: g.name.trim().slice(0, 48) || 'Watchlist',
      symbols: Array.from(new Set(g.symbols.map((s) => s.trim()).filter(Boolean))).slice(0, 50),
      updatedAt: new Date().toISOString(),
    }));
    this.data.watchlistGroups[userId] = sanitized;
    if (sanitized[0]) {
      this.data.watchlists[userId] = sanitized[0].symbols;
    }
    this.scheduleSave();
    void saveWatchlistToPrisma(userId, this.getWatchlist(userId), sanitized);
    return sanitized;
  }

  // --- Market Alerts ---
  public listMarketAlerts(userId?: string): MarketAlertRule[] {
    if (!userId) return [...this.data.marketAlerts];
    return this.data.marketAlerts.filter((a) => a.userId === userId);
  }

  public saveMarketAlert(alert: MarketAlertRule): MarketAlertRule {
    const idx = this.data.marketAlerts.findIndex((a) => a.id === alert.id && a.userId === alert.userId);
    if (idx >= 0) this.data.marketAlerts[idx] = alert;
    else this.data.marketAlerts.unshift(alert);
    this.scheduleSave();
    void saveMarketAlertToPrisma(alert);
    return alert;
  }

  public deleteMarketAlert(userId: string, alertId: string): boolean {
    const before = this.data.marketAlerts.length;
    this.data.marketAlerts = this.data.marketAlerts.filter((a) => !(a.id === alertId && a.userId === userId));
    const changed = this.data.marketAlerts.length !== before;
    if (changed) {
      this.scheduleSave();
      void deleteMarketAlertFromPrisma(userId, alertId);
    }
    return changed;
  }

  // --- Signal Lifecycle Store ---
  public listSignals(): SignalRecord[] {
    return [...this.data.signals];
  }

  public upsertSignal(sig: SignalRecord): SignalRecord {
    const idx = this.data.signals.findIndex((s) => s.id === sig.id);
    if (idx >= 0) this.data.signals[idx] = sig;
    else this.data.signals.unshift(sig);
    if (this.data.signals.length > 200) {
      this.data.signals = this.data.signals.slice(0, 150);
    }
    this.scheduleSave();
    void saveSignalToPrisma(sig);
    return sig;
  }

  // --- Strategies ---
  public listStrategies(userId: string): StrategyRecord[] {
    return this.data.strategies.filter((s) => s.userId === userId);
  }

  public getStrategy(userId: string, id: string): StrategyRecord | undefined {
    return this.data.strategies.find((s) => s.id === id && s.userId === userId);
  }

  public saveStrategy(strategy: StrategyRecord): StrategyRecord {
    const idx = this.data.strategies.findIndex((s) => s.id === strategy.id && s.userId === strategy.userId);
    if (idx >= 0) {
      this.data.strategies[idx] = strategy;
    } else {
      this.data.strategies.unshift(strategy);
    }
    this.scheduleSave();
    void saveStrategyToPrisma(strategy);
    return strategy;
  }

  public deleteStrategy(userId: string, id: string): boolean {
    const before = this.data.strategies.length;
    this.data.strategies = this.data.strategies.filter((s) => !(s.id === id && s.userId === userId));
    const changed = this.data.strategies.length !== before;
    if (changed) {
      this.scheduleSave();
      void deleteStrategyFromPrisma(userId, id);
    }
    return changed;
  }

  // --- Bots ---
  public listBots(userId?: string): BotRecord[] {
    if (!userId) return [...this.data.bots];
    return this.data.bots.filter((b) => b.userId === userId);
  }

  public getBot(userId: string, botId: string): BotRecord | undefined {
    return this.data.bots.find((b) => b.id === botId && b.userId === userId);
  }

  public saveBot(bot: BotRecord): BotRecord {
    const idx = this.data.bots.findIndex((b) => b.id === bot.id && b.userId === bot.userId);
    if (idx >= 0) {
      this.data.bots[idx] = bot;
    } else {
      this.data.bots.unshift(bot);
    }
    this.scheduleSave();
    void saveBotToPrisma(bot);
    return bot;
  }

  public deleteBot(userId: string, botId: string): boolean {
    const before = this.data.bots.length;
    this.data.bots = this.data.bots.filter((b) => !(b.id === botId && b.userId === userId));
    const changed = this.data.bots.length !== before;
    if (changed) {
      this.scheduleSave();
      void deleteBotFromPrisma(userId, botId);
    }
    return changed;
  }

  public incrementBotTradesCount(userId: string, botId: string, executedAt = new Date().toISOString()): BotRecord | null {
    const latest = this.getBot(userId, botId);
    if (!latest) return null;
    return this.saveBot({
      ...latest,
      tradesCount: latest.tradesCount + 1,
      lastExecutionAt: executedAt,
      updatedAt: new Date().toISOString(),
    });
  }

  public updateBotFromSettlement(
    userId: string,
    botId: string,
    finalStatus: 'WON' | 'LOST' | 'SOLD',
    finalProfit: number
  ): BotRecord | null {
    const latest = this.getBot(userId, botId);
    if (!latest) return null;
    const isWin = finalStatus === 'WON' || finalProfit > 0;
    return this.saveBot({
      ...latest,
      winsCount: latest.winsCount + (isWin ? 1 : 0),
      lossesCount: latest.lossesCount + (isWin ? 0 : 1),
      consecutiveLosses: isWin ? 0 : latest.consecutiveLosses + 1,
      realizedPnl: Number((latest.realizedPnl + finalProfit).toFixed(2)),
      updatedAt: new Date().toISOString(),
    });
  }

  // --- Risk ---
  public getRiskLimit(userId: string): RiskLimitConfig {
    return (
      this.data.riskLimits[userId] || {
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
        realAutomationEnabled: false,
        emergencyStopActive: false,
        updatedAt: new Date().toISOString(),
      }
    );
  }

  public saveRiskLimit(limit: RiskLimitConfig): RiskLimitConfig {
    this.data.riskLimits[limit.userId] = limit;
    this.scheduleSave();
    void saveRiskLimitToPrisma(limit);
    return limit;
  }

  public addRiskEvent(ev: RiskEventRecord): void {
    this.data.riskEvents.unshift(ev);
    if (this.data.riskEvents.length > 2000) {
      this.data.riskEvents = this.data.riskEvents.slice(0, 1500);
    }
    this.scheduleSave();
    void saveRiskEventToPrisma(ev);
  }

  public listRiskEvents(userId: string): RiskEventRecord[] {
    return this.data.riskEvents.filter((e) => e.userId === userId);
  }

  // --- Trades ---
  public listTrades(userId?: string): TradeRecord[] {
    if (!userId) return [...this.data.trades];
    return this.data.trades.filter((t) => t.userId === userId);
  }

  public saveTrade(trade: TradeRecord): TradeRecord {
    const idx = this.data.trades.findIndex((t) => t.id === trade.id);
    if (idx >= 0) {
      this.data.trades[idx] = trade;
    } else {
      this.data.trades.unshift(trade);
    }
    this.scheduleSave();
    void saveTradeToPrisma(trade);
    return trade;
  }

  public transitionTradeStatusAtomic(
    tradeId: string,
    expectedStatuses: TradeRecord['status'][],
    updater: (current: TradeRecord) => TradeRecord
  ): TradeRecord | null {
    const idx = this.data.trades.findIndex((t) => t.id === tradeId);
    if (idx < 0) return null;
    const current = this.data.trades[idx];
    if (!expectedStatuses.includes(current.status)) {
      return null;
    }
    const next = updater(current);
    this.data.trades[idx] = next;
    this.scheduleSave();
    return next;
  }

  // --- Markup Statistics (Commission Reconciliation) ---
  public listMarkupStatistics(): MarkupStatisticRecord[] {
    return [...this.data.markupStatistics];
  }

  public async listMarkupStatisticsAsync(fromDate?: string, toDate?: string): Promise<MarkupStatisticRecord[]> {
    const remote = await listMarkupStatisticsFromPrisma(fromDate, toDate);
    if (remote.length > 0) {
      for (const r of remote) {
        const idx = this.data.markupStatistics.findIndex((m) => m.date === r.date && m.currency === r.currency);
        if (idx >= 0) this.data.markupStatistics[idx] = r;
        else this.data.markupStatistics.push(r);
      }
    }
    return this.data.markupStatistics
      .filter((m) => (!fromDate || m.date >= fromDate) && (!toDate || m.date <= toDate))
      .sort((a, b) => b.date.localeCompare(a.date));
  }

  public async saveMarkupStatisticAsync(stat: MarkupStatisticRecord): Promise<MarkupStatisticRecord> {
    const idx = this.data.markupStatistics.findIndex((m) => m.date === stat.date && m.currency === stat.currency);
    if (idx >= 0) this.data.markupStatistics[idx] = stat;
    else this.data.markupStatistics.unshift(stat);
    this.scheduleSave();
    await upsertMarkupStatisticInPrisma(stat);
    return stat;
  }

  // --- Notifications ---
  public listNotifications(userId: string): NotificationRecord[] {
    return this.data.notifications.filter((n) => n.userId === userId);
  }

  public addNotification(
    userId: string,
    category: NotificationRecord['category'],
    title: string,
    message: string
  ): NotificationRecord {
    const notif: NotificationRecord = {
      id: generateId('ntf'),
      userId,
      category,
      title,
      message,
      read: false,
      createdAt: new Date().toISOString(),
    };
    this.data.notifications.unshift(notif);
    if (this.data.notifications.length > 5000) {
      this.data.notifications = this.data.notifications.slice(0, 4000);
    }
    this.scheduleSave();
    void saveNotificationToPrisma(notif);
    return notif;
  }

  public markNotificationRead(userId: string, notificationId: string): boolean {
    const item = this.data.notifications.find((n) => n.id === notificationId && n.userId === userId);
    if (!item) return false;
    item.read = true;
    this.scheduleSave();
    void markNotificationReadInPrisma(userId, notificationId);
    return true;
  }

  public markAllNotificationsRead(userId: string): void {
    this.data.notifications.forEach((n) => {
      if (n.userId === userId) n.read = true;
    });
    this.scheduleSave();
    void markNotificationReadInPrisma(userId);
  }

  // --- Journal ---
  public listJournalEntries(userId: string): JournalEntryRecord[] {
    return this.data.journalEntries.filter((j) => j.userId === userId);
  }

  public saveJournalEntry(entry: JournalEntryRecord): JournalEntryRecord {
    const idx = this.data.journalEntries.findIndex((j) => j.id === entry.id && j.userId === entry.userId);
    if (idx >= 0) {
      this.data.journalEntries[idx] = entry;
    } else {
      this.data.journalEntries.unshift(entry);
    }
    this.scheduleSave();
    void saveJournalEntryToPrisma(entry);
    return entry;
  }

  public deleteJournalEntry(userId: string, entryId: string): boolean {
    const before = this.data.journalEntries.length;
    this.data.journalEntries = this.data.journalEntries.filter((j) => !(j.id === entryId && j.userId === userId));
    const changed = this.data.journalEntries.length !== before;
    if (changed) {
      this.scheduleSave();
      void deleteJournalEntryFromPrisma(userId, entryId);
    }
    return changed;
  }

  // --- Subscriptions ---
  public getSubscription(userId: string): StoredSubscription {
    return (
      this.data.subscriptions[userId] || {
        userId,
        planId: 'free',
        status: 'ACTIVE',
        updatedAt: new Date().toISOString(),
      }
    );
  }

  public listAllSubscriptions(): StoredSubscription[] {
    return Object.values(this.data.subscriptions);
  }

  public setSubscription(sub: StoredSubscription): StoredSubscription {
    this.data.subscriptions[sub.userId] = sub;
    this.scheduleSave();
    void saveSubscriptionToPrisma(sub);
    return sub;
  }

  // --- Support Tickets ---
  public listSupportTickets(userId?: string): SupportTicketRecord[] {
    if (!userId) return [...this.data.supportTickets];
    return this.data.supportTickets.filter((t) => t.userId === userId);
  }

  public saveSupportTicket(ticket: SupportTicketRecord): SupportTicketRecord {
    const idx = this.data.supportTickets.findIndex((t) => t.id === ticket.id);
    if (idx >= 0) {
      this.data.supportTickets[idx] = ticket;
    } else {
      this.data.supportTickets.unshift(ticket);
    }
    this.scheduleSave();
    void saveSupportTicketToPrisma(ticket);
    return ticket;
  }

  // --- Audit Logs ---
  public addAuditLog(entry: Omit<AuditLogRecord, 'id' | 'createdAt'>): AuditLogRecord {
    const record: AuditLogRecord = {
      id: generateId('aud'),
      createdAt: new Date().toISOString(),
      ...entry,
    };
    this.data.auditLogs.unshift(record);
    if (this.data.auditLogs.length > 5000) {
      this.data.auditLogs = this.data.auditLogs.slice(0, 4000);
    }
    this.scheduleSave();
    void saveAuditLogToPrisma(record);
    return record;
  }

  public listAuditLogs(userId?: string): AuditLogRecord[] {
    if (!userId) return [...this.data.auditLogs];
    return this.data.auditLogs.filter((a) => a.userId === userId);
  }

  // --- AI Quota ---
  public incrementAiUsage(userId: string): number {
    const day = new Date().toISOString().slice(0, 10);
    const key = `${userId}:${day}`;
    const next = (this.data.aiUsageDaily[key] || 0) + 1;
    this.data.aiUsageDaily[key] = next;
    this.scheduleSave();
    void incrementAiUsageInPrisma(userId, day, next);
    return next;
  }

  public getAiUsage(userId: string): number {
    const day = new Date().toISOString().slice(0, 10);
    return this.data.aiUsageDaily[`${userId}:${day}`] || 0;
  }

  // --- Account Deletion ---
  public deleteUserData(userId: string): void {
    this.data.users = this.data.users.filter((u) => u.id !== userId);
    for (const [sid, session] of Object.entries(this.data.sessions)) {
      if (session.userId === userId) {
        delete this.data.sessions[sid];
        if (!this.data.revokedSessionIds.includes(sid)) {
          this.data.revokedSessionIds.push(sid);
        }
      }
    }
    delete this.data.preferences[userId];
    delete this.data.derivConnections[userId];
    delete this.data.riskLimits[userId];
    delete this.data.subscriptions[userId];
    delete this.data.watchlists[userId];
    delete this.data.watchlistGroups[userId];
    delete this.data.userAttributions[userId];
    this.data.marketAlerts = this.data.marketAlerts.filter((a) => a.userId !== userId);
    this.data.strategies = this.data.strategies.filter((s) => s.userId !== userId);
    this.data.bots = this.data.bots.filter((b) => b.userId !== userId);
    this.data.riskEvents = this.data.riskEvents.filter((e) => e.userId !== userId);
    this.data.trades = this.data.trades.filter((t) => t.userId !== userId);
    this.data.notifications = this.data.notifications.filter((n) => n.userId !== userId);
    this.data.journalEntries = this.data.journalEntries.filter((j) => j.userId !== userId);
    this.data.supportTickets = this.data.supportTickets.filter((s) => s.userId !== userId);
    this.data.oauthAttempts = this.data.oauthAttempts.filter((a) => a.userId !== userId);
    this.data.auditLogs = this.data.auditLogs.filter((l) => l.userId !== userId && l.actorId !== userId);
    for (const key of Object.keys(this.data.aiUsageDaily)) {
      if (key.startsWith(`${userId}:`)) {
        delete this.data.aiUsageDaily[key];
      }
    }
    this.flushSync();
    void revokeUserSessionsInPrisma(userId);
    void deleteAllUserDataFromPrisma(userId);
  }

  public async deleteUserDataAsync(userId: string): Promise<void> {
    this.deleteUserData(userId);
    await deleteAllUserDataFromPrisma(userId);
  }
}

export const store = new PersistenceStore();
export { pgAvailable };
