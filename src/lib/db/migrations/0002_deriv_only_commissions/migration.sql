-- QUANTIS Migration 0002: Deriv-Only Auth, DB Sessions, Strict Nullable Accounts, Commissions & Markup Reconciliation

-- 1. Profile updates (Deriv sub subject + ACTIVE default)
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "deriv_sub" VARCHAR(128);
ALTER TABLE "profiles" ALTER COLUMN "status" SET DEFAULT 'ACTIVE';
CREATE UNIQUE INDEX IF NOT EXISTS "profiles_deriv_sub_key" ON "profiles"("deriv_sub");

-- 2. Postgres-backed opaque Sessions
CREATE TABLE IF NOT EXISTS "sessions" (
    "id" VARCHAR(96) NOT NULL,
    "user_id" VARCHAR(64) NOT NULL,
    "csrf_token" VARCHAR(96) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "ip_hash" VARCHAR(128),
    "user_agent_hash" VARCHAR(128),
    "revoked_at" TIMESTAMPTZ(6),

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "sessions_user_id_revoked_at_idx" ON "sessions"("user_id", "revoked_at");
CREATE INDEX IF NOT EXISTS "sessions_expires_at_idx" ON "sessions"("expires_at");

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sessions_user_id_fkey') THEN
        ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey"
            FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

-- 3. Strict nullable DerivAccount columns (zero silent coercion to 0/'USD'/'ACTIVE')
ALTER TABLE "deriv_accounts" ALTER COLUMN "account_type" DROP NOT NULL;
ALTER TABLE "deriv_accounts" ALTER COLUMN "currency" DROP NOT NULL;
ALTER TABLE "deriv_accounts" ALTER COLUMN "currency" DROP DEFAULT;
ALTER TABLE "deriv_accounts" ALTER COLUMN "balance" DROP NOT NULL;
ALTER TABLE "deriv_accounts" ALTER COLUMN "balance" DROP DEFAULT;
ALTER TABLE "deriv_accounts" ALTER COLUMN "status" DROP NOT NULL;
ALTER TABLE "deriv_accounts" ALTER COLUMN "status" DROP DEFAULT;

-- 4. Hashed OAuthTransaction primary key + browser binding + 2-min idempotent replay state
TRUNCATE TABLE "oauth_transactions";
ALTER TABLE "oauth_transactions" DROP CONSTRAINT IF EXISTS "oauth_transactions_pkey";
ALTER TABLE "oauth_transactions" DROP COLUMN IF EXISTS "state";
ALTER TABLE "oauth_transactions" ADD COLUMN "state_hash" VARCHAR(128) NOT NULL;
ALTER TABLE "oauth_transactions" ADD COLUMN "browser_bind_hash" VARCHAR(128);
ALTER TABLE "oauth_transactions" ADD COLUMN "status" VARCHAR(24) NOT NULL DEFAULT 'PENDING';
ALTER TABLE "oauth_transactions" ADD COLUMN "session_id" VARCHAR(96);
ALTER TABLE "oauth_transactions" ADD COLUMN "completed_at" TIMESTAMPTZ(6);
ALTER TABLE "oauth_transactions" ADD CONSTRAINT "oauth_transactions_pkey" PRIMARY KEY ("state_hash");
CREATE INDEX IF NOT EXISTS "oauth_transactions_status_completed_at_idx" ON "oauth_transactions"("status", "completed_at");

-- 5. Extend Trade model with markup & strategy columns + reporting indexes
ALTER TABLE "trades" ADD COLUMN IF NOT EXISTS "strategy_id" VARCHAR(64);
ALTER TABLE "trades" ADD COLUMN IF NOT EXISTS "buy_price" DECIMAL(18,6);
ALTER TABLE "trades" ADD COLUMN IF NOT EXISTS "currency" VARCHAR(16);
ALTER TABLE "trades" ADD COLUMN IF NOT EXISTS "markup_pct" DECIMAL(6,4);
ALTER TABLE "trades" ADD COLUMN IF NOT EXISTS "markup_estimate" DECIMAL(18,6);

CREATE INDEX IF NOT EXISTS "trades_opened_at_idx" ON "trades"("opened_at");
CREATE INDEX IF NOT EXISTS "trades_account_login_id_opened_at_idx" ON "trades"("account_login_id", "opened_at");

-- 6. App Markup Reconciliation Table
CREATE TABLE IF NOT EXISTS "markup_statistics" (
    "id" VARCHAR(64) NOT NULL,
    "date" VARCHAR(16) NOT NULL,
    "currency" VARCHAR(16) NOT NULL DEFAULT 'USD',
    "raw_json" JSONB NOT NULL,
    "estimated_from_trades" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "reported_by_deriv" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "variance" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "fetched_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "markup_statistics_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "markup_statistics_date_currency_key" ON "markup_statistics"("date", "currency");
CREATE INDEX IF NOT EXISTS "markup_statistics_date_idx" ON "markup_statistics"("date");

-- 7. Data cleanup: null out legacy placeholder profile fields
UPDATE "profiles"
SET "email" = NULL
WHERE "email" LIKE 'deriv_%@deriv.quantis.app' OR "email" LIKE '%@deriv.local';

UPDATE "profiles"
SET "full_name" = NULL
WHERE "full_name" = 'Trader' OR "full_name" LIKE 'Deriv Trader%';

UPDATE "profiles"
SET "country" = NULL
WHERE "country" = 'GLOBAL';
