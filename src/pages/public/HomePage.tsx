import React from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  ArrowRight,
  Bot,
  CandlestickChart,
  FlaskConical,
  Lock,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { useMarket } from '../../context/MarketContext.tsx';
import { Surface } from '../../components/ui/Primitives.tsx';

export function HomePage() {
  const { user } = useAuth();
  const { symbols, ticks, gateway, subscribeMany } = useMarket();
  const featured = symbols.slice(0, 6);
  const featuredKey = featured.map((s) => s.symbol).join(',');

  React.useEffect(() => {
    if (featured.length > 0) {
      subscribeMany(featured.map((s) => s.symbol));
    }
  }, [featuredKey, subscribeMany]);

  const focusRing =
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00B894] focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#0B0E11]';

  return (
    <div>
      {/* Hero Section */}
      <section className="border-b border-[#E5E7EB] dark:border-[#222834] bg-[#FFFFFF] dark:bg-[#0B0E11]">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 py-14 sm:py-24 grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
          <div className="lg:col-span-7 min-w-0">
            <p className="text-xs font-semibold uppercase tracking-widest text-[#00B894]">
              Quantitative Trading & Intelligence
            </p>
            <h1 className="mt-3 text-4xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-[#111827] dark:text-[#F5F7FA] leading-[1.08]">
              Precision. Intelligence. Control.
            </h1>
            <p className="mt-5 text-base sm:text-lg text-[#6B7280] dark:text-[#9CA3AF] max-w-2xl leading-relaxed">
              QUANTIS brings live Deriv market streaming, deterministic strategy backtesting, automated bot execution, independent risk enforcement, and multi-account wallet management into a single institutional workspace.
            </p>
            <div className="mt-8 flex flex-col sm:flex-row sm:items-center gap-3">
              {user ? (
                <Link
                  to="/app"
                  className={`inline-flex w-full sm:w-auto min-h-[44px] items-center justify-center gap-2 rounded-lg bg-[#00B894] hover:bg-[#00A383] px-5 py-3 text-sm font-semibold text-white dark:text-[#0B0E11] transition-colors whitespace-nowrap ${focusRing}`}
                >
                  Open Workspace
                  <ArrowRight className="w-4 h-4" />
                </Link>
              ) : (
                <Link
                  to="/register"
                  className={`inline-flex w-full sm:w-auto min-h-[44px] items-center justify-center gap-2 rounded-lg bg-[#00B894] hover:bg-[#00A383] px-5 py-3 text-sm font-semibold text-white dark:text-[#0B0E11] transition-colors whitespace-nowrap ${focusRing}`}
                >
                  Get started
                  <ArrowRight className="w-4 h-4" />
                </Link>
              )}
              <Link
                to="/markets"
                className={`inline-flex w-full sm:w-auto min-h-[44px] items-center justify-center gap-2 rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#12161C] hover:border-[#00B894] px-5 py-3 text-sm font-semibold text-[#111827] dark:text-[#F5F7FA] transition-colors whitespace-nowrap ${focusRing}`}
              >
                Explore Live Markets
              </Link>
            </div>
            {!user && (
              <>
                <p className="mt-4 text-sm text-[#6B7280] dark:text-[#9CA3AF]">
                  Already have an account?{' '}
                  <Link
                    to="/login"
                    className={`font-semibold text-[#00B894] hover:underline rounded px-1 py-1 ${focusRing}`}
                  >
                    Log in
                  </Link>
                </p>
                <p className="mt-2 text-xs text-[#6B7280] dark:text-[#9CA3AF]">
                  Trading accounts and settlement are provided by Deriv. Derivatives trading involves substantial risk of loss.
                </p>
              </>
            )}
          </div>

          <div className="lg:col-span-5 min-w-0">
            <Surface className="p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#E5E7EB] dark:border-[#222834]">
                <div className="flex items-center gap-2 text-sm font-semibold min-w-0">
                  <Activity className="w-4 h-4 text-[#00B894] shrink-0" />
                  <span className="truncate">Deriv Market Stream</span>
                </div>
                <span className="text-xs font-mono text-[#6B7280] dark:text-[#9CA3AF] shrink-0">
                  {gateway.state}
                </span>
              </div>

              <div className="divide-y divide-[#E5E7EB] dark:divide-[#222834]">
                {featured.map((item) => {
                  const tick = ticks[item.symbol];
                  const up = (tick?.changePct ?? 0) >= 0;
                  return (
                    <div key={item.symbol} className="py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-[#111827] dark:text-[#F5F7FA] truncate">
                          {item.displayName}
                        </div>
                        <div className="text-xs font-mono text-[#6B7280] dark:text-[#9CA3AF] truncate">
                          {item.symbol} · {item.marketDisplayName}
                        </div>
                      </div>
                      <div className="text-right font-mono tabular-nums shrink-0">
                        <div className="text-sm font-semibold text-[#111827] dark:text-[#F5F7FA]">
                          {tick ? tick.quote.toFixed(item.pip < 0.001 ? 4 : 2) : 'Awaiting tick'}
                        </div>
                        {tick && (
                          <div className={`text-xs ${up ? 'text-[#00B894]' : 'text-[#EF4444]'}`}>
                            {up ? '+' : ''}
                            {tick.changePct.toFixed(3)}%
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="pt-3 border-t border-[#E5E7EB] dark:border-[#222834] flex flex-wrap items-center justify-between gap-2 text-xs text-[#6B7280] dark:text-[#9CA3AF]">
                <span>Real-time WebSocket feed</span>
                <Link to="/markets" className={`text-[#00B894] font-semibold hover:underline rounded px-1 py-0.5 ${focusRing}`}>
                  View all instruments
                </Link>
              </div>
            </Surface>
          </div>
        </div>
      </section>

      {/* Core Capabilities */}
      <section className="py-16 sm:py-20 bg-[#F7F8FA] dark:bg-[#0E1217]">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <div className="max-w-2xl">
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight">
              Built for disciplined market execution
            </h2>
            <p className="mt-3 text-sm sm:text-base text-[#6B7280] dark:text-[#9CA3AF]">
              Every layer separates strategy research, independent risk governance, and broker execution so traders keep clear control over demo and real capital.
            </p>
          </div>

          <div className="mt-10 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {[
              {
                Icon: CandlestickChart,
                title: 'Trading Terminal',
                body: 'Interactive candlesticks, multi-timeframe technical indicators (SMA, EMA, RSI, MACD, Bollinger, ATR, Stochastic, VWAP), and instant Demo/Real order execution.',
              },
              {
                Icon: FlaskConical,
                title: 'Causal Strategy Lab',
                body: 'Nine declarative templates plus custom rule builders tested bar-by-bar with zero look-ahead bias, in-sample/out-of-sample splits, and walk-forward folds.',
              },
              {
                Icon: Bot,
                title: 'Durable Bot Workers',
                body: 'Server-side strategy workers with deterministic state transitions, idempotency protection, automatic disconnection handling, and session trade caps.',
              },
              {
                Icon: ShieldCheck,
                title: 'Independent Risk Engine',
                body: 'Fail-closed enforcement for stake caps, daily loss, drawdown, exposure, consecutive losses, UTC trading windows, and global Emergency Stop. Martingale escalation is blocked.',
              },
              {
                Icon: Wallet,
                title: 'Financial & Wallet Ledger',
                body: 'Real-time Demo and Real Deriv account visibility, country-eligible payment rails, Deriv Cashier integration, idempotent transaction logs, and CSV statements.',
              },
              {
                Icon: Lock,
                title: 'Security & Auditability',
                body: 'OAuth 2.0 PKCE Deriv integration, encrypted server-side credential storage, TOTP MFA, strict RBAC permissions, and immutable audit logs.',
              },
            ].map(({ Icon, title, body }) => (
              <Surface key={title} className="p-6">
                <Icon className="w-5 h-5 text-[#00B894]" />
                <h3 className="mt-4 text-base font-semibold">{title}</h3>
                <p className="mt-2 text-sm text-[#6B7280] dark:text-[#9CA3AF] leading-relaxed">{body}</p>
              </Surface>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
