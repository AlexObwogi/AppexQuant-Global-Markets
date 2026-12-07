import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Bot,
  CandlestickChart,
  CheckCircle2,
  Circle,
  Link2,
  Newspaper,
  ShieldAlert,
  SlidersHorizontal,
  Wallet,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { useMarket } from '../../context/MarketContext.tsx';
import { apiFetch } from '../../lib/api.ts';
import type { BotRecord, RiskLimitConfig, SmartScanResult, TradeRecord } from '../../shared/types.ts';
import { StatMetric, StatusText, Surface } from '../../components/ui/Primitives.tsx';

interface DailyBriefing {
  generatedAt: string;
  feedState: string;
  stale: boolean;
  watchlistCount: number;
  regimeSummary: string;
  sessionSummary: {
    tradesToday: number;
    netPnlToday: number;
    runningBots: number;
    totalBots: number;
  };
  highlights: SmartScanResult[];
}

const ONBOARDING_STEPS = [
  { id: 'profile', label: 'Create QUANTIS workspace account', to: '/app/settings' },
  { id: 'risk', label: 'Verify Risk Controls & daily loss limit', to: '/app/risk' },
  { id: 'connect', label: 'Connect Existing or New Deriv Account', to: '/app/connections' },
  { id: 'markets', label: 'Inspect live Deriv market streams', to: '/app/markets' },
  { id: 'watchlist', label: 'Organize watchlists & price/RSI alerts', to: '/app/watchlist' },
  { id: 'signals', label: 'Evaluate technical signals lifecycle', to: '/app/signals' },
  { id: 'lab', label: 'Run a causal Strategy Lab backtest', to: '/app/lab' },
  { id: 'bot', label: 'Configure a Paper or Demo Bot worker', to: '/app/bots' },
  { id: 'journal', label: 'Log a trading journal observation', to: '/app/journal' },
  { id: 'learning', label: 'Calibrate stake sizing in Learning Centre', to: '/app/learning' },
];

const DEFAULT_WIDGETS = ['briefing', 'onboarding', 'snapshot', 'bots'];

