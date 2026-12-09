import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Lock, Search, ShieldAlert } from 'lucide-react';
import { useMarket } from '../../context/MarketContext.tsx';
import { apiFetch } from '../../lib/api.ts';
import type { PlanEntitlements } from '../../shared/types.ts';
import { FieldInput, PrimaryButton, Surface } from '../../components/ui/Primitives.tsx';

export function FeaturesPage() {
  const sections = [
    {
      title: 'Unified Multi-Account Deriv Integration',
      detail: 'Connect via official Deriv OAuth 2.0 PKCE. Discover and switch cleanly between Real and Demo accounts with transparent currency, balance, and connection health.',
    },
    {
      title: 'Professional Market Charting & Analysis',
      detail: 'Powered by Lightweight Charts with real-time WebSocket ticks, multi-timeframe candles, and toggleable SMA, EMA, RSI, MACD, Bollinger Bands, ATR, Stochastic, and VWAP.',
    },
    {
      title: 'Deterministic Strategy Lab & Backtester',
      detail: 'Evaluate strategies strictly causally across historical Deriv candles with in-sample/out-of-sample separation and 3-fold walk-forward validation. All simulations are explicitly labeled.',
    },
    {
      title: 'Independent Risk Management Gate',
      detail: 'No automated or manual order bypasses QUANTIS Risk Controls. Includes emergency kill-switch, real-account automation lock, daily loss caps, drawdown thresholds, and zero-martingale policy.',
    },
    {
      title: 'Financial Ledger & Statements',
      detail: 'Track deposits, withdrawals, transfers, and trade settlements with decimal-safe accounting, idempotency protection, country-appropriate rails, and CSV export.',
    },
    {
      title: 'AI Quantitative Assistant',
      detail: 'Server-side Gemini quantitative assistant grounded directly in your live portfolio, risk constraints, and strategy parameters.',
    },
  ];

  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-6 py-14">
      <div className="max-w-2xl">
        <h1 className="text-3xl sm:text-4xl font-bold tracking-tight">Platform Architecture & Features</h1>
        <p className="mt-3 text-[#6B7280] dark:text-[#9CA3AF]">
          Engineered for reliability, risk clarity, and quantitative discipline across every market session.
        </p>
      </div>
      <div className="mt-10 grid grid-cols-1 md:grid-cols-2 gap-6">
        {sections.map((s) => (
          <Surface key={s.title} className="p-6">
            <h2 className="text-lg font-semibold">{s.title}</h2>
            <p className="mt-2 text-sm text-[#6B7280] dark:text-[#9CA3AF] leading-relaxed">{s.detail}</p>
          </Surface>
        ))}
      </div>
    </div>
  );
}

