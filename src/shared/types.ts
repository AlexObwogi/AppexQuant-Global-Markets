export type UserRole = 'USER' | 'SUPPORT' | 'MODERATOR' | 'ADMIN' | 'SUPER_ADMIN';
export type UserStatus = 'ACTIVE' | 'SUSPENDED' | 'PENDING_VERIFICATION' | 'DELETED';
export type ThemeMode = 'light' | 'dark' | 'system';

export type PlanId = 'free' | 'starter' | 'pro' | 'quant' | 'enterprise';

export interface PlanEntitlements {
  planId: PlanId;
  name: string;
  targetAudience: string;
  maxActiveBots: number;
  strategyLabAccess: boolean;
  historicalBacktestBars: number;
  aiDailyQuota: number;
  advancedAnalytics: boolean;
  maxDerivConnections: number;
  csvExportLimitPerDay: number;
  priceMonthlyUsd: number | null;
}

export interface UserProfile {
  id: string;
  derivSub?: string | null;
  email: string | null;
  fullName: string | null;
  role: UserRole;
  status: UserStatus;
  country: string | null;
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string;
}

export interface UserPreferences {
  userId: string;
  theme: ThemeMode;
  defaultSymbol: string;
  defaultTimeframe: string;
  notifyTrades: boolean;
  notifyBots: boolean;
  notifyRisk: boolean;
  notifyFinancial: boolean;
  notifySecurity: boolean;
  notifySignals?: boolean;
  emailNotifications: boolean;
  telegramChatId?: string;
  quietHoursEnabled?: boolean;
  quietStartUtc?: number;
  quietEndUtc?: number;
  digestFrequency?: 'IMMEDIATE' | 'HOURLY' | 'DAILY';
  dashboardWidgets?: string[];
  onboardingCompletedSteps?: string[];
  onboardingDismissed?: boolean;
}

export interface DerivAccountInfo {
  loginId: string;
  accountType: 'demo' | 'real' | null;
  currency: string | null;
  balance: number | null;
  landingCompany: string | null;
  status: 'ACTIVE' | 'INACTIVE' | 'DISABLED' | null;
  isActive: boolean;
  lastSyncedAt: string;
}

export type DerivConnectionStatus =
  | 'CONNECTED'
  | 'DISCONNECTED'
  | 'CONNECTING'
  | 'AUTHORIZING'
  | 'EXCHANGING_CODE'
  | 'RETRIEVING_ACCOUNTS'
  | 'RECONNECTING'
  | 'EXPIRED'
  | 'RECONNECT_REQUIRED'
  | 'REQUIRES_REAUTHORIZATION'
  | 'FAILED';

export interface SafeDerivConnection {
  connected: boolean;
  status: DerivConnectionStatus;
  primaryLoginId?: string;
  activeLoginId?: string;
  accountType?: 'demo' | 'real' | null;
  currency?: string | null;
  balance?: number | null;
  balanceAsOf?: string | null;
  scopes: string[];
  accounts: DerivAccountInfo[];
  lastSyncedAt?: string;
  expiresAt?: string | null;
  lastError?: string | null;
  lastCorrelationId?: string | null;
  redirectUri?: string;
  subsystems?: {
    oauth: 'HEALTHY' | 'DEGRADED' | 'DISCONNECTED' | 'ACTION_REQUIRED';
    accountDiscovery: 'HEALTHY' | 'DEGRADED' | 'DISCONNECTED';
    executionSocket: 'HEALTHY' | 'DEGRADED' | 'DISCONNECTED';
    marketFeed: 'HEALTHY' | 'DEGRADED' | 'DISCONNECTED';
  };
}

export interface AttributionParams {
  affiliate_token?: string;
  t?: string;
  sidc?: string;
  sidi?: string;
  ca?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  landingPath?: string;
  capturedAt?: string;
}

export type AttributionVerificationStatus = 'UNVERIFIED' | 'VERIFIED_TAGGED' | 'NOT_TAGGED' | 'UNKNOWN';

