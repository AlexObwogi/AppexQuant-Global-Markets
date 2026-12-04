import fs from 'fs';
import path from 'path';
import pkg from 'pg';
const { Pool } = pkg;
import type {
  AttributionParams,
  AuditLogRecord,
  BotRecord,
  DerivAccountInfo,
  DerivConnectionStatus,
  FinancialTransactionRecord,
  JournalEntryRecord,
  MarketAlertRule,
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

export interface StoredAuthUser extends UserProfile {
  passwordHash: string;
  mfaSecretEncrypted?: string;
  emailVerificationTokenHash?: string;
  passwordResetTokenHash?: string;
  passwordResetExpiresAt?: string;
}

export interface StoredDerivConnection {
  userId: string;
  primaryLoginId: string;
  activeLoginId: string;
  encryptedAccessToken: string;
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
  state: string;
  correlationId: string;
  codeVerifier: string;
  redirectUri: string;
  origin?: string;
  action: 'connect' | 'signup';
  destination: string;
  userId?: string;
  attribution?: AttributionParams;
  createdAt: number;
}

export interface QuantisStoreData {
  users: StoredAuthUser[];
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
  financialTransactions: FinancialTransactionRecord[];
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

const DEFAULT_DATA_DIR = path.join(process.cwd(), '.quantis-data');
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
    max: 10,
    connectionTimeoutMillis: 3000,
  });
  pgPool.on('error', () => {});
  return pgPool;
}

export async function checkDatabaseReadiness(): Promise<{
  mode: 'POSTGRES' | 'LOCAL_PERSISTENCE';
  connected: boolean;
  supabaseConfigured: boolean;
  detail: string;
}> {
  const pool = getPostgresPool();
  const supabaseConfigured = Boolean(process.env.SUPABASE_URL && (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY));
  if (!pool) {
    return {
      mode: 'LOCAL_PERSISTENCE',
      connected: false,
      supabaseConfigured,
      detail: 'DATABASE_URL is not configured; using local transactional persistence store.',
    };
  }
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
    return {
      mode: 'LOCAL_PERSISTENCE',
      connected: false,
      supabaseConfigured,
      detail: `PostgreSQL unreachable: ${err instanceof Error ? err.message : 'Unknown error'}`,
    };
  }
}

