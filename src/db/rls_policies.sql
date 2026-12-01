-- QUANTIS — Supabase Row Level Security (RLS) Policies
-- Ensures strict per-user isolation at the PostgreSQL layer.

ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE deriv_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE deriv_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE strategies ENABLE ROW LEVEL SECURITY;
ALTER TABLE bots ENABLE ROW LEVEL SECURITY;
ALTER TABLE bot_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE trade_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE trade_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE trades ENABLE ROW LEVEL SECURITY;
ALTER TABLE trade_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE strategy_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE risk_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE risk_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE financial_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_references ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_entries ENABLE ROW LEVEL SECURITY;

-- Profiles: users read/update their own profile; admins read via service role or role claim
CREATE POLICY profiles_select_own ON profiles FOR SELECT USING (auth.uid()::text = id);
CREATE POLICY profiles_update_own ON profiles FOR UPDATE USING (auth.uid()::text = id);

-- Standard user_id ownership policies
CREATE POLICY prefs_own ON user_preferences FOR ALL USING (auth.uid()::text = user_id);
CREATE POLICY deriv_conn_own ON deriv_connections FOR ALL USING (auth.uid()::text = user_id);
CREATE POLICY deriv_acct_own ON deriv_accounts FOR ALL USING (auth.uid()::text = user_id);
CREATE POLICY sub_own ON subscriptions FOR SELECT USING (auth.uid()::text = user_id);
CREATE POLICY strat_own ON strategies FOR ALL USING (auth.uid()::text = user_id);
CREATE POLICY bots_own ON bots FOR ALL USING (auth.uid()::text = user_id);
CREATE POLICY bot_sess_own ON bot_sessions FOR SELECT USING (auth.uid()::text = user_id);
CREATE POLICY trade_intents_own ON trade_intents FOR ALL USING (auth.uid()::text = user_id);
CREATE POLICY trade_proposals_own ON trade_proposals FOR SELECT USING (auth.uid()::text = user_id);
CREATE POLICY trades_own ON trades FOR SELECT USING (auth.uid()::text = user_id);
CREATE POLICY trade_events_own ON trade_events FOR SELECT USING (auth.uid()::text = user_id);
CREATE POLICY strat_results_own ON strategy_results FOR ALL USING (auth.uid()::text = user_id);
CREATE POLICY risk_limits_own ON risk_limits FOR ALL USING (auth.uid()::text = user_id);
CREATE POLICY risk_events_own ON risk_events FOR SELECT USING (auth.uid()::text = user_id);
CREATE POLICY notif_own ON notifications FOR ALL USING (auth.uid()::text = user_id);
CREATE POLICY audit_own_select ON audit_logs FOR SELECT USING (auth.uid()::text = user_id);
CREATE POLICY tickets_own ON support_tickets FOR ALL USING (auth.uid()::text = user_id);
CREATE POLICY wallets_own ON wallets FOR SELECT USING (auth.uid()::text = user_id);
CREATE POLICY wallet_tx_own ON wallet_transactions FOR SELECT USING (auth.uid()::text = user_id);
CREATE POLICY fin_tx_own ON financial_transactions FOR SELECT USING (auth.uid()::text = user_id);
CREATE POLICY transfers_own ON transfers FOR SELECT USING (auth.uid()::text = user_id);
CREATE POLICY pay_refs_own ON payment_references FOR SELECT USING (auth.uid()::text = user_id);
CREATE POLICY statements_own ON account_statements FOR SELECT USING (auth.uid()::text = user_id);
CREATE POLICY journal_own ON journal_entries FOR ALL USING (auth.uid()::text = user_id);
