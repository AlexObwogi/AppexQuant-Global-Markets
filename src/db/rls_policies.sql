-- QUANTIS — Supabase Row Level Security (RLS) Policies
-- Ensures strict per-user isolation at the PostgreSQL layer and locks down server-only secret tables.
-- Note: Server Prisma / pg service_role connections bypass RLS; client-facing PostgREST roles (anon/authenticated) are strictly isolated.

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

-- Server-only / sensitive tables: deny direct Supabase client (anon/authenticated) access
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

-- Own-user Supabase Auth isolation policies (guarded safely if policies already exist)
DO $$
BEGIN
  IF to_regclass('public.profiles') IS NOT NULL THEN
    DROP POLICY IF EXISTS profiles_select_own ON public.profiles;
    CREATE POLICY profiles_select_own ON public.profiles FOR SELECT USING (auth.uid()::text = id);
    DROP POLICY IF EXISTS profiles_update_own ON public.profiles;
    CREATE POLICY profiles_update_own ON public.profiles FOR UPDATE USING (auth.uid()::text = id);
  END IF;

  IF to_regclass('public.user_preferences') IS NOT NULL THEN
    DROP POLICY IF EXISTS prefs_own ON public.user_preferences;
    CREATE POLICY prefs_own ON public.user_preferences FOR ALL USING (auth.uid()::text = user_id);
  END IF;

  IF to_regclass('public.deriv_accounts') IS NOT NULL THEN
    DROP POLICY IF EXISTS deriv_acct_own ON public.deriv_accounts;
    CREATE POLICY deriv_acct_own ON public.deriv_accounts FOR SELECT USING (auth.uid()::text = user_id);
  END IF;

  IF to_regclass('public.subscriptions') IS NOT NULL THEN
    DROP POLICY IF EXISTS sub_own ON public.subscriptions;
    CREATE POLICY sub_own ON public.subscriptions FOR SELECT USING (auth.uid()::text = user_id);
  END IF;

  IF to_regclass('public.strategies') IS NOT NULL THEN
    DROP POLICY IF EXISTS strat_own ON public.strategies;
    CREATE POLICY strat_own ON public.strategies FOR ALL USING (auth.uid()::text = user_id);
  END IF;

  IF to_regclass('public.bots') IS NOT NULL THEN
    DROP POLICY IF EXISTS bots_own ON public.bots;
    CREATE POLICY bots_own ON public.bots FOR ALL USING (auth.uid()::text = user_id);
  END IF;

  IF to_regclass('public.risk_limits') IS NOT NULL THEN
    DROP POLICY IF EXISTS risk_limits_own ON public.risk_limits;
    CREATE POLICY risk_limits_own ON public.risk_limits FOR ALL USING (auth.uid()::text = user_id);
  END IF;

  IF to_regclass('public.risk_events') IS NOT NULL THEN
    DROP POLICY IF EXISTS risk_events_own ON public.risk_events;
    CREATE POLICY risk_events_own ON public.risk_events FOR SELECT USING (auth.uid()::text = user_id);
  END IF;

  IF to_regclass('public.notifications') IS NOT NULL THEN
    DROP POLICY IF EXISTS notif_own ON public.notifications;
    CREATE POLICY notif_own ON public.notifications FOR ALL USING (auth.uid()::text = user_id);
  END IF;

  IF to_regclass('public.support_tickets') IS NOT NULL THEN
    DROP POLICY IF EXISTS tickets_own ON public.support_tickets;
    CREATE POLICY tickets_own ON public.support_tickets FOR ALL USING (auth.uid()::text = user_id);
  END IF;

  IF to_regclass('public.wallets') IS NOT NULL THEN
    DROP POLICY IF EXISTS wallets_own ON public.wallets;
    CREATE POLICY wallets_own ON public.wallets FOR SELECT USING (auth.uid()::text = user_id);
  END IF;

  IF to_regclass('public.financial_transactions') IS NOT NULL THEN
    DROP POLICY IF EXISTS fin_tx_own ON public.financial_transactions;
    CREATE POLICY fin_tx_own ON public.financial_transactions FOR SELECT USING (auth.uid()::text = user_id);
  END IF;

  IF to_regclass('public.journal_entries') IS NOT NULL THEN
    DROP POLICY IF EXISTS journal_own ON public.journal_entries;
    CREATE POLICY journal_own ON public.journal_entries FOR ALL USING (auth.uid()::text = user_id);
  END IF;

  IF to_regclass('public.watchlists') IS NOT NULL THEN
    DROP POLICY IF EXISTS watchlists_own ON public.watchlists;
    CREATE POLICY watchlists_own ON public.watchlists FOR ALL USING (auth.uid()::text = user_id);
  END IF;

  IF to_regclass('public.market_alert_rules') IS NOT NULL THEN
    DROP POLICY IF EXISTS alert_rules_own ON public.market_alert_rules;
    CREATE POLICY alert_rules_own ON public.market_alert_rules FOR ALL USING (auth.uid()::text = user_id);
  END IF;

  IF to_regclass('public.trades') IS NOT NULL THEN
    DROP POLICY IF EXISTS trades_own ON public.trades;
    CREATE POLICY trades_own ON public.trades FOR SELECT USING (auth.uid()::text = user_id);
  END IF;

  IF to_regclass('public.user_attributions') IS NOT NULL THEN
    DROP POLICY IF EXISTS attr_own ON public.user_attributions;
    CREATE POLICY attr_own ON public.user_attributions FOR SELECT USING (auth.uid()::text = user_id);
  END IF;

  IF to_regclass('public.ai_usage_daily') IS NOT NULL THEN
    DROP POLICY IF EXISTS ai_usage_own ON public.ai_usage_daily;
    CREATE POLICY ai_usage_own ON public.ai_usage_daily FOR SELECT USING (auth.uid()::text = user_id);
  END IF;
END $$;
