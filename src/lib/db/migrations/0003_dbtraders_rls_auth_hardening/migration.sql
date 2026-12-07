-- QUANTIS Migration 0003: DBTraders Digit Options, Affiliate Gate Fields & Supabase Row-Level Security
-- Strictly additive migration (never drops tables or user columns).

-- 1. Trade digit/reconciliation fields
ALTER TABLE "trades" ADD COLUMN IF NOT EXISTS "barrier" VARCHAR(32);
ALTER TABLE "trades" ADD COLUMN IF NOT EXISTS "target_digit" INTEGER;
ALTER TABLE "trades" ADD COLUMN IF NOT EXISTS "reconciled_at" TIMESTAMPTZ(6);

-- 2. Bot browser-OTP runner & digit trigger metadata
ALTER TABLE "bots" ADD COLUMN IF NOT EXISTS "runner_mode" VARCHAR(32);
ALTER TABLE "bots" ADD COLUMN IF NOT EXISTS "digit_config" JSONB;

-- 3. User attribution affiliate-verification fields
ALTER TABLE "user_attributions" ADD COLUMN IF NOT EXISTS "signup_initiated_on_quantis" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "user_attributions" ADD COLUMN IF NOT EXISTS "verification_status" VARCHAR(32) NOT NULL DEFAULT 'UNVERIFIED';
ALTER TABLE "user_attributions" ADD COLUMN IF NOT EXISTS "is_tagged_by_deriv" BOOLEAN;
ALTER TABLE "user_attributions" ADD COLUMN IF NOT EXISTS "checked_at" TIMESTAMPTZ(6);
CREATE INDEX IF NOT EXISTS "user_attributions_verification_status_idx" ON "user_attributions"("verification_status");

-- 4. Enable Row Level Security (RLS) across ALL public tables and lock down PostgREST direct access
DO $$
DECLARE
  tbl TEXT;
  all_tables TEXT[] := ARRAY[
    'profiles',
    'sessions',
    'user_preferences',
    'deriv_connections',
    'deriv_accounts',
    'subscriptions',
    'strategies',
    'bots',
    'risk_limits',
    'wallets',
    'notifications',
    'audit_logs',
    'support_tickets',
    'revoked_sessions',
    'oauth_transactions',
    'consumed_oauth_nonces',
    'oauth_attempts',
    'user_attributions',
    'watchlists',
    'market_alert_rules',
    'signals',
    'trades',
    'markup_statistics',
    'financial_transactions',
    'journal_entries',
    'risk_events',
    'ai_usage_daily',
    'rate_limit_buckets'
  ];
BEGIN
  FOREACH tbl IN ARRAY all_tables LOOP
    IF to_regclass(format('public.%I', tbl)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
    END IF;
  END LOOP;
END $$;

-- Explicit deny-all policies for sensitive server-only / secret / internal tables (service_role bypasses RLS)
DO $$
DECLARE
  tbl TEXT;
  locked_tables TEXT[] := ARRAY[
    'sessions',
    'oauth_transactions',
    'deriv_connections',
    'revoked_sessions',
    'consumed_oauth_nonces',
    'oauth_attempts',
    'audit_logs',
    'rate_limit_buckets',
    'markup_statistics',
    'signals'
  ];
BEGIN
  FOREACH tbl IN ARRAY locked_tables LOOP
    IF to_regclass(format('public.%I', tbl)) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS deny_client_all ON public.%I;', tbl);
      EXECUTE format('CREATE POLICY deny_client_all ON public.%I FOR ALL USING (false) WITH CHECK (false);', tbl);
    END IF;
  END LOOP;
END $$;
