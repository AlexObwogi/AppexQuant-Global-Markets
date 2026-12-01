import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Search, Star } from 'lucide-react';
import { useMarket } from '../../context/MarketContext.tsx';
import { apiFetch } from '../../lib/api.ts';
import { FieldInput, PrimaryButton, StatusText, Surface } from '../../components/ui/Primitives.tsx';

export function AppMarketsPage() {
  const { symbols, ticks, gateway } = useMarket();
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
  const { symbols, ticks } = useMarket();
  const [watchlist, setWatchlist] = useState<string[]>([]);
  const [newSym, setNewSym] = useState('R_100');

  useEffect(() => {
    apiFetch<{ symbols: string[] }>('/api/watchlist')
      .then((res) => setWatchlist(res.symbols))
      .catch(() => {});
  }, []);

  const addSymbol = async () => {
    const next = Array.from(new Set([...watchlist, newSym]));
    const res = await apiFetch<{ symbols: string[] }>('/api/watchlist', {
      method: 'PUT',
      body: JSON.stringify({ symbols: next }),
    });
    setWatchlist(res.symbols);
  };

  const removeSymbol = async (sym: string) => {
    const next = watchlist.filter((s) => s !== sym);
    const res = await apiFetch<{ symbols: string[] }>('/api/watchlist', {
      method: 'PUT',
      body: JSON.stringify({ symbols: next }),
    });
    setWatchlist(res.symbols);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-2xl font-bold">Watchlist</h1>
        <div className="flex items-center gap-2">
          <select
            value={newSym}
            onChange={(e) => setNewSym(e.target.value)}
            className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-white dark:bg-[#12161C] px-3 py-2 text-sm"
          >
            {symbols.map((s) => (
              <option key={s.symbol} value={s.symbol}>{s.displayName}</option>
            ))}
          </select>
          <PrimaryButton type="button" onClick={addSymbol}>Add Symbol</PrimaryButton>
        </div>
      </div>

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
    </div>
  );
}

export function SignalsPage() {
  const { ticks, symbols } = useMarket();
  const list = symbols.slice(0, 8);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Market Regime & Momentum Monitor</h1>
        <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF]">
          Live directional tick deltas observed directly from the active Deriv WebSocket stream.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {list.map((s) => {
          const t = ticks[s.symbol];
          const regime = !t ? 'PENDING' : t.changePct > 0.02 ? 'BULLISH' : t.changePct < -0.02 ? 'BEARISH' : 'NEUTRAL';
          return (
            <Surface key={s.symbol} className="p-4 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-semibold text-sm">{s.symbol}</span>
                <StatusText status={regime} />
              </div>
              <div className="text-xs text-[#6B7280] truncate">{s.displayName}</div>
              <div className="font-mono text-lg font-bold tabular-nums">{t ? t.quote.toFixed(4) : '—'}</div>
              <Link to={`/app/lab?symbol=${encodeURIComponent(s.symbol)}`} className="inline-block text-xs font-semibold text-[#00B894] hover:underline">
                Backtest in Strategy Lab
              </Link>
            </Surface>
          );
        })}
      </div>
    </div>
  );
}
