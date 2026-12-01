import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Bot, CandlestickChart, Link2, ShieldAlert, Wallet } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { useMarket } from '../../context/MarketContext.tsx';
import { apiFetch } from '../../lib/api.ts';
import type { BotRecord, RiskLimitConfig, TradeRecord } from '../../shared/types.ts';
import { StatMetric, StatusText, Surface } from '../../components/ui/Primitives.tsx';

export function OverviewPage() {
  const { user, deriv, subscription } = useAuth();
  const { ticks, symbols } = useMarket();
  const [bots, setBots] = useState<BotRecord[]>([]);
  const [trades, setTrades] = useState<TradeRecord[]>([]);
  const [risk, setRisk] = useState<RiskLimitConfig | null>(null);

  useEffect(() => {
    Promise.all([
      apiFetch<{ bots: BotRecord[] }>('/api/bots').catch(() => ({ bots: [] })),
      apiFetch<{ trades: TradeRecord[] }>('/api/trade/history').catch(() => ({ trades: [] })),
      apiFetch<{ limits: RiskLimitConfig }>('/api/risk/limits').catch(() => ({ limits: null })),
    ]).then(([b, t, r]) => {
      setBots(b.bots);
      setTrades(t.trades);
      setRisk(r.limits);
    });
  }, []);

  const settled = trades.filter((t) => t.status === 'WON' || t.status === 'LOST' || t.status === 'SOLD');
  const netPnl = settled.reduce((s, t) => s + t.profit, 0);
  const runningBots = bots.filter((b) => b.state === 'RUNNING').length;
  const watchlistPreview = symbols.slice(0, 5);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Welcome, {user?.fullName || 'Trader'}</h1>
          <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF]">
            {subscription?.entitlements.name || 'Free'} Plan · {deriv.connected ? `Connected to ${deriv.activeLoginId} (${deriv.accountType?.toUpperCase()})` : 'Connect Deriv to activate live execution'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/app/trade"
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#00B894] hover:bg-[#00A383] px-4 py-2 text-sm font-semibold text-white dark:text-[#0B0E11]"
          >
            <CandlestickChart className="w-4 h-4" />
            Trade Terminal
          </Link>
          <Link
            to="/app/wallet"
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-white dark:bg-[#12161C] px-4 py-2 text-sm font-medium hover:border-[#00B894]"
          >
            <Wallet className="w-4 h-4" />
            Wallet
          </Link>
        </div>
      </div>

      {!deriv.connected && (
        <Surface className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-[#00B894]/40">
          <div className="flex items-start gap-3">
            <Link2 className="w-5 h-5 text-[#00B894] mt-0.5 shrink-0" />
            <div>
              <h2 className="text-sm font-semibold">Connect your Deriv Account</h2>
              <p className="text-xs text-[#6B7280] dark:text-[#9CA3AF] mt-0.5">
                Link your Deriv Real and Demo accounts via OAuth 2.0 to stream balances, place orders, and manage automated strategies.
              </p>
            </div>
          </div>
          <Link
            to="/app/connections"
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#00B894] px-4 py-2 text-xs font-semibold text-white dark:text-[#0B0E11] whitespace-nowrap"
          >
            Connect Account
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </Surface>
      )}

      {risk?.emergencyStopActive && (
        <Surface className="p-4 border-[#EF4444]/40 bg-[#EF4444]/5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-sm text-[#EF4444] font-medium">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            Emergency Stop is active. All new executions are halted until reset in Risk Controls.
          </div>
          <Link to="/app/risk" className="text-xs font-semibold text-[#EF4444] underline whitespace-nowrap">
            Manage Risk
          </Link>
        </Surface>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatMetric
          label="Active Account Balance"
          value={
            deriv.connected && deriv.balance !== undefined
              ? `${deriv.balance.toFixed(2)} ${deriv.currency || 'USD'}`
              : 'Not connected'
          }
          subValue={deriv.connected ? `${deriv.accountType?.toUpperCase()} · ${deriv.activeLoginId}` : 'Deriv OAuth pending'}
        />
        <StatMetric
          label="Realized Session P&L"
          value={`${netPnl >= 0 ? '+' : ''}$${netPnl.toFixed(2)}`}
          subValue={`${settled.length} settled trade(s)`}
          tone={netPnl > 0 ? 'positive' : netPnl < 0 ? 'negative' : 'neutral'}
        />
        <StatMetric
          label="Automated Bots"
          value={`${runningBots} / ${bots.length}`}
          subValue={`Plan cap: ${subscription?.entitlements.maxActiveBots ?? 1} active`}
        />
        <StatMetric
          label="Daily Loss Limit"
          value={risk ? `$${risk.maxDailyLoss.toFixed(2)}` : '—'}
          subValue={risk?.realAutomationEnabled ? 'Real automation unlocked' : 'Real automation locked'}
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <Surface className="lg:col-span-7 p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-semibold">Market Snapshot</h2>
            <Link to="/app/markets" className="text-xs font-semibold text-[#00B894] hover:underline">
              All Instruments
            </Link>
          </div>
          <div className="divide-y divide-[#E5E7EB] dark:divide-[#222834]">
            {watchlistPreview.map((sym) => {
              const t = ticks[sym.symbol];
              const up = (t?.changePct ?? 0) >= 0;
              return (
                <div key={sym.symbol} className="py-3 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="text-sm font-medium truncate">{sym.displayName}</div>
                    <div className="text-xs font-mono text-[#6B7280] dark:text-[#9CA3AF]">{sym.symbol}</div>
                  </div>
                  <div className="flex items-center gap-4 font-mono tabular-nums">
                    <div className="text-right">
                      <div className="text-sm font-semibold">{t ? t.quote.toFixed(sym.pip < 0.001 ? 4 : 2) : '—'}</div>
                      {t && (
                        <div className={`text-xs ${up ? 'text-[#00B894]' : 'text-[#EF4444]'}`}>
                          {up ? '+' : ''}
                          {t.changePct.toFixed(3)}%
                        </div>
                      )}
                    </div>
                    <Link
                      to={`/app/trade?symbol=${encodeURIComponent(sym.symbol)}`}
                      className="rounded-md border border-[#E5E7EB] dark:border-[#222834] px-2.5 py-1 text-xs font-sans font-medium hover:border-[#00B894]"
                    >
                      Trade
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        </Surface>

        <Surface className="lg:col-span-5 p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-semibold flex items-center gap-2">
              <Bot className="w-4 h-4 text-[#00B894]" />
              Recent Bot Activity
            </h2>
            <Link to="/app/bots" className="text-xs font-semibold text-[#00B894] hover:underline">
              Manage Bots
            </Link>
          </div>
          {bots.length === 0 ? (
            <div className="py-8 text-center text-sm text-[#6B7280] dark:text-[#9CA3AF]">
              No automated bots configured yet. Validate a strategy in the Strategy Lab first.
            </div>
          ) : (
            <div className="space-y-3">
              {bots.slice(0, 4).map((bot) => (
                <div key={bot.id} className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] p-3 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold truncate">{bot.config.name}</div>
                    <div className="text-xs font-mono text-[#6B7280] dark:text-[#9CA3AF]">
                      {bot.config.symbol} · {bot.config.accountMode.toUpperCase()} · ${bot.config.stake}
                    </div>
                  </div>
                  <StatusText status={bot.state} />
                </div>
              ))}
            </div>
          )}
        </Surface>
      </div>
    </div>
  );
}
