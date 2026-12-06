import React, { useEffect, useState } from 'react';
import { ShieldAlert, Sparkles } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { apiFetch } from '../../lib/api.ts';
import type { JournalEntryRecord, RiskEventRecord, RiskLimitConfig, TradeRecord } from '../../shared/types.ts';
import {
  DangerButton,
  FieldInput,
  PrimaryButton,
  SecondaryButton,
  StatMetric,
  StatusText,
  Surface,
} from '../../components/ui/Primitives.tsx';

export function PortfolioPage() {
  const { deriv } = useAuth();
  const [trades, setTrades] = useState<TradeRecord[]>([]);

  useEffect(() => {
    apiFetch<{ trades: TradeRecord[] }>('/api/trade/history')
      .then((res) => setTrades(res.trades))
      .catch(() => {});
  }, []);

  const open = trades.filter((t) => t.status === 'OPEN');
  const openStake = open.reduce((s, t) => s + t.stake, 0);

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Portfolio & Account Exposure</h1>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatMetric
          label="Connected Deriv Equity"
          value={
            deriv.connected
              ? deriv.balance !== null && deriv.balance !== undefined
                ? `${deriv.balance.toFixed(2)} ${deriv.currency || ''}`
                : 'Unavailable'
              : 'Not connected'
          }
          subValue={deriv.connected ? `${deriv.accounts.length} account(s) linked` : 'Connect Deriv first'}
        />
        <StatMetric
          label="Open Contract Exposure"
          value={`$${openStake.toFixed(2)}`}
          subValue={`${open.length} open contract(s)`}
        />
        <StatMetric label="Total Recorded Trades" value={String(trades.length)} />
      </div>

      <Surface className="p-5">
        <h2 className="text-base font-semibold mb-3">Linked Deriv Accounts</h2>
        {deriv.accounts.length === 0 ? (
          <p className="text-sm text-[#6B7280]">No Deriv accounts connected.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[#E5E7EB] dark:border-[#222834] text-xs uppercase text-[#6B7280]">
                <tr>
                  <th className="py-2 pr-4">Account ID</th>
                  <th className="py-2 pr-4">Type</th>
                  <th className="py-2 pr-4">Currency</th>
                  <th className="py-2 pr-4 text-right">Balance</th>
                  <th className="py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E7EB] dark:divide-[#222834]">
                {deriv.accounts.map((acc) => (
                  <tr key={acc.loginId}>
                    <td className="py-2.5 pr-4 font-mono font-semibold">{acc.loginId}</td>
                    <td className="py-2.5 pr-4 uppercase font-semibold text-xs">{acc.accountType || 'Unavailable'}</td>
                    <td className="py-2.5 pr-4 font-mono">{acc.currency || 'Unavailable'}</td>
                    <td className="py-2.5 pr-4 text-right font-mono tabular-nums font-semibold">
                      {acc.balance !== null && acc.balance !== undefined ? acc.balance.toFixed(2) : 'Unavailable'}
                    </td>
                    <td className="py-2.5"><StatusText status={acc.isActive ? 'ACTIVE' : acc.status || 'UNKNOWN'} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Surface>
    </div>
  );
}

export function TradeHistoryPage() {
  const [trades, setTrades] = useState<TradeRecord[]>([]);
  const [filterMode, setFilterMode] = useState<'ALL' | 'demo' | 'real'>('ALL');

  useEffect(() => {
    apiFetch<{ trades: TradeRecord[] }>('/api/trade/history')
      .then((res) => setTrades(res.trades))
      .catch(() => {});
  }, []);

  const visible = trades.filter((t) => filterMode === 'ALL' || t.accountMode === filterMode);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-bold">Trade History</h1>
        <select
          value={filterMode}
          onChange={(e) => setFilterMode(e.target.value as 'ALL' | 'demo' | 'real')}
          className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-white dark:bg-[#12161C] px-3 py-2 text-sm"
        >
          <option value="ALL">All Accounts</option>
          <option value="real">Real Only</option>
          <option value="demo">Demo Only</option>
        </select>
      </div>

      <Surface className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-[#E5E7EB] dark:border-[#222834] text-xs uppercase text-[#6B7280]">
            <tr>
              <th className="px-4 py-3">Date</th>
              <th className="px-4 py-3">Symbol</th>
              <th className="px-4 py-3">Side</th>
              <th className="px-4 py-3">Source</th>
              <th className="px-4 py-3">Account</th>
              <th className="px-4 py-3 text-right">Stake</th>
              <th className="px-4 py-3 text-right">Profit</th>
              <th className="px-4 py-3">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E5E7EB] dark:divide-[#222834]">
            {visible.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-[#6B7280]">No trades recorded.</td>
              </tr>
            ) : (
              visible.map((t) => (
                <tr key={t.id}>
                  <td className="px-4 py-3 text-xs font-mono text-[#6B7280]">{new Date(t.openedAt).toLocaleString()}</td>
                  <td className="px-4 py-3 font-mono font-semibold">{t.symbol}</td>
                  <td className="px-4 py-3 font-mono">{t.contractType}</td>
                  <td className="px-4 py-3 text-xs">{t.executionSource}</td>
                  <td className="px-4 py-3 font-mono text-xs">{t.accountLoginId} ({t.accountMode.toUpperCase()})</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">
                    {t.stake.toFixed(2)} {t.currency || ''}
                  </td>
                  <td className={`px-4 py-3 text-right font-mono tabular-nums ${t.profit >= 0 ? 'text-[#00B894]' : 'text-[#EF4444]'}`}>
                    {t.profit >= 0 ? '+' : ''}{t.profit.toFixed(2)} {t.currency || ''}
                  </td>
                  <td className="px-4 py-3"><StatusText status={t.status} /></td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </Surface>
    </div>
  );
}

export function AnalyticsPage() {
  const [stats, setStats] = useState<{
    totalTrades: number;
    settledTrades: number;
    winRatePct: number;
    netPnl: number;
    profitFactor: number;
    bySymbol: Record<string, { trades: number; netPnl: number; wins: number }>;
  } | null>(null);

  useEffect(() => {
    apiFetch<typeof stats>('/api/trade/analytics').then(setStats).catch(() => {});
  }, []);

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Performance Analytics</h1>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatMetric label="Total Trades" value={String(stats?.totalTrades ?? 0)} />
        <StatMetric label="Win Rate" value={`${stats?.winRatePct ?? 0}%`} />
        <StatMetric
          label="Net Realized P&L"
          value={`$${(stats?.netPnl ?? 0).toFixed(2)}`}
          tone={(stats?.netPnl ?? 0) >= 0 ? 'positive' : 'negative'}
        />
        <StatMetric label="Profit Factor" value={String(stats?.profitFactor ?? 0)} />
      </div>

      <Surface className="p-5">
        <h2 className="text-base font-semibold mb-3">Performance by Instrument</h2>
        {!stats || Object.keys(stats.bySymbol).length === 0 ? (
          <p className="text-sm text-[#6B7280]">No settled trades yet.</p>
        ) : (
          <div className="space-y-2 text-sm font-mono">
            {Object.entries(stats.bySymbol).map(([sym, row]) => (
              <div key={sym} className="flex items-center justify-between border-b border-[#E5E7EB] dark:border-[#222834] pb-2">
                <span className="font-semibold">{sym}</span>
                <span>{row.trades} trades ({row.wins} wins)</span>
                <span className={row.netPnl >= 0 ? 'text-[#00B894]' : 'text-[#EF4444]'}>
                  {row.netPnl >= 0 ? '+' : ''}${row.netPnl.toFixed(2)}
                </span>
              </div>
            ))}
          </div>
        )}
      </Surface>
    </div>
  );
}

export function RiskControlsPage() {
  const [limits, setLimits] = useState<RiskLimitConfig | null>(null);
  const [events, setEvents] = useState<RiskEventRecord[]>([]);
  const [notice, setNotice] = useState('');

  const load = async () => {
    const [lRes, eRes] = await Promise.all([
      apiFetch<{ limits: RiskLimitConfig }>('/api/risk/limits'),
      apiFetch<{ events: RiskEventRecord[] }>('/api/risk/events'),
    ]);
    setLimits(lRes.limits);
    setEvents(eRes.events);
  };

  useEffect(() => {
    load().catch(() => {});
  }, []);

  const saveLimits = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!limits) return;
    const res = await apiFetch<{ limits: RiskLimitConfig }>('/api/risk/limits', {
      method: 'PUT',
      body: JSON.stringify(limits),
    });
    setLimits(res.limits);
    setNotice('Risk limits saved and enforced immediately.');
  };

  const triggerStop = async () => {
    const res = await apiFetch<{ limits: RiskLimitConfig }>('/api/risk/emergency-stop', {
      method: 'POST',
      body: JSON.stringify({ reason: 'User triggered Emergency Stop from Risk Controls.' }),
    });
    setLimits(res.limits);
    await load();
  };

  const resetStop = async () => {
    const res = await apiFetch<{ limits: RiskLimitConfig }>('/api/risk/reset-emergency-stop', { method: 'POST' });
    setLimits(res.limits);
    await load();
  };

  if (!limits) return <div className="text-sm text-[#6B7280]">Loading risk configuration...</div>;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Independent Risk Management</h1>
          <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF]">
            Fail-closed risk rules validate every manual and automated order. Martingale stake escalation is permanently blocked.
          </p>
        </div>
        {limits.emergencyStopActive ? (
          <PrimaryButton type="button" onClick={resetStop}>Reset Emergency Stop</PrimaryButton>
        ) : (
          <DangerButton type="button" onClick={triggerStop}>
            <ShieldAlert className="w-4 h-4" /> Trigger Emergency Stop
          </DangerButton>
        )}
      </div>

      {notice && <div className="rounded-lg border border-[#00B894]/35 bg-[#00B894]/10 p-3 text-xs text-[#00B894]">{notice}</div>}

      <Surface className="p-6">
        <form onSubmit={saveLimits} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium mb-1">Max Stake Per Trade ($)</label>
            <FieldInput type="number" min={1} value={limits.maxStakePerTrade} onChange={(e) => setLimits({ ...limits, maxStakePerTrade: Number(e.target.value) })} />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Max Daily Loss ($)</label>
            <FieldInput type="number" min={1} value={limits.maxDailyLoss} onChange={(e) => setLimits({ ...limits, maxDailyLoss: Number(e.target.value) })} />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Max Drawdown (%)</label>
            <FieldInput type="number" min={1} max={100} value={limits.maxDrawdownPct} onChange={(e) => setLimits({ ...limits, maxDrawdownPct: Number(e.target.value) })} />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Max Open Exposure ($)</label>
            <FieldInput type="number" min={1} value={limits.maxOpenExposure} onChange={(e) => setLimits({ ...limits, maxOpenExposure: Number(e.target.value) })} />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Max Concurrent Trades</label>
            <FieldInput type="number" min={1} max={25} value={limits.maxConcurrentTrades} onChange={(e) => setLimits({ ...limits, maxConcurrentTrades: Number(e.target.value) })} />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Max Consecutive Losses</label>
            <FieldInput type="number" min={1} max={25} value={limits.maxConsecutiveLosses} onChange={(e) => setLimits({ ...limits, maxConsecutiveLosses: Number(e.target.value) })} />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Automation Cooldown (sec)</label>
            <FieldInput type="number" min={5} value={limits.cooldownSeconds} onChange={(e) => setLimits({ ...limits, cooldownSeconds: Number(e.target.value) })} />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">UTC Window Start Hour</label>
            <FieldInput type="number" min={0} max={23} value={limits.scheduleStartUtc} onChange={(e) => setLimits({ ...limits, scheduleStartUtc: Number(e.target.value) })} />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">UTC Window End Hour</label>
            <FieldInput type="number" min={0} max={23} value={limits.scheduleEndUtc} onChange={(e) => setLimits({ ...limits, scheduleEndUtc: Number(e.target.value) })} />
          </div>
          <div className="sm:col-span-2 lg:col-span-3 flex items-center gap-3 pt-2">
            <input
              id="realAutoCheck"
              type="checkbox"
              checked={limits.realAutomationEnabled}
              onChange={(e) => setLimits({ ...limits, realAutomationEnabled: e.target.checked })}
              className="w-4 h-4 accent-[#00B894]"
            />
            <label htmlFor="realAutoCheck" className="text-sm font-medium">
              Explicitly permit automated bot execution on connected REAL Deriv accounts
            </label>
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <PrimaryButton type="submit">Save Risk Limits</PrimaryButton>
          </div>
        </form>
      </Surface>

      <Surface className="p-5">
        <h2 className="text-base font-semibold mb-3">Risk Enforcement Events</h2>
        {events.length === 0 ? (
          <p className="text-sm text-[#6B7280]">No risk evaluations logged yet.</p>
        ) : (
          <div className="space-y-2 text-xs">
            {events.slice(0, 20).map((ev) => (
              <div key={ev.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5E7EB] dark:border-[#222834] pb-2">
                <div className="flex items-center gap-2">
                  <StatusText status={ev.decision} />
                  <span className="font-mono font-semibold">{ev.ruleCode}</span>
                  <span className="text-[#6B7280]">{ev.reason}</span>
                </div>
                <span className="font-mono text-[#6B7280]">{new Date(ev.createdAt).toLocaleString()}</span>
              </div>
            ))}
          </div>
        )}
      </Surface>
    </div>
  );
}

export function JournalPage() {
  const [entries, setEntries] = useState<JournalEntryRecord[]>([]);
  const [title, setTitle] = useState('');
  const [strategyTag, setStrategyTag] = useState('EMA Crossover');
  const [marketObservation, setMarketObservation] = useState('');
  const [reflection, setReflection] = useState('');
  const [coachReport, setCoachReport] = useState<{
    summary: string;
    source: 'AI' | 'DETERMINISTIC';
    metrics: { settledTrades: number; winRatePct: number; netPnl: number };
  } | null>(null);
  const [coachBusy, setCoachBusy] = useState(false);

  const load = async () => {
    const res = await apiFetch<{ entries: JournalEntryRecord[] }>('/api/journal');
    setEntries(res.entries);
  };

  useEffect(() => {
    load().catch(() => {});
  }, []);

  const addEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch('/api/journal', {
      method: 'POST',
      body: JSON.stringify({ title, strategyTag, marketObservation, reflection }),
    });
    setTitle('');
    setMarketObservation('');
    setReflection('');
    await load();
  };

  const runCoach = async () => {
    setCoachBusy(true);
    try {
      const res = await apiFetch<typeof coachReport>('/api/ai/journal-coach', { method: 'POST' });
      setCoachReport(res);
    } finally {
      setCoachBusy(false);
    }
  };

  const removeEntry = async (id: string) => {
    await apiFetch(`/api/journal/${id}`, { method: 'DELETE' });
    await load();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">Trading Journal</h1>
        <SecondaryButton type="button" onClick={runCoach} disabled={coachBusy}>
          <Sparkles className="w-4 h-4 text-[#00B894]" />
          {coachBusy ? 'Reviewing Journal...' : 'Run AI Discipline Coach'}
        </SecondaryButton>
      </div>

      {coachReport && (
        <Surface className="p-5 space-y-2 border-[#00B894]/40">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-[#00B894]">
              Performance & Discipline Review ({coachReport.source === 'AI' ? 'QUANTIS AI' : 'Quantitative Audit'})
            </span>
            <span className="font-mono text-[#6B7280]">
              {coachReport.metrics.settledTrades} settled · {coachReport.metrics.winRatePct}% win · ${coachReport.metrics.netPnl.toFixed(2)}
            </span>
          </div>
          <p className="text-xs leading-relaxed whitespace-pre-wrap">{coachReport.summary}</p>
        </Surface>
      )}

      <Surface className="p-5">
        <form onSubmit={addEntry} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <FieldInput value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Session / Trade title" required />
            <FieldInput value={strategyTag} onChange={(e) => setStrategyTag(e.target.value)} placeholder="Strategy tag" />
          </div>
          <FieldInput value={marketObservation} onChange={(e) => setMarketObservation(e.target.value)} placeholder="Market regime & volatility notes" />
          <FieldInput value={reflection} onChange={(e) => setReflection(e.target.value)} placeholder="Execution discipline & lessons" />
          <PrimaryButton type="submit">Add Journal Note</PrimaryButton>
        </form>
      </Surface>

      <div className="space-y-3">
        {entries.map((entry) => (
          <Surface key={entry.id} className="p-4 space-y-1.5">
            <div className="flex items-center justify-between">
              <div className="font-semibold text-sm">{entry.title}</div>
              <SecondaryButton type="button" onClick={() => removeEntry(entry.id)} className="px-2.5 py-1 text-xs">Delete</SecondaryButton>
            </div>
            <div className="text-xs font-mono text-[#00B894]">{entry.strategyTag} · {new Date(entry.createdAt).toLocaleString()}</div>
            {entry.marketObservation && <p className="text-xs text-[#6B7280]">{entry.marketObservation}</p>}
            {entry.reflection && <p className="text-xs">{entry.reflection}</p>}
          </Surface>
        ))}
      </div>
    </div>
  );
}
