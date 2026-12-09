import React, { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { ThemeProvider } from './context/ThemeContext.tsx';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { MarketProvider } from './context/MarketContext.tsx';
import { captureFirstTouchAttribution } from './lib/attribution.ts';
import { PublicLayout } from './components/layout/PublicLayout.tsx';
import { AppLayout } from './components/layout/AppLayout.tsx';
import { AdminLayout } from './components/layout/AdminLayout.tsx';

import { HomePage } from './pages/public/HomePage.tsx';
import {
  ContactPage,
  FeaturesPage,
  MarketsPage,
  PricingPage,
  PublicStrategiesPage,
  StaticContentPage,
} from './pages/public/PublicPages.tsx';
import {
  AuthCallbackPage,
  AuthErrorPage,
  LoginPage,
  RegisterPage,
} from './pages/public/AuthPages.tsx';
import { LearningPage, PartnersPage } from './pages/app/PartnersAndLearningPages.tsx';

import { OverviewPage } from './pages/app/OverviewPage.tsx';
import { TradeTerminalPage } from './pages/app/TradeTerminalPage.tsx';
import { AppMarketsPage, SignalsPage, WatchlistPage } from './pages/app/MarketsAndWatchlistPages.tsx';
import { BotsPage, StrategiesPage } from './pages/app/BotsAndStrategiesPages.tsx';
import { StrategyLabPage } from './pages/app/StrategyLabPage.tsx';
import {
  AnalyticsPage,
  JournalPage,
  PortfolioPage,
  RiskControlsPage,
  TradeHistoryPage,
} from './pages/app/PortfolioAndRiskPages.tsx';
import {
  StatementsPage,
  TransactionsPage,
  WalletOperationPage,
  WalletOverviewPage,
} from './pages/app/WalletAndLedgerPages.tsx';
import {
  BillingPage,
  ConnectionsPage,
  NotificationsPage,
  SettingsPage,
  SupportPage,
} from './pages/app/WorkspaceSettingsPages.tsx';

import {
  AdminAuditPage,
  AdminBotsPage,
  AdminCommissionsPage,
  AdminConnectionsPage,
  AdminOverviewPage,
  AdminSubscriptionsPage,
  AdminSupportPage,
  AdminSystemPage,
  AdminUsersPage,
} from './pages/admin/AdminPages.tsx';

function AttributionCaptureEffect() {
  const location = useLocation();
  useEffect(() => {
    captureFirstTouchAttribution(location.search, location.pathname);
  }, [location.search, location.pathname]);
  return null;
}

function OAuthReturnCleanupEffect() {
  const location = useLocation();
  const { refreshMe, oauthRecoveryError, setOAuthRecoveryError, clearOAuthRecoveryError, startDerivOAuth } = useAuth();

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get('oauth') === 'success') {
      let active = true;
      refreshMe()
        .then((restoredUser) => {
          if (!active) return;
          if (!restoredUser) {
            setOAuthRecoveryError(
              'Deriv OAuth completed, but your QUANTIS session cookie could not be restored. Retry session sync or reconnect Deriv.'
            );
          } else {
            params.delete('oauth');
            const cleanSearch = params.toString() ? `?${params.toString()}` : '';
            const newUrl = `${location.pathname}${cleanSearch}${location.hash}`;
            window.history.replaceState({}, document.title, newUrl);
          }
        })
        .catch(() => {
          if (active) {
            setOAuthRecoveryError('Session sync failed after Deriv OAuth callback. Retry session sync or reconnect Deriv.');
          }
        });
      return () => {
        active = false;
      };
    }
  }, [location.search, location.pathname, location.hash, refreshMe, setOAuthRecoveryError]);

  if (!oauthRecoveryError) return null;

  return (
    <div
      role="alert"
      className="bg-[#EF4444]/10 border-b border-[#EF4444]/30 px-4 py-2.5 text-xs text-[#EF4444] flex flex-wrap items-center justify-between gap-3"
    >
      <span>{oauthRecoveryError}</span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => {
            refreshMe()
              .then((restored) => {
                if (!restored) {
                  setOAuthRecoveryError('Session sync could not find an active session. Please log in again.');
                }
              })
              .catch((err: unknown) => {
                setOAuthRecoveryError(err instanceof Error ? err.message : 'Session sync failed.');
              });
          }}
          className="rounded border border-[#EF4444]/40 px-2.5 py-1 font-semibold hover:bg-[#EF4444]/10 cursor-pointer"
        >
          Retry Session Sync
        </button>
        <button
          type="button"
          onClick={() => {
            clearOAuthRecoveryError();
            startDerivOAuth('/app/connections', 'connect').catch((err: unknown) => {
              setOAuthRecoveryError(err instanceof Error ? err.message : 'Authentication failed.');
            });
          }}
          className="rounded bg-[#EF4444] text-white px-2.5 py-1 font-semibold cursor-pointer"
        >
          Reconnect Deriv
        </button>
      </div>
    </div>
  );
}