export function OverviewPage() {
  const { user, deriv, balanceFeedStatus, balanceAsOf, subscription, preferences, refreshMe } = useAuth();
  const { ticks, symbols, subscribeMany } = useMarket();
  const [bots, setBots] = useState<BotRecord[]>([]);
  const [trades, setTrades] = useState<TradeRecord[]>([]);
  const [risk, setRisk] = useState<RiskLimitConfig | null>(null);
  const [briefing, setBriefing] = useState<DailyBriefing | null>(null);
  const [showWidgetConfig, setShowWidgetConfig] = useState(false);

  useEffect(() => {
    Promise.all([
      apiFetch<{ bots: BotRecord[] }>('/api/bots').catch(() => ({ bots: [] })),
      apiFetch<{ trades: TradeRecord[] }>('/api/trade/history').catch(() => ({ trades: [] })),
      apiFetch<{ limits: RiskLimitConfig }>('/api/risk/limits').catch(() => ({ limits: null })),
      apiFetch<{ briefing: DailyBriefing | null }>('/api/intelligence/briefing').catch(() => ({ briefing: null })),
    ]).then(([b, t, r, br]) => {
      setBots(b.bots);
      setTrades(t.trades);
      setRisk(r.limits);
      setBriefing(br.briefing);
    });
  }, []);

  const enabledWidgets =
    preferences?.dashboardWidgets && preferences.dashboardWidgets.length > 0
      ? preferences.dashboardWidgets
      : DEFAULT_WIDGETS;

  const completedSteps = new Set<string>(preferences?.onboardingCompletedSteps || ['profile']);
  if (deriv.connected) completedSteps.add('connect');
  if (bots.length > 0) completedSteps.add('bot');
  if (risk) completedSteps.add('risk');

  const toggleWidget = async (key: string) => {
    const next = enabledWidgets.includes(key)
      ? enabledWidgets.filter((w) => w !== key)
      : [...enabledWidgets, key];
    await apiFetch('/api/auth/preferences', {
      method: 'PATCH',
      body: JSON.stringify({ dashboardWidgets: next.length > 0 ? next : ['snapshot'] }),
    }).catch(() => {});
    await refreshMe();
  };

  const toggleOnboardingStep = async (stepId: string) => {
    const current = Array.from(completedSteps);
    const next = current.includes(stepId) ? current.filter((s) => s !== stepId) : [...current, stepId];
    await apiFetch('/api/auth/preferences', {
      method: 'PATCH',
      body: JSON.stringify({ onboardingCompletedSteps: next }),
    }).catch(() => {});
    await refreshMe();
  };

  const dismissOnboarding = async () => {
    await apiFetch('/api/auth/preferences', {
      method: 'PATCH',
      body: JSON.stringify({ onboardingDismissed: true }),
    }).catch(() => {});
    await refreshMe();
  };

  const settled = trades.filter((t) => t.status === 'WON' || t.status === 'LOST' || t.status === 'SOLD');
  const netPnl = settled.reduce((s, t) => s + t.profit, 0);
  const runningBots = bots.filter((b) => b.state === 'RUNNING').length;
  const watchlistPreview = symbols.slice(0, 5);
  const previewKey = watchlistPreview.map((s) => s.symbol).join(',');

  useEffect(() => {
    if (previewKey) {
      subscribeMany(previewKey.split(','));
    }
  }, [previewKey, subscribeMany]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">
            {deriv.activeLoginId ? `Account ${deriv.activeLoginId}` : user?.fullName || 'QUANTIS Workspace'}
          </h1>
          <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF]">
            {subscription?.entitlements.name || 'Free'} Plan ·{' '}
            {deriv.connected
              ? `Connected to ${deriv.activeLoginId} (${deriv.accountType ? deriv.accountType.toUpperCase() : 'UNKNOWN'}) · Balance Feed: ${balanceFeedStatus}`
              : 'Connect Deriv to activate live execution'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowWidgetConfig((s) => !s)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-white dark:bg-[#12161C] px-3 py-2 text-xs font-medium hover:border-[#00B894] cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            Customize View
          </button>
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

      {showWidgetConfig && (
        <Surface className="p-4 flex flex-wrap items-center gap-4 text-xs">
          <span className="font-semibold">Visible Overview Widgets:</span>
          {[
            { id: 'briefing', label: 'Daily Market Briefing' },
            { id: 'onboarding', label: 'Guided Checklist' },
            { id: 'snapshot', label: 'Market Snapshot' },
            { id: 'bots', label: 'Bot Activity' },
          ].map((w) => (
            <label key={w.id} className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={enabledWidgets.includes(w.id)}
                onChange={() => toggleWidget(w.id)}
                className="accent-[#00B894]"
              />
              <span>{w.label}</span>
            </label>
          ))}
        </Surface>
      )}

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
            deriv.connected
              ? deriv.balance !== null && deriv.balance !== undefined
                ? `${deriv.balance.toFixed(2)} ${deriv.currency || ''}`
                : 'Unavailable'
              : 'Not connected'
          }
          subValue={
            deriv.connected
              ? `${deriv.accountType ? deriv.accountType.toUpperCase() : 'UNKNOWN'} · ${deriv.activeLoginId} · ${balanceFeedStatus}${balanceAsOf ? ` (${new Date(balanceAsOf).toLocaleTimeString()})` : ''}`
              : 'Deriv OAuth pending'
          }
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

      {enabledWidgets.includes('briefing') && briefing && (
        <Surface className="p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold flex items-center gap-2">
              <Newspaper className="w-4 h-4 text-[#00B894]" />
              Daily Quantitative Briefing
            </h2>
            <span className="text-xs font-mono text-[#6B7280]">
              Feed: {briefing.feedState} · {new Date(briefing.generatedAt).toLocaleTimeString()}
            </span>
          </div>
          <p className="text-xs text-[#6B7280] dark:text-[#9CA3AF]">{briefing.regimeSummary}</p>
          {briefing.highlights.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
              {briefing.highlights.map((h) => (
                <Link
                  key={h.symbol}
                  to={`/app/trade?symbol=${encodeURIComponent(h.symbol)}`}
                  className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] p-3 hover:border-[#00B894] transition-colors"
                >
                  <div className="flex items-center justify-between text-xs font-mono">
                    <span className="font-bold">{h.symbol}</span>
                    <span
                      className={
                        h.classification === 'Bullish'
                          ? 'text-[#00B894] font-semibold'
                          : h.classification === 'Bearish'
                            ? 'text-[#EF4444] font-semibold'
                            : 'text-[#6B7280]'
                      }
                    >
                      {h.classification}
                    </span>
                  </div>
                  <div className="mt-1 text-xs font-mono tabular-nums text-[#6B7280]">
                    Spot: {h.quote ?? '—'} · RSI: {h.indicators.rsi14 ?? '—'}
                  </div>
                </Link>
              ))}
            </div>
          )}
        </Surface>
      )}

      {enabledWidgets.includes('onboarding') && !preferences?.onboardingDismissed && (
        <Surface className="p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold">Workspace Onboarding Checklist</h2>
              <p className="text-xs text-[#6B7280]">
                {completedSteps.size} of {ONBOARDING_STEPS.length} milestones completed
              </p>
            </div>
            <button
              type="button"
              onClick={dismissOnboarding}
              className="text-xs text-[#6B7280] hover:text-[#111827] dark:hover:text-[#F5F7FA] cursor-pointer"
            >
              Skip / Dismiss
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {ONBOARDING_STEPS.map((step) => {
              const done = completedSteps.has(step.id);
              return (
                <div
                  key={step.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-[#E5E7EB] dark:border-[#222834] px-3 py-2 text-xs"
                >
                  <button
                    type="button"
                    onClick={() => toggleOnboardingStep(step.id)}
                    className="flex items-center gap-2 text-left cursor-pointer"
                  >
                    {done ? (
                      <CheckCircle2 className="w-4 h-4 text-[#00B894] shrink-0" />
                    ) : (
                      <Circle className="w-4 h-4 text-[#6B7280] shrink-0" />
                    )}
                    <span className={done ? 'line-through text-[#6B7280]' : 'font-medium'}>{step.label}</span>
                  </button>
                  <Link to={step.to} className="text-[#00B894] font-semibold hover:underline shrink-0">
                    Open
                  </Link>
                </div>
              );
            })}
          </div>
        </Surface>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {enabledWidgets.includes('snapshot') && (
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
        )}

        {enabledWidgets.includes('bots') && (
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
                        {bot.config.symbol} · {bot.config.paperMode ? 'PAPER' : bot.config.accountMode.toUpperCase()} · ${bot.config.stake}
                      </div>
                    </div>
                    <StatusText status={bot.state} />
                  </div>
                ))}
              </div>
            )}
          </Surface>
        )}
      </div>
    </div>
  );
}