export interface UserAttributionRecord {
  userId: string;
  firstTouch: AttributionParams;
  referralCode: string;
  referredByCode?: string;
  signupInitiatedOnQuantis?: boolean;
  verificationStatus?: AttributionVerificationStatus;
  isTaggedByDeriv?: boolean | null;
  checkedAt?: string;
  derivPartnerReferral?: {
    initiatedAt: string;
    completedAt?: string;
    loginId?: string;
    status: 'INITIATED' | 'CONNECTED' | 'NOT_APPLICABLE';
    affiliateTokenPresent: boolean;
    utmCampaign?: string;
  };
}

export interface OAuthAttemptLog {
  correlationId: string;
  userId?: string;
  action: 'connect' | 'signup';
  stage: 'INITIATED' | 'CALLBACK' | 'TOKEN_EXCHANGE' | 'ACCOUNT_DISCOVERY' | 'COMPLETED' | 'FAILED';
  success: boolean;
  errorCode?: string;
  errorMessage?: string;
  redirectUri: string;
  createdAt: string;
}

export interface WatchlistGroup {
  id: string;
  name: string;
  symbols: string[];
  updatedAt: string;
}

export interface MarketAlertRule {
  id: string;
  userId: string;
  symbol: string;
  conditionType: 'PRICE_ABOVE' | 'PRICE_BELOW' | 'RSI_ABOVE' | 'RSI_BELOW' | 'VOLATILITY_SPIKE';
  threshold: number;
  active: boolean;
  lastTriggeredAt?: string;
  createdAt: string;
}

export type SignalLifecycleState = 'DETECTED' | 'CONFIRMED' | 'ACTIVE' | 'INVALIDATED' | 'EXPIRED' | 'COMPLETED';

export interface SignalRecord {
  id: string;
  symbol: string;
  displayName: string;
  timeframe: string;
  direction: 'CALL' | 'PUT' | 'NEUTRAL';
  classification: 'Bullish' | 'Bearish' | 'Neutral' | 'Insufficient data' | 'Stale data';
  state: SignalLifecycleState;
  ruleName: string;
  rationale: string;
  entryPrice?: number;
  invalidationLevel?: number;
  indicators: {
    rsi14?: number | null;
    ema9?: number | null;
    ema21?: number | null;
    macdHist?: number | null;
    atr14?: number | null;
  };
  detectedAt: string;
  updatedAt: string;
  expiresAt: string;
}

export interface SmartScanResult {
  symbol: string;
  displayName: string;
  marketDisplayName: string;
  timeframe: string;
  quote: number | null;
  classification: 'Bullish' | 'Bearish' | 'Neutral' | 'Insufficient data' | 'Stale data';
  summary: string;
  invalidationLevel: number | null;
  indicators: {
    rsi14: number | null;
    ema9: number | null;
    ema21: number | null;
    sma20: number | null;
    atr14: number | null;
    macdHistogram: number | null;
  };
  scannedAt: string;
}

export interface MarketSymbol {
  symbol: string;
  displayName: string;
  market: string;
  submarket: string;
  pip: number;
  marketDisplayName: string;
  exchangeIsOpen: boolean;
  isTradingSuspended?: boolean;
}

export interface LiveTick {
  symbol: string;
  quote: number;
  bid?: number;
  ask?: number;
  epoch: number;
  changePct: number;
  prevQuote?: number;
  receivedAt: number;
}

export interface CandleBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export type BotLifecycleState =
  | 'DRAFT'
  | 'VALIDATING'
  | 'READY'
  | 'RUNNING'
  | 'PAUSED'
  | 'STOPPING'
  | 'STOPPED'
  | 'FAILED'
  | 'REQUIRES_REAUTHORIZATION'
  | 'RISK_LOCKED'
  | 'MARKET_UNAVAILABLE';

export type StrategyTemplateKey =
  | 'MA_CROSSOVER'
  | 'RSI_REVERSAL'
  | 'MACD_MOMENTUM'
  | 'BOLLINGER_BANDS'
  | 'TREND_FOLLOWING'
  | 'BREAKOUT'
  | 'VOLATILITY_BASED'
  | 'MULTI_INDICATOR'
  | 'CUSTOM_RULE';