function RequireAuth({ children }: { children: React.ReactElement }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FFFFFF] dark:bg-[#0B0E11] text-sm text-[#6B7280]">
        Loading QUANTIS workspace...
      </div>
    );
  }
  if (!user) {
    const dest = `${location.pathname}${location.search}`;
    return <Navigate to={`/login?next=${encodeURIComponent(dest)}`} replace />;
  }
  return children;
}

function RequireAdmin({ children }: { children: React.ReactElement }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FFFFFF] dark:bg-[#0B0E11] text-sm text-[#6B7280]">
        Verifying permissions...
      </div>
    );
  }
  if (!user) {
    const dest = `${location.pathname}${location.search}`;
    return <Navigate to={`/login?next=${encodeURIComponent(dest)}`} replace />;
  }
  if (!['SUPPORT', 'MODERATOR', 'ADMIN', 'SUPER_ADMIN'].includes(user.role)) {
    return <Navigate to="/app" replace />;
  }
  return children;
}

export function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <MarketProvider>
          <BrowserRouter>
            <AttributionCaptureEffect />
            <OAuthReturnCleanupEffect />
            <Routes>
              {/* Public Routes (16+ routes) */}
              <Route element={<PublicLayout />}>
                <Route path="/" element={<HomePage />} />
                <Route path="/features" element={<FeaturesPage />} />
                <Route path="/pricing" element={<PricingPage />} />
                <Route path="/markets" element={<MarketsPage />} />
                <Route path="/strategies" element={<PublicStrategiesPage />} />
                <Route
                  path="/about"
                  element={
                    <StaticContentPage
                      title="About QUANTIS"
                      subtitle="Precision. Intelligence. Control."
                      sections={[
                        {
                          heading: 'Our Engineering Standard',
                          body: 'QUANTIS is a multi-user quantitative trading, automation, and financial governance platform built for traders who require transparent risk rules, verified broker connectivity, and causal historical testing.',
                        },
                        {
                          heading: 'Separation of Concerns',
                          body: 'Market streaming, strategy evaluation, independent risk validation, and financial ledger tracking operate as isolated layers so no automated strategy can bypass safety limits.',
                        },
                      ]}
                    />
                  }
                />
                <Route
                  path="/documentation"
                  element={
                    <StaticContentPage
                      title="Documentation"
                      subtitle="Platform reference for Deriv connectivity, Strategy DSL, and Risk Controls."
                      sections={[
                        {
                          heading: 'Deriv OAuth 2.0 Integration',
                          body: 'Connect Demo and Real accounts cleanly using OAuth 2.0 with PKCE. Execution sockets mint single-use OTP URLs server-side without ever exposing access tokens in browser storage.',
                        },
                        {
                          heading: 'Causal Backtesting',
                          body: 'Every Strategy Lab evaluation inspects only past closed candles (`0..i`) before computing signals and splits datasets into In-Sample, Out-of-Sample, and 3-fold Walk-Forward windows.',
                        },
                      ]}
                    />
                  }
                />
                <Route
                  path="/security"
                  element={
                    <StaticContentPage
                      title="Security Architecture"
                      subtitle="Defense-in-depth protections for trader accounts, tokens, and operational governance."
                      sections={[
                        {
                          heading: 'Deriv OAuth 2.0 PKCE & Session Isolation',
                          body: 'QUANTIS delegates user sign-in exclusively to Deriv OAuth 2.0 with PKCE and OIDC token verification. Deriv credentials are encrypted at rest using AES-256-GCM with HKDF-derived keys and opaque HttpOnly Postgres-backed sessions.',
                        },
                        {
                          heading: 'Role-Based Access & Audit Logging',
                          body: 'Strict server-side ownership checks and role authorization isolate every user workspace and log sensitive actions with actor attribution.',
                        },
                      ]}
                    />
                  }
                />
                <Route
                  path="/help"
                  element={
                    <StaticContentPage
                      title="Help Center"
                      subtitle="Common operational guides for QUANTIS traders."
                      sections={[
                        {
                          heading: 'Switching Between Real & Demo Accounts',
                          body: 'Once connected in Deriv Connections, use the account selector in the workspace header bar to switch cleanly between your linked Real and Demo accounts.',
                        },
                        {
                          heading: 'Unlocking Real-Account Automation',
                          body: 'Automated bots default to blocked on Real accounts until you explicitly verify your risk parameters and enable Real Automation inside Risk Controls.',
                        },
                      ]}
                    />
                  }
                />
                <Route path="/contact" element={<ContactPage />} />
                <Route
                  path="/legal/terms"
                  element={
                    <StaticContentPage
                      title="Terms of Service"
                      subtitle="Operational terms governing use of the QUANTIS platform."
                      sections={[
                        {
                          heading: 'Platform Scope',
                          body: 'QUANTIS provides software tools for quantitative analysis, automated execution orchestration via third-party broker APIs, and wallet reporting. QUANTIS does not act as a custodian or provide individualized investment advice.',
                        },
                        {
                          heading: 'Deriv App Markup Disclosure',
                          body: 'Options contracts executed through QUANTIS may include a configured application markup fee (up to 3% of contract stake) processed directly by Deriv via app_markup_percentage. Each trade preview itemizes the exact stake, configured markup rate, estimated markup fee, and total debit before confirmation.',
                        },
                      ]}
                    />
                  }
                />
                <Route
                  path="/legal/privacy"
                  element={
                    <StaticContentPage
                      title="Privacy Policy"
                      subtitle="How QUANTIS stores and protects user data."
                      sections={[
                        {
                          heading: 'Data Handling & Deletion',
                          body: 'We store only the operational data required for authentication, broker connectivity, strategy management, and audit compliance. Users may permanently delete their account and associated records inside Account Settings.',
                        },
                      ]}
                    />
                  }
                />
                <Route
                  path="/legal/risk"
                  element={
                    <StaticContentPage
                      title="Risk Disclosure"
                      subtitle="Important financial risk notice for derivative trading and automation."
                      sections={[
                        {
                          heading: 'Capital Risk & Simulation Disclaimer',
                          body: 'Trading derivatives and synthetic indices carries high risk of capital loss. Automated strategies can experience rapid consecutive losses during volatile regimes. Historical and backtest results are strictly simulated and never guarantee future performance.',
                        },
                      ]}
                    />
                  }
                />
                <Route path="/login" element={<LoginPage />} />
                <Route path="/register" element={<RegisterPage />} />
                <Route path="/signup" element={<RegisterPage />} />
                <Route path="/auth/error" element={<AuthErrorPage />} />
                <Route path="/auth/callback" element={<AuthCallbackPage />} />
              </Route>

              {/* Authenticated Application Routes (24 routes) */}
              <Route
                path="/app"
                element={
                  <RequireAuth>
                    <AppLayout />
                  </RequireAuth>
                }
              >
                <Route index element={<OverviewPage />} />
                <Route path="trade" element={<TradeTerminalPage />} />
                <Route path="markets" element={<AppMarketsPage />} />
                <Route path="watchlist" element={<WatchlistPage />} />
                <Route path="bots" element={<BotsPage />} />
                <Route path="strategies" element={<StrategiesPage />} />
                <Route path="lab" element={<StrategyLabPage />} />
                <Route path="signals" element={<SignalsPage />} />
                <Route path="portfolio" element={<PortfolioPage />} />
                <Route path="history" element={<TradeHistoryPage />} />
                <Route path="analytics" element={<AnalyticsPage />} />
                <Route path="risk" element={<RiskControlsPage />} />
                <Route path="notifications" element={<NotificationsPage />} />
                <Route path="journal" element={<JournalPage />} />
                <Route path="wallet" element={<WalletOverviewPage />} />
                <Route path="wallet/deposit" element={<WalletOperationPage mode="DEPOSIT" />} />
                <Route path="wallet/withdraw" element={<WalletOperationPage mode="WITHDRAWAL" />} />
                <Route path="wallet/transfer" element={<WalletOperationPage mode="TRANSFER" />} />
                <Route path="transactions" element={<TransactionsPage />} />
                <Route path="statements" element={<StatementsPage />} />
                <Route path="connections" element={<ConnectionsPage />} />
                <Route path="partners" element={<PartnersPage />} />
                <Route path="learning" element={<LearningPage />} />
                <Route path="settings" element={<SettingsPage />} />
                <Route path="billing" element={<BillingPage />} />
                <Route path="support" element={<SupportPage />} />
              </Route>

              {/* Admin Console Routes (10 routes) */}
              <Route
                path="/admin"
                element={
                  <RequireAdmin>
                    <AdminLayout />
                  </RequireAdmin>
                }
              >
                <Route index element={<AdminOverviewPage />} />
                <Route path="users" element={<AdminUsersPage />} />
                <Route path="connections" element={<AdminConnectionsPage />} />
                <Route path="bots" element={<AdminBotsPage />} />
                <Route path="subscriptions" element={<AdminSubscriptionsPage />} />
                <Route path="commissions" element={<AdminCommissionsPage />} />
                <Route path="audit" element={<AdminAuditPage />} />
                <Route path="support" element={<AdminSupportPage />} />
                <Route path="system" element={<AdminSystemPage />} />
              </Route>

              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </BrowserRouter>
        </MarketProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}

export default App;
