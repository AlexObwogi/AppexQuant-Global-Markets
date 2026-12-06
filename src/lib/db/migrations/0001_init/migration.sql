-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('USER', 'SUPPORT', 'MODERATOR', 'ADMIN', 'SUPER_ADMIN');

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'PENDING_VERIFICATION', 'DELETED');

-- CreateEnum
CREATE TYPE "BotLifecycleState" AS ENUM ('DRAFT', 'VALIDATING', 'READY', 'RUNNING', 'PAUSED', 'STOPPING', 'STOPPED', 'FAILED', 'REQUIRES_REAUTHORIZATION', 'RISK_LOCKED', 'MARKET_UNAVAILABLE');

-- CreateTable
CREATE TABLE "profiles" (
    "id" VARCHAR(64) NOT NULL,
    "email" VARCHAR(255),
    "full_name" VARCHAR(150),
    "role" "Role" NOT NULL DEFAULT 'USER',
    "status" "UserStatus" NOT NULL DEFAULT 'PENDING_VERIFICATION',
    "email_verified" BOOLEAN NOT NULL DEFAULT false,
    "mfa_enabled" BOOLEAN NOT NULL DEFAULT false,
    "mfa_secret_encrypted" TEXT,
    "email_verification_token_hash" VARCHAR(128),
    "country" VARCHAR(8),
    "password_hash" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "last_login_at" TIMESTAMPTZ(6),

    CONSTRAINT "profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_preferences" (
    "user_id" VARCHAR(64) NOT NULL,
    "theme" VARCHAR(16) NOT NULL DEFAULT 'system',
    "default_symbol" VARCHAR(40) NOT NULL DEFAULT 'R_100',
    "default_timeframe" VARCHAR(16) NOT NULL DEFAULT '60',
    "notify_trades" BOOLEAN NOT NULL DEFAULT true,
    "notify_bots" BOOLEAN NOT NULL DEFAULT true,
    "notify_risk" BOOLEAN NOT NULL DEFAULT true,
    "notify_financial" BOOLEAN NOT NULL DEFAULT true,
    "notify_security" BOOLEAN NOT NULL DEFAULT true,
    "notify_signals" BOOLEAN NOT NULL DEFAULT true,
    "email_notifications" BOOLEAN NOT NULL DEFAULT true,
    "telegram_chat_id" VARCHAR(64),
    "quiet_hours_enabled" BOOLEAN NOT NULL DEFAULT false,
    "quiet_start_utc" INTEGER,
    "quiet_end_utc" INTEGER,
    "digest_frequency" VARCHAR(16),
    "dashboard_widgets" JSONB,
    "onboarding_completed_steps" JSONB,
    "onboarding_dismissed" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "user_preferences_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "deriv_connections" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(64) NOT NULL,
    "primary_login_id" VARCHAR(64) NOT NULL,
    "active_login_id" VARCHAR(64),
    "encrypted_token" TEXT NOT NULL,
    "encrypted_refresh" TEXT,
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" VARCHAR(32) NOT NULL DEFAULT 'CONNECTED',
    "expires_at" TIMESTAMPTZ(6),
    "last_synced_at" TIMESTAMPTZ(6),
    "last_error" TEXT,
    "last_correlation_id" VARCHAR(80),
    "redirect_uri" VARCHAR(500),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "deriv_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deriv_accounts" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(64) NOT NULL,
    "login_id" VARCHAR(64) NOT NULL,
    "account_type" VARCHAR(16) NOT NULL,
    "currency" VARCHAR(16) NOT NULL DEFAULT 'USD',
    "balance" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT false,
    "status" VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
    "landing_company" VARCHAR(64),
    "last_synced_at" TIMESTAMPTZ(6),

    CONSTRAINT "deriv_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscriptions" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(64) NOT NULL,
    "plan_id" VARCHAR(32) NOT NULL DEFAULT 'free',
    "status" VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
    "provider_ref" VARCHAR(128),
    "current_period_start" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "current_period_end" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "strategies" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(64) NOT NULL,
    "name" VARCHAR(140) NOT NULL,
    "template_key" VARCHAR(64) NOT NULL,
    "description" TEXT NOT NULL,
    "dsl_definition" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "parent_strategy_id" VARCHAR(64),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "strategies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bots" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(64) NOT NULL,
    "name" VARCHAR(140) NOT NULL,
    "strategy_id" VARCHAR(64),
    "symbol" VARCHAR(48) NOT NULL,
    "account_login_id" VARCHAR(64) NOT NULL,
    "account_mode" VARCHAR(16) NOT NULL DEFAULT 'demo',
    "contract_type" VARCHAR(32) NOT NULL DEFAULT 'CALL',
    "stake" DECIMAL(18,6) NOT NULL,
    "state" "BotLifecycleState" NOT NULL DEFAULT 'DRAFT',
    "halt_reason" TEXT,
    "trades_count" INTEGER NOT NULL DEFAULT 0,
    "paper_trades_count" INTEGER NOT NULL DEFAULT 0,
    "wins_count" INTEGER NOT NULL DEFAULT 0,
    "losses_count" INTEGER NOT NULL DEFAULT 0,
    "consecutive_losses" INTEGER NOT NULL DEFAULT 0,
    "realized_pnl" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "last_execution_at" TIMESTAMPTZ(6),
    "config" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "bots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "risk_limits" (
    "user_id" VARCHAR(64) NOT NULL,
    "max_stake_per_trade" DECIMAL(18,6) NOT NULL DEFAULT 25,
    "max_daily_loss" DECIMAL(18,6) NOT NULL DEFAULT 100,
    "max_drawdown_pct" DECIMAL(6,2) NOT NULL DEFAULT 10,
    "max_open_exposure" DECIMAL(18,6) NOT NULL DEFAULT 150,
    "max_concurrent_trades" INTEGER NOT NULL DEFAULT 3,
    "max_consecutive_loss" INTEGER NOT NULL DEFAULT 4,
    "cooldown_seconds" INTEGER NOT NULL DEFAULT 60,
    "schedule_start_utc" INTEGER NOT NULL DEFAULT 0,
    "schedule_end_utc" INTEGER NOT NULL DEFAULT 23,
    "real_automation_enabled" BOOLEAN NOT NULL DEFAULT false,
    "emergency_stop_active" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "risk_limits_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "wallets" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(64) NOT NULL,
    "account_login_id" VARCHAR(64) NOT NULL,
    "currency" VARCHAR(16) NOT NULL DEFAULT 'USD',
    "available_balance" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "reserved_balance" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "pending_deposit" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "pending_withdrawal" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "wallets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(64) NOT NULL,
    "category" VARCHAR(32) NOT NULL,
    "title" VARCHAR(160) NOT NULL,
    "message" TEXT NOT NULL,
    "read" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(64),
    "actor_id" VARCHAR(64) NOT NULL,
    "action" VARCHAR(80) NOT NULL,
    "resource_type" VARCHAR(64) NOT NULL,
    "resource_id" VARCHAR(128),
    "metadata" JSONB,
    "ip_address" VARCHAR(64),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_tickets" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(64) NOT NULL,
    "subject" VARCHAR(180) NOT NULL,
    "category" VARCHAR(40) NOT NULL,
    "priority" VARCHAR(24) NOT NULL DEFAULT 'NORMAL',
    "status" VARCHAR(24) NOT NULL DEFAULT 'OPEN',
    "messages" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "support_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "revoked_sessions" (
    "sid" VARCHAR(96) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "revoked_sessions_pkey" PRIMARY KEY ("sid")
);

-- CreateTable
CREATE TABLE "oauth_transactions" (
    "state" VARCHAR(128) NOT NULL,
    "correlation_id" VARCHAR(80) NOT NULL,
    "code_verifier" TEXT NOT NULL,
    "redirect_uri" VARCHAR(500) NOT NULL,
    "origin" VARCHAR(255),
    "action" VARCHAR(16) NOT NULL,
    "destination" VARCHAR(255) NOT NULL,
    "user_id" VARCHAR(64),
    "attribution" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "oauth_transactions_pkey" PRIMARY KEY ("state")
);

-- CreateTable
CREATE TABLE "consumed_oauth_nonces" (
    "nonce" VARCHAR(128) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "consumed_oauth_nonces_pkey" PRIMARY KEY ("nonce")
);

-- CreateTable
CREATE TABLE "oauth_attempts" (
    "id" VARCHAR(64) NOT NULL,
    "correlation_id" VARCHAR(80) NOT NULL,
    "user_id" VARCHAR(64),
    "action" VARCHAR(16) NOT NULL,
    "stage" VARCHAR(32) NOT NULL,
    "success" BOOLEAN NOT NULL,
    "error_code" VARCHAR(80),
    "error_message" TEXT,
    "redirect_uri" VARCHAR(500) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "oauth_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_attributions" (
    "user_id" VARCHAR(64) NOT NULL,
    "first_touch" JSONB NOT NULL,
    "referral_code" VARCHAR(48) NOT NULL,
    "referred_by_code" VARCHAR(120),
    "deriv_partner_referral" JSONB,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "user_attributions_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "watchlists" (
    "user_id" VARCHAR(64) NOT NULL,
    "symbols" JSONB NOT NULL DEFAULT '[]',
    "groups" JSONB NOT NULL DEFAULT '[]',
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "watchlists_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "market_alert_rules" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(64) NOT NULL,
    "symbol" VARCHAR(48) NOT NULL,
    "condition_type" VARCHAR(32) NOT NULL,
    "threshold" DECIMAL(18,6) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "last_triggered_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "market_alert_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "signals" (
    "id" VARCHAR(80) NOT NULL,
    "symbol" VARCHAR(48) NOT NULL,
    "display_name" VARCHAR(120) NOT NULL,
    "timeframe" VARCHAR(16) NOT NULL,
    "direction" VARCHAR(16) NOT NULL,
    "classification" VARCHAR(32) NOT NULL,
    "state" VARCHAR(24) NOT NULL,
    "rule_name" VARCHAR(120) NOT NULL,
    "rationale" TEXT NOT NULL,
    "entry_price" DECIMAL(18,6),
    "invalidation_level" DECIMAL(18,6),
    "indicators" JSONB NOT NULL,
    "detected_at" TIMESTAMPTZ(6) NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "signals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trades" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(64) NOT NULL,
    "bot_id" VARCHAR(64),
    "account_login_id" VARCHAR(64) NOT NULL,
    "account_mode" VARCHAR(16) NOT NULL,
    "symbol" VARCHAR(48) NOT NULL,
    "contract_type" VARCHAR(32) NOT NULL,
    "contract_id" VARCHAR(64),
    "transaction_ref" VARCHAR(64),
    "stake" DECIMAL(18,6) NOT NULL,
    "payout" DECIMAL(18,6) NOT NULL,
    "profit" DECIMAL(18,6) NOT NULL,
    "entry_spot" DECIMAL(18,6),
    "exit_spot" DECIMAL(18,6),
    "status" VARCHAR(24) NOT NULL,
    "execution_source" VARCHAR(24) NOT NULL,
    "opened_at" TIMESTAMPTZ(6) NOT NULL,
    "expires_at" TIMESTAMPTZ(6),
    "settled_at" TIMESTAMPTZ(6),

    CONSTRAINT "trades_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "financial_transactions" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(64) NOT NULL,
    "account_login_id" VARCHAR(64) NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "tx_type" VARCHAR(24) NOT NULL,
    "method" VARCHAR(64) NOT NULL,
    "currency" VARCHAR(16) NOT NULL,
    "amount" DECIMAL(18,6) NOT NULL,
    "fee" DECIMAL(18,6) NOT NULL,
    "status" VARCHAR(24) NOT NULL,
    "provider_reference" VARCHAR(128) NOT NULL,
    "cashier_url" VARCHAR(500),
    "note" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL,
    "finalized_at" TIMESTAMPTZ(6),

    CONSTRAINT "financial_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal_entries" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(64) NOT NULL,
    "trade_id" VARCHAR(64),
    "title" VARCHAR(180) NOT NULL,
    "notes" TEXT NOT NULL,
    "strategy_tag" VARCHAR(64) NOT NULL,
    "market_observation" TEXT NOT NULL,
    "reflection" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "journal_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "risk_events" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(64) NOT NULL,
    "bot_id" VARCHAR(64),
    "decision" VARCHAR(16) NOT NULL,
    "rule_code" VARCHAR(64) NOT NULL,
    "reason" TEXT NOT NULL,
    "symbol" VARCHAR(48),
    "stake" DECIMAL(18,6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "risk_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_usage_daily" (
    "id" VARCHAR(96) NOT NULL,
    "user_id" VARCHAR(64) NOT NULL,
    "day" VARCHAR(16) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ai_usage_daily_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_limit_buckets" (
    "key" VARCHAR(255) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,
    "reset_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "rate_limit_buckets_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "profiles_email_key" ON "profiles"("email");

-- CreateIndex
CREATE INDEX "profiles_email_idx" ON "profiles"("email");

-- CreateIndex
CREATE INDEX "profiles_role_status_idx" ON "profiles"("role", "status");

-- CreateIndex
CREATE INDEX "deriv_connections_user_id_status_idx" ON "deriv_connections"("user_id", "status");

-- CreateIndex
CREATE INDEX "deriv_connections_status_idx" ON "deriv_connections"("status");

-- CreateIndex
CREATE INDEX "deriv_connections_user_id_last_synced_at_idx" ON "deriv_connections"("user_id", "last_synced_at");

-- CreateIndex
CREATE UNIQUE INDEX "deriv_connections_user_id_primary_login_id_key" ON "deriv_connections"("user_id", "primary_login_id");

-- CreateIndex
CREATE INDEX "deriv_accounts_user_id_is_active_idx" ON "deriv_accounts"("user_id", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "deriv_accounts_user_id_login_id_key" ON "deriv_accounts"("user_id", "login_id");

-- CreateIndex
CREATE INDEX "subscriptions_user_id_status_idx" ON "subscriptions"("user_id", "status");

-- CreateIndex
CREATE INDEX "strategies_user_id_created_at_idx" ON "strategies"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "bots_user_id_state_idx" ON "bots"("user_id", "state");

-- CreateIndex
CREATE INDEX "bots_state_idx" ON "bots"("state");

-- CreateIndex
CREATE UNIQUE INDEX "wallets_user_id_account_login_id_key" ON "wallets"("user_id", "account_login_id");

-- CreateIndex
CREATE INDEX "notifications_user_id_read_created_at_idx" ON "notifications"("user_id", "read", "created_at");

-- CreateIndex
CREATE INDEX "audit_logs_user_id_created_at_idx" ON "audit_logs"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_logs_action_created_at_idx" ON "audit_logs"("action", "created_at");

-- CreateIndex
CREATE INDEX "support_tickets_user_id_status_idx" ON "support_tickets"("user_id", "status");

-- CreateIndex
CREATE INDEX "revoked_sessions_revoked_at_idx" ON "revoked_sessions"("revoked_at");

-- CreateIndex
CREATE INDEX "oauth_transactions_expires_at_idx" ON "oauth_transactions"("expires_at");

-- CreateIndex
CREATE INDEX "oauth_transactions_created_at_idx" ON "oauth_transactions"("created_at");

-- CreateIndex
CREATE INDEX "oauth_transactions_user_id_idx" ON "oauth_transactions"("user_id");

-- CreateIndex
CREATE INDEX "consumed_oauth_nonces_expires_at_idx" ON "consumed_oauth_nonces"("expires_at");

-- CreateIndex
CREATE INDEX "oauth_attempts_user_id_created_at_idx" ON "oauth_attempts"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "market_alert_rules_user_id_active_idx" ON "market_alert_rules"("user_id", "active");

-- CreateIndex
CREATE INDEX "signals_symbol_updated_at_idx" ON "signals"("symbol", "updated_at");

-- CreateIndex
CREATE INDEX "trades_user_id_opened_at_idx" ON "trades"("user_id", "opened_at");

-- CreateIndex
CREATE INDEX "trades_status_opened_at_idx" ON "trades"("status", "opened_at");

-- CreateIndex
CREATE INDEX "trades_user_id_status_opened_at_idx" ON "trades"("user_id", "status", "opened_at");

-- CreateIndex
CREATE INDEX "trades_status_expires_at_idx" ON "trades"("status", "expires_at");

-- CreateIndex
CREATE INDEX "financial_transactions_user_id_created_at_idx" ON "financial_transactions"("user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "financial_transactions_user_id_idempotency_key_key" ON "financial_transactions"("user_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "journal_entries_user_id_updated_at_idx" ON "journal_entries"("user_id", "updated_at");

-- CreateIndex
CREATE INDEX "risk_events_user_id_created_at_idx" ON "risk_events"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "ai_usage_daily_user_id_day_idx" ON "ai_usage_daily"("user_id", "day");

-- CreateIndex
CREATE INDEX "rate_limit_buckets_reset_at_idx" ON "rate_limit_buckets"("reset_at");

-- AddForeignKey
ALTER TABLE "user_preferences" ADD CONSTRAINT "user_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deriv_connections" ADD CONSTRAINT "deriv_connections_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deriv_accounts" ADD CONSTRAINT "deriv_accounts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "strategies" ADD CONSTRAINT "strategies_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bots" ADD CONSTRAINT "bots_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "risk_limits" ADD CONSTRAINT "risk_limits_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallets" ADD CONSTRAINT "wallets_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