export type IndicatorName = 'SMA' | 'EMA' | 'RSI' | 'MACD' | 'BOLLINGER' | 'ATR' | 'STOCHASTIC' | 'VWAP' | 'PRICE';
export type RuleOperator = 'GT' | 'LT' | 'GTE' | 'LTE' | 'CROSSES_ABOVE' | 'CROSSES_BELOW';

export interface StrategyCondition {
  id: string;
  leftIndicator: IndicatorName;
  leftPeriod: number;
  operator: RuleOperator;
  rightType: 'VALUE' | 'INDICATOR';
  rightValue?: number;
  rightIndicator?: IndicatorName;
  rightPeriod?: number;
}

export interface StrategyDSL {
  combinator: 'AND' | 'OR';
  timeframe: '60' | '300' | '900' | '3600';
  entryConditions: StrategyCondition[];
  exitConditions: StrategyCondition[];
  contractDirection: 'CALL' | 'PUT' | 'AUTO';
  duration: number;
  durationUnit: 't' | 's' | 'm';
  maxHoldBars?: number;
}

export interface StrategyRecord {
  id: string;
  userId: string;
  name: string;
  templateKey: StrategyTemplateKey;
  description: string;
  dsl: StrategyDSL;
  version?: number;
  parentStrategyId?: string;
  createdAt: string;
  updatedAt: string;
}

export type DigitContractType =
  | 'DIGITOVER'
  | 'DIGITUNDER'
  | 'DIGITMATCH'
  | 'DIGITDIFF'
  | 'DIGITEVEN'
  | 'DIGITODD';

export type QuantisContractType = DigitContractType | 'CALL' | 'PUT';

export interface DigitTriggerConfig {
  kind:
    | 'DIGIT_FREQ_BELOW'
    | 'DIGIT_FREQ_ABOVE'
    | 'EVEN_STREAK_GTE'
    | 'ODD_STREAK_GTE'
    | 'LAST_DIGIT_EQUALS';
  digit?: number;
  thresholdPct?: number;
  minStreak?: number;
  sampleWindow?: 100 | 200 | 500 | 1000;
}

export interface BotConfig {
  name: string;
  description: string;
  symbol: string;
  accountLoginId: string;
  accountMode: 'demo' | 'real';
  contractType: QuantisContractType;
  strategyId?: string;
  templateKey: StrategyTemplateKey;
  dsl: StrategyDSL;
  stake: number;
  maxTradesPerSession: number;
  maxDailyLoss: number;
  maxDrawdownPct: number;
  maxConsecutiveLosses: number;
  cooldownSeconds: number;
  scheduleStartUtc: number;
  scheduleEndUtc: number;
  notifyOnTrade: boolean;
  paperMode?: boolean;
  runnerMode?: 'SERVER' | 'BROWSER_OTP';
  barrier?: string;
  targetDigit?: number;
  digitTrigger?: DigitTriggerConfig;
  useMartingale?: boolean;
  martingaleMultiplier?: number;
  maxMartingaleSteps?: number;
  martingaleAcknowledged?: boolean;
  takeProfitUsd?: number;
  stopLossUsd?: number;
  xmlSourceName?: string;
}