function emptyStore(): QuantisStoreData {
  return {
    users: [],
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
    financialTransactions: [],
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
      if (process.env.VERCEL) return;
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
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) {
      return;
    }
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushSync();
    }, 50);
  }

  public resetForTests(): void {
    this.data = emptyStore();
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
    return this.data.users.find((u) => u.email.toLowerCase() === normalized && u.status !== 'DELETED');
  }

  public findUserById(userId: string): StoredAuthUser | undefined {
    return this.data.users.find((u) => u.id === userId && u.status !== 'DELETED');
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
    return next;
  }

  public revokeSession(sid: string): void {
    if (!this.data.revokedSessionIds.includes(sid)) {
      this.data.revokedSessionIds.push(sid);
      if (this.data.revokedSessionIds.length > 5000) {
        this.data.revokedSessionIds = this.data.revokedSessionIds.slice(-2500);
      }
      this.scheduleSave();
    }
  }

  public isSessionRevoked(sid: string): boolean {
    return this.data.revokedSessionIds.includes(sid);
  }

  // --- OAuth Transactions ---
  public saveOAuthTransaction(tx: StoredOAuthTransaction): void {
    const cutoff = Date.now() - 10 * 60 * 1000;
    for (const [key, item] of Object.entries(this.data.oauthTransactions)) {
      if (item.createdAt < cutoff) delete this.data.oauthTransactions[key];
    }
    this.data.oauthTransactions[tx.state] = tx;
    this.scheduleSave();
  }

  public consumeOAuthTransaction(state: string): StoredOAuthTransaction | null {
    const tx = this.data.oauthTransactions[state];
    if (!tx) return null;
    delete this.data.oauthTransactions[state];
    this.scheduleSave();
    if (Date.now() - tx.createdAt > 10 * 60 * 1000) return null;
    return tx;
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
    return true;
  }

  // --- Deriv Connections ---
  public setDerivConnection(conn: Omit<StoredDerivConnection, 'encryptedAccessToken'> & {
    accessToken: string;
  }): StoredDerivConnection {
    const stored: StoredDerivConnection = {
      userId: conn.userId,
      primaryLoginId: conn.primaryLoginId,
      activeLoginId: conn.activeLoginId,
      encryptedAccessToken: encryptSensitive(conn.accessToken),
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

  public getDerivConnection(userId: string): (StoredDerivConnection & { accessToken?: string }) | null {
    const stored = this.data.derivConnections[userId];
    if (!stored) return null;
    let accessToken: string | undefined;
    try {
      accessToken = decryptSensitive(stored.encryptedAccessToken);
    } catch {
      accessToken = undefined;
    }
    return { ...stored, accessToken };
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

  public findUserIdByDerivAccounts(loginIds: string[]): string | undefined {
    const normalized = new Set(loginIds.map((id) => id.trim().toUpperCase()).filter(Boolean));
    if (normalized.size === 0) return undefined;
    for (const conn of Object.values(this.data.derivConnections)) {
      if (
        normalized.has(conn.primaryLoginId.toUpperCase()) ||
        normalized.has(conn.activeLoginId.toUpperCase()) ||
        conn.accounts.some((acc) => normalized.has(acc.loginId.toUpperCase()))
      ) {
        if (this.findUserById(conn.userId)) {
          return conn.userId;
        }
      }
    }
    return undefined;
  }

  // --- OAuth Attempts & Attribution ---
  public addOAuthAttempt(attempt: OAuthAttemptLog): void {
    this.data.oauthAttempts.unshift(attempt);
    if (this.data.oauthAttempts.length > 1000) {
      this.data.oauthAttempts = this.data.oauthAttempts.slice(0, 800);
    }
    this.scheduleSave();
  }

  public listOAuthAttempts(userId?: string): OAuthAttemptLog[] {
    if (!userId) return [...this.data.oauthAttempts];
    return this.data.oauthAttempts.filter((a) => a.userId === userId);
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
      referredByCode: cleanTouch.t || cleanTouch.affiliate_token,
    };
    this.data.userAttributions[userId] = record;
    this.scheduleSave();
    return record;
  }

  public updateDerivPartnerReferral(
    userId: string,
    patch: NonNullable<UserAttributionRecord['derivPartnerReferral']>
  ): UserAttributionRecord {
    const base = this.ensureUserAttribution(userId);
    const updated: UserAttributionRecord = {
      ...base,
      derivPartnerReferral: patch,
    };
    this.data.userAttributions[userId] = updated;
    this.scheduleSave();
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
    return clean;
  }

  public getWatchlistGroups(userId: string): WatchlistGroup[] {
    const existing = this.data.watchlistGroups[userId];
    if (existing && existing.length > 0) return existing;
    const defaultList: WatchlistGroup[] = [
      {
        id: 'wl_default',
        name: 'Core Watchlist',
        symbols: this.getWatchlist(userId),
        updatedAt: new Date().toISOString(),
      },
    ];
    this.data.watchlistGroups[userId] = defaultList;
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
    return alert;
  }

  public deleteMarketAlert(userId: string, alertId: string): boolean {
    const before = this.data.marketAlerts.length;
    this.data.marketAlerts = this.data.marketAlerts.filter((a) => !(a.id === alertId && a.userId === userId));
    const changed = this.data.marketAlerts.length !== before;
    if (changed) this.scheduleSave();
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
    return strategy;
  }

  public deleteStrategy(userId: string, id: string): boolean {
    const before = this.data.strategies.length;
    this.data.strategies = this.data.strategies.filter((s) => !(s.id === id && s.userId === userId));
    const changed = this.data.strategies.length !== before;
    if (changed) this.scheduleSave();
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
    return bot;
  }

  public deleteBot(userId: string, botId: string): boolean {
    const before = this.data.bots.length;
    this.data.bots = this.data.bots.filter((b) => !(b.id === botId && b.userId === userId));
    const changed = this.data.bots.length !== before;
    if (changed) this.scheduleSave();
    return changed;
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
    return limit;
  }

  public addRiskEvent(ev: RiskEventRecord): void {
    this.data.riskEvents.unshift(ev);
    if (this.data.riskEvents.length > 2000) {
      this.data.riskEvents = this.data.riskEvents.slice(0, 1500);
    }
    this.scheduleSave();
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
    return trade;
  }

  // --- Financial Transactions ---
  public listFinancialTransactions(userId?: string): FinancialTransactionRecord[] {
    if (!userId) return [...this.data.financialTransactions];
    return this.data.financialTransactions.filter((tx) => tx.userId === userId);
  }

  public findFinancialTransactionByIdempotency(userId: string, idempotencyKey: string): FinancialTransactionRecord | undefined {
    return this.data.financialTransactions.find(
      (tx) => tx.userId === userId && tx.idempotencyKey === idempotencyKey
    );
  }

  public saveFinancialTransaction(tx: FinancialTransactionRecord): FinancialTransactionRecord {
    const idx = this.data.financialTransactions.findIndex((t) => t.id === tx.id);
    if (idx >= 0) {
      this.data.financialTransactions[idx] = tx;
    } else {
      this.data.financialTransactions.unshift(tx);
    }
    this.scheduleSave();
    return tx;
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
    return notif;
  }

  public markNotificationRead(userId: string, notificationId: string): boolean {
    const item = this.data.notifications.find((n) => n.id === notificationId && n.userId === userId);
    if (!item) return false;
    item.read = true;
    this.scheduleSave();
    return true;
  }

  public markAllNotificationsRead(userId: string): void {
    this.data.notifications.forEach((n) => {
      if (n.userId === userId) n.read = true;
    });
    this.scheduleSave();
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
    return entry;
  }

  public deleteJournalEntry(userId: string, entryId: string): boolean {
    const before = this.data.journalEntries.length;
    this.data.journalEntries = this.data.journalEntries.filter((j) => !(j.id === entryId && j.userId === userId));
    const changed = this.data.journalEntries.length !== before;
    if (changed) this.scheduleSave();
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
    return next;
  }

  public getAiUsage(userId: string): number {
    const day = new Date().toISOString().slice(0, 10);
    return this.data.aiUsageDaily[`${userId}:${day}`] || 0;
  }

  // --- Account Deletion ---
  public deleteUserData(userId: string): void {
    this.data.users = this.data.users.filter((u) => u.id !== userId);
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
    this.data.financialTransactions = this.data.financialTransactions.filter((f) => f.userId !== userId);
    this.data.notifications = this.data.notifications.filter((n) => n.userId !== userId);
    this.data.journalEntries = this.data.journalEntries.filter((j) => j.userId !== userId);
    this.data.supportTickets = this.data.supportTickets.filter((s) => s.userId !== userId);
    this.flushSync();
  }
}

export const store = new PersistenceStore();
export { pgAvailable };
