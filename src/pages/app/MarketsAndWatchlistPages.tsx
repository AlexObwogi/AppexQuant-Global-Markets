import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { BellRing, Plus, Radar, RefreshCw, Search, Star, Trash2 } from 'lucide-react';
import { useMarket } from '../../context/MarketContext.tsx';
import { apiFetch } from '../../lib/api.ts';
import type { MarketAlertRule, SignalRecord, SmartScanResult, WatchlistGroup } from '../../shared/types.ts';
import { FieldInput, PrimaryButton, SecondaryButton, StatusText, Surface } from '../../components/ui/Primitives.tsx';

export function AppMarketsPage() {
  const { symbols, symbolsSource, ticks, gateway, subscribeMany } = useMarket();
  const [query, setQuery] = useState('');
  const [watchlist, setWatchlist] = useState<string[]>([]);

  useEffect(() => {
    apiFetch<{ symbols: string[] }>('/api/watchlist')
      .then((res) => setWatchlist(res.symbols))
      .catch(() => {});
  }, []);

  const toggleWatch = async (symbol: string) => {
    const next = watchlist.includes(symbol) ? watchlist.filter((s) => s !== symbol) : [...watchlist, symbol];
    setWatchlist(next);
    await apiFetch('/api/watchlist', { method: 'PUT', body: JSON.stringify({ symbols: next }) }).catch(() => {});
  };

  const filtered = symbols.filter(
    (s) =>
      !query.trim() ||
      s.symbol.toLowerCase().includes(query.toLowerCase()) ||
      s.displayName.toLowerCase().includes(query.toLowerCase())
  );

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
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Live Markets</h1>
          <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF]">
            Feed status: <span className="font-mono font-semibold">{gateway.state}</span>
          </p>
        </div>
        <div className="relative w-full sm:w-64">
          <Search className="w-4 h-4 text-[#6B7280] absolute left-3 top-2.5" />
          <FieldInput value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search symbol..." className="pl-9" />
        </div>
      </div>

      {symbolsSource === 'FALLBACK' && (
        <div className="rounded-lg border border-[#F59E0B]/35 bg-[#F59E0B]/10 p-3 text-xs text-[#D97706] dark:text-[#F59E0B]">
          Symbol list unavailable from live Deriv feed — displaying fallback instrument directory.
        </div>
      )}

      <Surface className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-[#E5E7EB] dark:border-[#222834] text-xs uppercase text-[#6B7280]">
            <tr>
              <th className="px-4 py-3">Watch</th>
              <th className="px-4 py-3">Instrument</th>
              <th className="px-4 py-3">Market</th>
              <th className="px-4 py-3 text-right">Quote</th>
              <th className="px-4 py-3 text-right">Change</th>
              <th className="px-4 py-3 text-right">Terminal</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E5E7EB] dark:divide-[#222834]">
            {filtered.map((s) => {
              const tick = ticks[s.symbol];
              const watched = watchlist.includes(s.symbol);
              return (
                <tr key={s.symbol} className="hover:bg-[#F7F8FA] dark:hover:bg-[#171C24]">
                  <td className="px-4 py-3">
                    <button type="button" onClick={() => toggleWatch(s.symbol)} className="cursor-pointer" aria-label={`Watch ${s.symbol}`}>
                      <Star className={`w-4 h-4 ${watched ? 'fill-[#F59E0B] text-[#F59E0B]' : 'text-[#6B7280]'}`} />
                    </button>
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-semibold">{s.displayName}</div>
                    <div className="text-xs font-mono text-[#6B7280]">{s.symbol}</div>
                  </td>
                  <td className="px-4 py-3 text-[#6B7280]">{s.marketDisplayName}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold">
                    {tick ? tick.quote.toFixed(s.pip < 0.001 ? 4 : 2) : '—'}
                  </td>
                  <td className={`px-4 py-3 text-right font-mono tabular-nums ${(tick?.changePct ?? 0) >= 0 ? 'text-[#00B894]' : 'text-[#EF4444]'}`}>
                    {tick ? `${tick.changePct >= 0 ? '+' : ''}${tick.changePct.toFixed(3)}%` : '—'}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <Link to={`/app/trade?symbol=${encodeURIComponent(s.symbol)}`} className="text-[#00B894] font-semibold hover:underline">
                      Trade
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

export function WatchlistPage() {
  const { symbols, ticks, subscribeMany } = useMarket();
  const [groups, setGroups] = useState<WatchlistGroup[]>([]);
  const [activeGroupId, setActiveGroupId] = useState<string>('wl_default');
  const [newGroupName, setNewGroupName] = useState('');
  const [newSym, setNewSym] = useState('R_100');

  // Market alerts manager
  const [alerts, setAlerts] = useState<MarketAlertRule[]>([]);
  const [alertCond, setAlertCond] = useState<MarketAlertRule['conditionType']>('PRICE_ABOVE');
  const [alertThreshold, setAlertThreshold] = useState('1000');
  const [alertStatus, setAlertStatus] = useState('');

  const loadAll = async () => {
    const [wlRes, alRes] = await Promise.all([
      apiFetch<{ groups: WatchlistGroup[] }>('/api/watchlists'),
      apiFetch<{ alerts: MarketAlertRule[] }>('/api/intelligence/alerts'),
    ]);
    setGroups(wlRes.groups);
    if (wlRes.groups[0] && !wlRes.groups.some((g) => g.id === activeGroupId)) {
      setActiveGroupId(wlRes.groups[0].id);
    }
    setAlerts(alRes.alerts);
  };

  useEffect(() => {
    loadAll().catch(() => {});
  }, []);

  const currentGroup = groups.find((g) => g.id === activeGroupId) || groups[0];
  const watchlist = currentGroup?.symbols || [];
  const watchlistKey = watchlist.join(',');

  useEffect(() => {
    if (watchlistKey) {
      subscribeMany(watchlistKey.split(','));
    }
  }, [watchlistKey, subscribeMany]);

  const saveGroups = async (nextGroups: WatchlistGroup[]) => {
    const res = await apiFetch<{ groups: WatchlistGroup[] }>('/api/watchlists', {
      method: 'PUT',
      body: JSON.stringify({ groups: nextGroups }),
    });
    setGroups(res.groups);
  };

  const addSymbol = async () => {
    if (!currentGroup) return;
    const updated = groups.map((g) =>
      g.id === currentGroup.id ? { ...g, symbols: Array.from(new Set([...g.symbols, newSym])) } : g
    );
    await saveGroups(updated);
  };

  const removeSymbol = async (sym: string) => {
    if (!currentGroup) return;
    const updated = groups.map((g) =>
      g.id === currentGroup.id ? { ...g, symbols: g.symbols.filter((s) => s !== sym) } : g
    );
    await saveGroups(updated);
  };

  const createGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newGroupName.trim();
    if (!clean) return;
    const created: WatchlistGroup = {
      id: `wl_${Date.now()}`,
      name: clean,
      symbols: [newSym],
      updatedAt: new Date().toISOString(),
    };
    const next = [...groups, created];
    await saveGroups(next);
    setActiveGroupId(created.id);
    setNewGroupName('');
  };

  const createAlert = async (e: React.FormEvent) => {
    e.preventDefault();
    const threshold = Number(alertThreshold);
    if (!Number.isFinite(threshold)) return;
    await apiFetch('/api/intelligence/alerts', {
      method: 'POST',
      body: JSON.stringify({ symbol: newSym, conditionType: alertCond, threshold }),
    });
    const res = await apiFetch<{ alerts: MarketAlertRule[] }>('/api/intelligence/alerts');
    setAlerts(res.alerts);
    setAlertStatus(`Created ${alertCond} alert for ${newSym}.`);
  };

  const evaluateAlerts = async () => {
    const res = await apiFetch<{ alerts: MarketAlertRule[]; triggeredCount: number }>(
      '/api/intelligence/alerts/evaluate',
      { method: 'POST' }
    );
    setAlerts(res.alerts);
    setAlertStatus(`Checked live market conditions (${res.triggeredCount} alert(s) triggered).`);
  };

  const deleteAlert = async (id: string) => {
    await apiFetch(`/api/intelligence/alerts/${id}`, { method: 'DELETE' });
    setAlerts((prev) => prev.filter((a) => a.id !== id));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Watchlists & Live Market Alerts</h1>
          <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF]">
            Organize custom instrument groups and configure real-time price, RSI, and volatility thresholds.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={newSym}
            onChange={(e) => setNewSym(e.target.value)}
            className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-white dark:bg-[#12161C] px-3 py-2 text-sm"
          >
            {symbols.map((s) => (
              <option key={s.symbol} value={s.symbol}>{s.displayName}</option>
            ))}
          </select>
          <PrimaryButton type="button" onClick={addSymbol}>Add to List</PrimaryButton>
        </div>
      </div>

      {/* Multi-Watchlist Group Selector & Creator */}
      <Surface className="p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {groups.map((g) => (
            <button
              key={g.id}
              type="button"
              onClick={() => setActiveGroupId(g.id)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                g.id === currentGroup?.id
                  ? 'bg-[#00B894] text-white dark:text-[#0B0E11]'
                  : 'border border-[#E5E7EB] dark:border-[#222834] text-[#6B7280]'
              }`}
            >
              {g.name} ({g.symbols.length})
            </button>
          ))}
        </div>
        <form onSubmit={createGroup} className="flex items-center gap-2">
          <FieldInput
            value={newGroupName}
            onChange={(e) => setNewGroupName(e.target.value)}
            placeholder="New watchlist group..."
            className="w-44 text-xs"
          />
          <SecondaryButton type="submit" className="text-xs px-3 py-1.5">
            <Plus className="w-3.5 h-3.5" /> Create Group
          </SecondaryButton>
        </form>
      </Surface>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {watchlist.map((sym) => {
          const meta = symbols.find((s) => s.symbol === sym);
          const t = ticks[sym];
          return (
            <Surface key={sym} className="p-4 flex items-center justify-between gap-3">
              <div>
                <div className="font-semibold text-sm">{meta?.displayName || sym}</div>
                <div className="text-xs font-mono text-[#6B7280]">{sym}</div>
                <div className="mt-2 font-mono text-base font-bold tabular-nums">
                  {t ? t.quote.toFixed(4) : 'Awaiting tick'}
                </div>
              </div>
              <div className="flex flex-col items-end gap-2">
                <Link to={`/app/trade?symbol=${encodeURIComponent(sym)}`} className="text-xs font-semibold text-[#00B894] hover:underline">
                  Open Chart
                </Link>
                <button type="button" onClick={() => removeSymbol(sym)} className="text-xs text-[#EF4444] cursor-pointer">
                  Remove
                </button>
              </div>
            </Surface>
          );
        })}
      </div>

      {/* Market Alerts Manager */}
      <Surface className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold flex items-center gap-2">
            <BellRing className="w-4 h-4 text-[#00B894]" />
            Alert Rules ({alerts.length})
          </h2>
          <SecondaryButton type="button" onClick={evaluateAlerts} className="text-xs px-3 py-1.5">
            <RefreshCw className="w-3.5 h-3.5" /> Evaluate Live Thresholds
          </SecondaryButton>
        </div>

        <form onSubmit={createAlert} className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <select
            value={newSym}
            onChange={(e) => setNewSym(e.target.value)}
            className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-white dark:bg-[#0B0E11] px-3 py-2 text-xs"
          >
            {symbols.map((s) => (
              <option key={s.symbol} value={s.symbol}>{s.symbol}</option>
            ))}
          </select>
          <select
            value={alertCond}
            onChange={(e) => setAlertCond(e.target.value as MarketAlertRule['conditionType'])}
            className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-white dark:bg-[#0B0E11] px-3 py-2 text-xs"
          >
            <option value="PRICE_ABOVE">Price &gt;=</option>
            <option value="PRICE_BELOW">Price &lt;=</option>
            <option value="RSI_ABOVE">RSI(14) &gt;=</option>
            <option value="RSI_BELOW">RSI(14) &lt;=</option>
            <option value="VOLATILITY_SPIKE">ATR Volatility % &gt;=</option>
          </select>
          <FieldInput
            type="number"
            step="any"
            value={alertThreshold}
            onChange={(e) => setAlertThreshold(e.target.value)}
            required
          />
          <PrimaryButton type="submit" className="text-xs">Create Alert Rule</PrimaryButton>
        </form>

        {alertStatus && <div className="text-xs text-[#00B894]">{alertStatus}</div>}

        <div className="space-y-2 text-xs">
          {alerts.length === 0 ? (
            <p className="text-[#6B7280]">No active alerts configured.</p>
          ) : (
            alerts.map((al) => (
              <div
                key={al.id}
                className="flex items-center justify-between rounded-lg border border-[#E5E7EB] dark:border-[#222834] px-3 py-2 font-mono"
              >
                <span>
                  {al.symbol} · {al.conditionType} {al.threshold}
                  {al.lastTriggeredAt ? ` · Last triggered ${new Date(al.lastTriggeredAt).toLocaleTimeString()}` : ''}
                </span>
                <button
                  type="button"
                  onClick={() => deleteAlert(al.id)}
                  className="text-[#6B7280] hover:text-[#EF4444] cursor-pointer"
                  aria-label="Delete alert"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))
          )}
        </div>
      </Surface>
    </div>
  );
}

export function SignalsPage() {
  const [signals, setSignals] = useState<SignalRecord[]>([]);
  const [scans, setScans] = useState<SmartScanResult[]>([]);
  const [busy, setBusy] = useState(false);

  const loadSignals = async () => {
    const [sigRes, scanRes] = await Promise.all([
      apiFetch<{ signals: SignalRecord[] }>('/api/signals'),
      apiFetch<{ results: SmartScanResult[] }>('/api/intelligence/scanner'),
    ]);
    setSignals(sigRes.signals);
    setScans(scanRes.results);
  };

  useEffect(() => {
    loadSignals().catch(() => {});
  }, []);

  const evaluateLive = async () => {
    setBusy(true);
    try {
      const [sigRes, scanRes] = await Promise.all([
        apiFetch<{ signals: SignalRecord[] }>('/api/signals/evaluate', { method: 'POST', body: JSON.stringify({ granularity: 60 }) }),
        apiFetch<{ results: SmartScanResult[] }>('/api/intelligence/smart-scan', { method: 'POST', body: JSON.stringify({ granularity: 60 }) }),
      ]);
      setSignals(sigRes.signals);
      setScans(scanRes.results);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Signals Lifecycle & Smart Scanner</h1>
          <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF]">
            Deterministic multi-indicator tracking across DETECTED, CONFIRMED, ACTIVE, INVALIDATED, EXPIRED, and COMPLETED states.
          </p>
        </div>
        <PrimaryButton type="button" onClick={evaluateLive} disabled={busy}>
          <Radar className="w-4 h-4" />
          {busy ? 'Evaluating Live Feed...' : 'Evaluate Live Signals'}
        </PrimaryButton>
      </div>

      {/* Live Multi-Symbol Scan Matrix */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {scans.map((sc) => (
          <Surface key={sc.symbol} className="p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono font-bold text-sm">{sc.symbol}</span>
              <span
                className={`text-xs font-semibold uppercase ${
                  sc.classification === 'Bullish'
                    ? 'text-[#00B894]'
                    : sc.classification === 'Bearish'
                      ? 'text-[#EF4444]'
                      : 'text-[#D97706] dark:text-[#F59E0B]'
                }`}
              >
                {sc.classification}
              </span>
            </div>
            <div className="text-xs text-[#6B7280] truncate">{sc.displayName}</div>
            <div className="font-mono text-base font-bold tabular-nums">
              {sc.quote !== null ? sc.quote.toFixed(4) : '—'}
            </div>
            <p className="text-xs text-[#6B7280] dark:text-[#9CA3AF] leading-relaxed">{sc.summary}</p>
            <div className="flex flex-wrap gap-3 text-[11px] font-mono text-[#6B7280]">
              <span>RSI: {sc.indicators.rsi14 ?? '—'}</span>
              {sc.invalidationLevel !== null && <span>Inv: {sc.invalidationLevel}</span>}
            </div>
            <div className="flex items-center gap-3 pt-1 text-xs">
              <Link to={`/app/trade?symbol=${encodeURIComponent(sc.symbol)}`} className="font-semibold text-[#00B894] hover:underline">
                Open Chart
              </Link>
              <Link to={`/app/lab?symbol=${encodeURIComponent(sc.symbol)}`} className="text-[#6B7280] hover:underline">
                Test in Strategy Lab
              </Link>
            </div>
          </Surface>
        ))}
      </div>

      {/* Tracked Signal Lifecycle Log */}
      <Surface className="p-5 space-y-3">
        <h2 className="text-base font-semibold">Tracked Signal Lifecycle ({signals.length})</h2>
        {signals.length === 0 ? (
          <p className="text-xs text-[#6B7280]">
            No lifecycle signals recorded yet. Click Evaluate Live Signals above to scan active candles for rule triggers.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#E5E7EB] dark:border-[#222834] uppercase text-[#6B7280]">
                <tr>
                  <th className="py-2 pr-4">Symbol</th>
                  <th className="py-2 pr-4">Direction</th>
                  <th className="py-2 pr-4">Rule</th>
                  <th className="py-2 pr-4">Entry / Inv</th>
                  <th className="py-2 pr-4">Lifecycle State</th>
                  <th className="py-2">Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E7EB] dark:divide-[#222834] font-mono">
                {signals.slice(0, 25).map((sig) => (
                  <tr key={sig.id}>
                    <td className="py-2.5 pr-4 font-bold">{sig.symbol}</td>
                    <td className="py-2.5 pr-4">{sig.direction}</td>
                    <td className="py-2.5 pr-4 font-sans">{sig.ruleName}</td>
                    <td className="py-2.5 pr-4 tabular-nums">
                      {sig.entryPrice ?? '—'} / {sig.invalidationLevel ?? '—'}
                    </td>
                    <td className="py-2.5 pr-4"><StatusText status={sig.state} /></td>
                    <td className="py-2.5 text-[#6B7280]">{new Date(sig.updatedAt).toLocaleTimeString()}</td>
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