export function MarketsPage() {
  const { symbols, ticks, gateway, subscribeMany } = useMarket();
  const [query, setQuery] = useState('');
  const [marketFilter, setMarketFilter] = useState('ALL');

  const markets = Array.from(new Set(symbols.map((s) => s.marketDisplayName)));
  const filtered = symbols.filter((s) => {
    const matchesMarket = marketFilter === 'ALL' || s.marketDisplayName === marketFilter;
    const q = query.trim().toLowerCase();
    const matchesQ = !q || s.symbol.toLowerCase().includes(q) || s.displayName.toLowerCase().includes(q);
    return matchesMarket && matchesQ;
  });

  const visibleStreamKey = filtered
    .slice(0, 22)
    .map((s) => s.symbol)
    .join(',');

  useEffect(() => {
    if (visibleStreamKey) {
      subscribeMany(visibleStreamKey.split(','));
    }
  }, [visibleStreamKey, subscribeMany]);

  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-6 py-14 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Live Deriv Markets</h1>
          <p className="mt-2 text-sm text-[#6B7280] dark:text-[#9CA3AF]">
            Feed status: <span className="font-mono font-semibold">{gateway.state}</span> · {symbols.length} tracked instruments
          </p>
        </div>
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 w-full sm:w-auto">
          <div className="relative w-full sm:w-56">
            <Search className="w-4 h-4 text-[#6B7280] absolute left-3 top-3" />
            <FieldInput
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter symbol..."
              aria-label="Filter symbol"
              className="pl-9 w-full min-h-[44px]"
            />
          </div>
          <select
            value={marketFilter}
            onChange={(e) => setMarketFilter(e.target.value)}
            aria-label="Filter by asset class"
            className="w-full sm:w-auto min-h-[44px] rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-white dark:bg-[#12161C] px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00B894]"
          >
            <option value="ALL">All Asset Classes</option>
            {markets.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        </div>
      </div>

      <Surface className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-[#E5E7EB] dark:border-[#222834] text-xs uppercase text-[#6B7280] dark:text-[#9CA3AF]">
            <tr>
              <th className="px-4 py-3">Instrument</th>
              <th className="px-4 py-3">Category</th>
              <th className="px-4 py-3 text-right">Last Quote</th>
              <th className="px-4 py-3 text-right">Change</th>
              <th className="px-4 py-3 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E5E7EB] dark:divide-[#222834]">
            {filtered.map((s) => {
              const tick = ticks[s.symbol];
              const up = (tick?.changePct ?? 0) >= 0;
              return (
                <tr key={s.symbol} className="hover:bg-[#F7F8FA] dark:hover:bg-[#171C24]">
                  <td className="px-4 py-3">
                    <div className="font-semibold">{s.displayName}</div>
                    <div className="text-xs font-mono text-[#6B7280] dark:text-[#9CA3AF]">{s.symbol}</div>
                  </td>
                  <td className="px-4 py-3 text-[#6B7280] dark:text-[#9CA3AF]">{s.marketDisplayName}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold">
                    {tick ? tick.quote.toFixed(s.pip < 0.001 ? 4 : 2) : '—'}
                  </td>
                  <td className={`px-4 py-3 text-right font-mono tabular-nums ${up ? 'text-[#00B894]' : 'text-[#EF4444]'}`}>
                    {tick ? `${up ? '+' : ''}${tick.changePct.toFixed(3)}%` : '—'}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <Link to={`/app/trade?symbol=${encodeURIComponent(s.symbol)}`} className="text-[#00B894] font-semibold hover:underline">
                      Open Chart
                    </Link>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Surface>
    </div>
  );
}

export function PublicStrategiesPage() {
  const [templates, setTemplates] = useState<Array<{ key: string; name: string; category: string; description: string }>>([]);

  useEffect(() => {
    apiFetch<{ templates: Array<{ key: string; name: string; category: string; description: string }> }>('/api/strategies/templates')
      .then((res) => setTemplates(res.templates))
      .catch(() => {});
  }, []);

  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-6 py-14 space-y-8">
      <div className="max-w-2xl">
        <h1 className="text-3xl font-bold tracking-tight">Quantitative Strategy Library</h1>
        <p className="mt-2 text-sm text-[#6B7280] dark:text-[#9CA3AF]">
          Nine built-in declarative rule models evaluated strictly causally in the Strategy Lab before any automated bot deployment.
        </p>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {templates.map((tpl) => (
          <Surface key={tpl.key} className="p-6 flex flex-col justify-between">
            <div>
              <div className="text-xs font-semibold uppercase tracking-wider text-[#00B894]">{tpl.category}</div>
              <h2 className="mt-2 text-lg font-semibold">{tpl.name}</h2>
              <p className="mt-2 text-sm text-[#6B7280] dark:text-[#9CA3AF]">{tpl.description}</p>
            </div>
            <Link to="/app/lab" className="mt-5 inline-flex text-sm font-semibold text-[#00B894] hover:underline">
              Test in Strategy Lab
            </Link>
          </Surface>
        ))}
      </div>
    </div>
  );
}

export function PricingPage() {
  const [plans, setPlans] = useState<PlanEntitlements[]>([]);
  const [stripeConfigured, setStripeConfigured] = useState(false);

  useEffect(() => {
    apiFetch<{ plans: PlanEntitlements[]; stripeConfigured: boolean }>('/api/billing/plans')
      .then((res) => {
        setPlans(res.plans);
        setStripeConfigured(res.stripeConfigured);
      })
      .catch(() => {});
  }, []);

  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-6 py-14 space-y-8">
      <div className="max-w-2xl">
        <h1 className="text-3xl font-bold tracking-tight">Subscription Tiers & Capacity</h1>
        <p className="mt-2 text-sm text-[#6B7280] dark:text-[#9CA3AF]">
          Transparent server-enforced resource limits for active automated bots, historical backtest depth, and AI intelligence quotas.
        </p>
        {!stripeConfigured && (
          <div className="mt-4 rounded-lg border border-[#F59E0B]/35 bg-[#F59E0B]/10 p-3 text-xs text-[#D97706] dark:text-[#F59E0B]">
            Free tier is active immediately on registration. Paid subscription billing requires external payment gateway configuration (`STRIPE_SECRET_KEY`).
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {plans.map((p) => (
          <Surface key={p.planId} className="p-6 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-bold">{p.name}</h2>
                <span className="font-mono font-semibold text-sm">
                  {p.priceMonthlyUsd === 0 ? '$0 / mo' : 'Configured via Billing'}
                </span>
              </div>
              <p className="mt-2 text-xs text-[#6B7280] dark:text-[#9CA3AF]">{p.targetAudience}</p>
              <ul className="mt-5 space-y-2 text-sm">
                <li className="flex items-center gap-2"><CheckCircle2 className="w-4 h-4 text-[#00B894]" />Up to {p.maxActiveBots} active bots</li>
                <li className="flex items-center gap-2"><CheckCircle2 className="w-4 h-4 text-[#00B894]" />{p.historicalBacktestBars.toLocaleString()} historical backtest bars</li>
                <li className="flex items-center gap-2"><CheckCircle2 className="w-4 h-4 text-[#00B894]" />{p.aiDailyQuota} AI queries / day</li>
                <li className="flex items-center gap-2"><CheckCircle2 className="w-4 h-4 text-[#00B894]" />{p.maxDerivConnections} Deriv connection(s)</li>
              </ul>
            </div>
            <Link
              to="/register"
              className="mt-6 inline-flex w-full min-h-[44px] items-center justify-center text-center rounded-lg bg-[#00B894] hover:bg-[#00A383] px-4 py-2.5 text-sm font-semibold text-white dark:text-[#0B0E11] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00B894] focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#12161C]"
            >
              Start with {p.name}
            </Link>
          </Surface>
        ))}
      </div>
    </div>
  );
}

export function StaticContentPage({
  title,
  subtitle,
  sections,
}: {
  title: string;
  subtitle: string;
  sections: Array<{ heading: string; body: string }>;
}) {
  return (
    <div className="mx-auto max-w-4xl px-4 sm:px-6 py-14 space-y-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">{title}</h1>
        <p className="mt-2 text-sm text-[#6B7280] dark:text-[#9CA3AF]">{subtitle}</p>
      </div>
      <div className="space-y-6">
        {sections.map((sec) => (
          <Surface key={sec.heading} className="p-6">
            <h2 className="text-lg font-semibold flex items-center gap-2">
              {title.includes('Security') && <Lock className="w-4 h-4 text-[#00B894]" />}
              {title.includes('Risk') && <ShieldAlert className="w-4 h-4 text-[#F59E0B]" />}
              {sec.heading}
            </h2>
            <p className="mt-2 text-sm text-[#6B7280] dark:text-[#9CA3AF] leading-relaxed">{sec.body}</p>
          </Surface>
        ))}
      </div>
    </div>
  );
}

export function ContactPage() {
  const [sent, setSent] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (name && email && message) setSent(true);
  };

  return (
    <div className="mx-auto max-w-2xl px-4 sm:px-6 py-14">
      <Surface className="p-6 sm:p-8">
        <h1 className="text-2xl font-bold">Contact QUANTIS</h1>
        <p className="mt-2 text-sm text-[#6B7280] dark:text-[#9CA3AF]">
          For institutional inquiries, security disclosures, or account assistance, sign in to submit an audited support ticket or send an inquiry below.
        </p>
        {sent ? (
          <div className="mt-6 rounded-lg border border-[#00B894]/30 bg-[#00B894]/10 p-4 text-sm text-[#008A6E] dark:text-[#16C784]">
            Inquiry recorded locally. Registered users should submit requests inside the Support portal for full ticket tracking.
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div>
              <label className="block text-xs font-medium mb-1.5">Full Name</label>
              <FieldInput value={name} onChange={(e) => setName(e.target.value)} required />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1.5">Email</label>
              <FieldInput type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1.5">Message</label>
              <textarea
                rows={4}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                required
                className="w-full rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-white dark:bg-[#0B0E11] px-3 py-2 text-sm focus:outline-none focus:border-[#00B894]"
              />
            </div>
            <PrimaryButton type="submit" className="min-h-[44px]">Send Inquiry</PrimaryButton>
          </form>
        )}
      </Surface>
    </div>
  );
}
