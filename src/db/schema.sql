-- QUANTIS — Authoritative PostgreSQL DDL Schema (25+ Production Tables)
-- Decimal-safe financial balances, UTC timestamps, idempotency keys, and user ownership.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. profiles
CREATE TABLE IF NOT EXISTS profiles (
  id VARCHAR(64) PRIMARY KEY,
  email VARCHAR(255) NOT NULL UNIQUE,
  full_name VARCHAR(150),
  role VARCHAR(32) NOT NULL DEFAULT 'USER',
  status VARCHAR(32) NOT NULL DEFAULT 'PENDING_VERIFICATION',
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  mfa_secret_encrypted TEXT,
  country VARCHAR(4),
  password_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_profiles_email ON profiles(email);
CREATE INDEX IF NOT EXISTS idx_profiles_role_status ON profiles(role, status);

-- 2. user_preferences
CREATE TABLE IF NOT EXISTS user_preferences (
  user_id VARCHAR(64) PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  theme VARCHAR(16) NOT NULL DEFAULT 'system',
  default_symbol VARCHAR(40) NOT NULL DEFAULT 'R_100',
  default_timeframe VARCHAR(16) NOT NULL DEFAULT '60',
  notify_trades BOOLEAN NOT NULL DEFAULT TRUE,
  notify_bots BOOLEAN NOT NULL DEFAULT TRUE,
  notify_risk BOOLEAN NOT NULL DEFAULT TRUE,
  notify_financial BOOLEAN NOT NULL DEFAULT TRUE,
  notify_security BOOLEAN NOT NULL DEFAULT TRUE,
  email_notifications BOOLEAN NOT NULL DEFAULT TRUE,
  telegram_chat_id VARCHAR(64),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. deriv_connections
CREATE TABLE IF NOT EXISTS deriv_connections (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  primary_login_id VARCHAR(64) NOT NULL,
  encrypted_token TEXT NOT NULL,
  encrypted_refresh TEXT,
  scopes TEXT[] NOT NULL DEFAULT ARRAY['trade'],
  status VARCHAR(32) NOT NULL DEFAULT 'CONNECTED',
  expires_at TIMESTAMPTZ,
  last_synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, primary_login_id)
);
CREATE INDEX IF NOT EXISTS idx_deriv_connections_user ON deriv_connections(user_id, status);

-- 4. deriv_accounts
CREATE TABLE IF NOT EXISTS deriv_accounts (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  login_id VARCHAR(64) NOT NULL,
  account_type VARCHAR(16) NOT NULL, -- 'demo' | 'real'
  currency VARCHAR(16) NOT NULL DEFAULT 'USD',
  balance NUMERIC(18, 6) NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
  landing_company VARCHAR(64),
  last_synced_at TIMESTAMPTZ,
  UNIQUE(user_id, login_id)
);
CREATE INDEX IF NOT EXISTS idx_deriv_accounts_user_active ON deriv_accounts(user_id, is_active);

-- 5. subscriptions
CREATE TABLE IF NOT EXISTS subscriptions (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  plan_id VARCHAR(32) NOT NULL DEFAULT 'free',
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
  provider_ref VARCHAR(128),
  current_period_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  current_period_end TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_subscriptions_user ON subscriptions(user_id, status);

-- 6. strategies
CREATE TABLE IF NOT EXISTS strategies (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name VARCHAR(140) NOT NULL,
  template_key VARCHAR(64) NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  dsl_definition JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_strategies_user ON strategies(user_id, created_at DESC);

-- 7. bots
CREATE TABLE IF NOT EXISTS bots (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name VARCHAR(140) NOT NULL,
  strategy_id VARCHAR(64) REFERENCES strategies(id) ON DELETE SET NULL,
  symbol VARCHAR(48) NOT NULL,
  account_login_id VARCHAR(64) NOT NULL,
  account_mode VARCHAR(16) NOT NULL DEFAULT 'demo',
  contract_type VARCHAR(32) NOT NULL DEFAULT 'CALL',
  stake NUMERIC(18, 6) NOT NULL,
  state VARCHAR(32) NOT NULL DEFAULT 'DRAFT',
  config JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bots_user_state ON bots(user_id, state);

-- 8. bot_sessions
CREATE TABLE IF NOT EXISTS bot_sessions (
  id VARCHAR(64) PRIMARY KEY,
  bot_id VARCHAR(64) NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  user_id VARCHAR(64) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  state VARCHAR(32) NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  trades_count INT NOT NULL DEFAULT 0,
  wins_count INT NOT NULL DEFAULT 0,
  losses_count INT NOT NULL DEFAULT 0,
  realized_pnl NUMERIC(18, 6) NOT NULL DEFAULT 0,
  halt_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_bot_sessions_bot ON bot_sessions(bot_id, started_at DESC);

-- 9. trade_intents
CREATE TABLE IF NOT EXISTS trade_intents (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  bot_id VARCHAR(64) REFERENCES bots(id) ON DELETE SET NULL,
  account_login_id VARCHAR(64) NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL UNIQUE,
  symbol VARCHAR(48) NOT NULL,
  contract_type VARCHAR(32) NOT NULL,
  stake NUMERIC(18, 6) NOT NULL,
  status VARCHAR(24) NOT NULL,
  rejection_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_trade_intents_user ON trade_intents(user_id, created_at DESC);

-- 10. trade_proposals
CREATE TABLE IF NOT EXISTS trade_proposals (
  id VARCHAR(64) PRIMARY KEY,
  intent_id VARCHAR(64) NOT NULL REFERENCES trade_intents(id) ON DELETE CASCADE,
  user_id VARCHAR(64) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  deriv_proposal_id VARCHAR(128),
  ask_price NUMERIC(18, 6) NOT NULL,
  payout NUMERIC(18, 6) NOT NULL,
  spot_price NUMERIC(18, 6),
  longcode TEXT,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 11. trades
CREATE TABLE IF NOT EXISTS trades (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  bot_id VARCHAR(64) REFERENCES bots(id) ON DELETE SET NULL,
  intent_id VARCHAR(64) REFERENCES trade_intents(id) ON DELETE SET NULL,
  account_login_id VARCHAR(64) NOT NULL,
  account_mode VARCHAR(16) NOT NULL,
  symbol VARCHAR(48) NOT NULL,
  contract_type VARCHAR(32) NOT NULL,
  contract_id VARCHAR(64),
  transaction_ref VARCHAR(128),
  stake NUMERIC(18, 6) NOT NULL,
  payout NUMERIC(18, 6) NOT NULL DEFAULT 0,
  profit NUMERIC(18, 6) NOT NULL DEFAULT 0,
  entry_spot NUMERIC(18, 6),
  exit_spot NUMERIC(18, 6),
  status VARCHAR(24) NOT NULL, -- OPEN, WON, LOST, SOLD, UNCERTAIN, FAILED
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_trades_user_opened ON trades(user_id, opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_trades_contract_id ON trades(contract_id);

-- 12. trade_events
CREATE TABLE IF NOT EXISTS trade_events (
  id VARCHAR(64) PRIMARY KEY,
  trade_id VARCHAR(64) NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
  user_id VARCHAR(64) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  event_type VARCHAR(48) NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 13. market_ticks
CREATE TABLE IF NOT EXISTS market_ticks (
  id BIGSERIAL PRIMARY KEY,
  symbol VARCHAR(48) NOT NULL,
  bid NUMERIC(18, 6),
  ask NUMERIC(18, 6),
  quote NUMERIC(18, 6) NOT NULL,
  epoch BIGINT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_market_ticks_symbol_epoch ON market_ticks(symbol, epoch DESC);

-- 14. strategy_results
CREATE TABLE IF NOT EXISTS strategy_results (
  id VARCHAR(64) PRIMARY KEY,
  strategy_id VARCHAR(64) REFERENCES strategies(id) ON DELETE CASCADE,
  user_id VARCHAR(64) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  symbol VARCHAR(48) NOT NULL,
  timeframe VARCHAR(16) NOT NULL,
  is_simulated BOOLEAN NOT NULL DEFAULT TRUE,
  metrics JSONB NOT NULL,
  trades_summary JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 15. risk_limits
CREATE TABLE IF NOT EXISTS risk_limits (
  user_id VARCHAR(64) PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  max_stake_per_trade NUMERIC(18, 6) NOT NULL DEFAULT 25,
  max_daily_loss NUMERIC(18, 6) NOT NULL DEFAULT 100,
  max_drawdown_pct NUMERIC(6, 2) NOT NULL DEFAULT 10,
  max_open_exposure NUMERIC(18, 6) NOT NULL DEFAULT 150,
  max_concurrent_trades INT NOT NULL DEFAULT 3,
  max_consecutive_losses INT NOT NULL DEFAULT 4,
  cooldown_seconds INT NOT NULL DEFAULT 60,
  allowed_utc_hours JSONB NOT NULL DEFAULT '{"start":0,"end":23}'::jsonb,
  real_automation_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  emergency_stop_active BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 16. risk_events
CREATE TABLE IF NOT EXISTS risk_events (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  bot_id VARCHAR(64),
  decision VARCHAR(16) NOT NULL, -- ALLOWED | BLOCKED
  rule_code VARCHAR(64) NOT NULL,
  reason TEXT NOT NULL,
  context JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_risk_events_user ON risk_events(user_id, created_at DESC);

-- 17. notifications
CREATE TABLE IF NOT EXISTS notifications (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  category VARCHAR(32) NOT NULL,
  title VARCHAR(160) NOT NULL,
  message TEXT NOT NULL,
  read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read, created_at DESC);

-- 18. audit_logs (Immutable Event Trail)
CREATE TABLE IF NOT EXISTS audit_logs (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) REFERENCES profiles(id) ON DELETE SET NULL,
  actor_id VARCHAR(64) NOT NULL,
  action VARCHAR(80) NOT NULL,
  resource_type VARCHAR(64) NOT NULL,
  resource_id VARCHAR(128),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user ON audit_logs(user_id, created_at DESC);

-- 19. support_tickets
CREATE TABLE IF NOT EXISTS support_tickets (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  subject VARCHAR(180) NOT NULL,
  category VARCHAR(40) NOT NULL,
  priority VARCHAR(24) NOT NULL DEFAULT 'NORMAL',
  status VARCHAR(24) NOT NULL DEFAULT 'OPEN',
  messages JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 20. wallets
CREATE TABLE IF NOT EXISTS wallets (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  account_login_id VARCHAR(64) NOT NULL,
  currency VARCHAR(16) NOT NULL DEFAULT 'USD',
  available_balance NUMERIC(18, 6) NOT NULL DEFAULT 0,
  reserved_balance NUMERIC(18, 6) NOT NULL DEFAULT 0,
  pending_deposit NUMERIC(18, 6) NOT NULL DEFAULT 0,
  pending_withdrawal NUMERIC(18, 6) NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, account_login_id)
);

-- 21. wallet_transactions
CREATE TABLE IF NOT EXISTS wallet_transactions (
  id VARCHAR(64) PRIMARY KEY,
  wallet_id VARCHAR(64) NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
  user_id VARCHAR(64) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  idempotency_key VARCHAR(128) NOT NULL UNIQUE,
  direction VARCHAR(16) NOT NULL, -- CREDIT | DEBIT | HOLD | RELEASE
  amount NUMERIC(18, 6) NOT NULL,
  currency VARCHAR(16) NOT NULL,
  balance_after NUMERIC(18, 6) NOT NULL,
  reference VARCHAR(128) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 22. financial_transactions
CREATE TABLE IF NOT EXISTS financial_transactions (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  account_login_id VARCHAR(64) NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL UNIQUE,
  tx_type VARCHAR(32) NOT NULL, -- DEPOSIT | WITHDRAWAL | TRANSFER | TRADE_BUY | TRADE_SETTLE | FEE | ADJUSTMENT
  method VARCHAR(48),
  currency VARCHAR(16) NOT NULL,
  amount NUMERIC(18, 6) NOT NULL,
  fee NUMERIC(18, 6) NOT NULL DEFAULT 0,
  status VARCHAR(24) NOT NULL, -- INITIATED | PENDING | PROCESSING | COMPLETED | REJECTED | CANCELLED | FAILED
  provider_reference VARCHAR(128),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  finalized_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_fin_tx_user ON financial_transactions(user_id, created_at DESC);

-- 23. transfers
CREATE TABLE IF NOT EXISTS transfers (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  idempotency_key VARCHAR(128) NOT NULL UNIQUE,
  source_account VARCHAR(64) NOT NULL,
  destination_account VARCHAR(64) NOT NULL,
  currency VARCHAR(16) NOT NULL,
  amount NUMERIC(18, 6) NOT NULL,
  fee NUMERIC(18, 6) NOT NULL DEFAULT 0,
  status VARCHAR(24) NOT NULL,
  provider_reference VARCHAR(128),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

-- 24. payment_references
CREATE TABLE IF NOT EXISTS payment_references (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  transaction_id VARCHAR(64) REFERENCES financial_transactions(id) ON DELETE CASCADE,
  provider VARCHAR(48) NOT NULL,
  external_ref VARCHAR(160) NOT NULL UNIQUE,
  cashier_url TEXT,
  status VARCHAR(24) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 25. account_statements
CREATE TABLE IF NOT EXISTS account_statements (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  account_login_id VARCHAR(64) NOT NULL,
  period_start TIMESTAMPTZ NOT NULL,
  period_end TIMESTAMPTZ NOT NULL,
  opening_balance NUMERIC(18, 6) NOT NULL,
  closing_balance NUMERIC(18, 6) NOT NULL,
  summary JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 26. journal_entries
CREATE TABLE IF NOT EXISTS journal_entries (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  trade_id VARCHAR(64),
  title VARCHAR(160) NOT NULL,
  notes TEXT NOT NULL,
  strategy_tag VARCHAR(64),
  market_observation TEXT,
  reflection TEXT,
  screenshot_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_journal_user ON journal_entries(user_id, created_at DESC);