export interface BotRecord {
  id: string;
  userId: string;
  config: BotConfig;
  state: BotLifecycleState;
  haltReason?: string;
  tradesCount: number;
  paperTradesCount?: number;
  winsCount: number;
  lossesCount: number;
  consecutiveLosses: number;
  realizedPnl: number;
  lastExecutionAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RiskLimitConfig {
  userId: string;
  maxStakePerTrade: number;
  maxDailyLoss: number;
  maxDrawdownPct: number;
  maxOpenExposure: number;
  maxConcurrentTrades: number;
  maxConsecutiveLosses: number;
  cooldownSeconds: number;
  scheduleStartUtc: number;
  scheduleEndUtc: number;
  realAutomationEnabled: boolean;
  emergencyStopActive: boolean;
  updatedAt: string;
}

export interface RiskEventRecord {
  id: string;
  userId: string;
  botId?: string;
  decision: 'ALLOWED' | 'BLOCKED';
  ruleCode: string;
  reason: string;
  symbol?: string;
  stake?: number;
  createdAt: string;
}

export interface TradeRecord {
  id: string;
  userId: string;
  botId?: string;
  strategyId?: string;
  accountLoginId: string;
  accountMode: 'demo' | 'real';
  symbol: string;
  contractType: string;
  contractId?: string;
  transactionRef?: string;
  barrier?: string;
  targetDigit?: number;
  stake: number;
  buyPrice?: number;
  currency?: string;
  markupPct?: number;
  markupEstimate?: number;
  payout: number;
  profit: number;
  entrySpot?: number;
  exitSpot?: number;
  status: 'OPEN' | 'WON' | 'LOST' | 'SOLD' | 'UNCERTAIN' | 'FAILED';
  executionSource: 'MANUAL' | 'AUTOMATED';
  openedAt: string;
  expiresAt?: string;
  settledAt?: string;
  reconciledAt?: string;
}

export interface DerivWalletBalanceEntry {
  balance: string | null;
  input: string | null;
  output: string | null;
}

export interface DerivWalletRecord {
  walletId: string;
  type: string;
  balances: Record<string, DerivWalletBalanceEntry>;
  totalBalance: string | null;
}

export interface DerivWalletTransactionRecord {
  id: string;
  walletType: string;
  txType: string;
  amount: string | null;
  currency: string | null;
  status: string | null;
  referenceId: string | null;
  description: string | null;
  createdAt: string | null;
}

export interface DerivProposalQuote {
  id: string;
  askPrice: number;
  stake: number;
  payout: number;
  currency: string;
  longcode?: string;
  markupPct: number;
  markupEstimate: number;
  totalDebit: number;
  appMarkupAmountReported: number | null;
}

export interface MarkupStatisticRecord {
  id: string;
  date: string;
  currency: string;
  estimatedFromTrades: number;
  reportedByDeriv: number;
  variance: number;
  fetchedAt: string;
  rawJson?: unknown;
}

export interface WalletAccountSummary {
  accountLoginId: string;
  accountType: 'demo' | 'real' | null;
  currency: string | null;
  availableBalance: number | null;
  reservedBalance: number;
  tradingAccountBalance: number | null;
}

export interface NotificationRecord {
  id: string;
  userId: string;
  category:
    | 'TRADE_EXECUTION'
    | 'TRADE_SETTLEMENT'
    | 'BOT_STATUS'
    | 'RISK_ALERT'
    | 'DEPOSIT_UPDATE'
    | 'WITHDRAWAL_UPDATE'
    | 'TRANSFER_UPDATE'
    | 'ACCOUNT_DISCONNECTION'
    | 'TOKEN_EXPIRY'
    | 'SECURITY_ALERT'
    | 'SUBSCRIPTION_UPDATE';
  title: string;
  message: string;
  read: boolean;
  createdAt: string;
}

export interface JournalEntryRecord {
  id: string;
  userId: string;
  tradeId?: string;
  title: string;
  notes: string;
  strategyTag: string;
  marketObservation: string;
  reflection: string;
  createdAt: string;
  updatedAt: string;
}

export interface SupportTicketRecord {
  id: string;
  userId: string;
  subject: string;
  category: string;
  priority: 'LOW' | 'NORMAL' | 'HIGH';
  status: 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED';
  messages: Array<{
    id: string;
    senderRole: string;
    senderLabel: string;
    body: string;
    createdAt: string;
  }>;
  createdAt: string;
  updatedAt: string;
}

export interface AuditLogRecord {
  id: string;
  userId?: string;
  actorId: string;
  action: string;
  resourceType: string;
  resourceId?: string;
  metadata?: Record<string, unknown>;
  ipAddress?: string;
  createdAt: string;
}
