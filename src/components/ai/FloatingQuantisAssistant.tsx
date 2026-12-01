import React, { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { BellRing, Maximize2, Minimize2, Plus, Radar, Sparkles, Trash2, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { useMarket } from '../../context/MarketContext.tsx';
import { apiFetch } from '../../lib/api.ts';
import type { MarketAlertRule, SmartScanResult } from '../../shared/types.ts';

export type AssistantWidgetMode = 'floating' | 'expanded' | 'minimized' | 'closed';
type AssistantTab = 'assistant' | 'scan' | 'alerts';

interface Props {
  mode: AssistantWidgetMode;
  onModeChange: (next: AssistantWidgetMode) => void;
}

const ROUTE_TITLES: Record<string, string> = {
  '/app': 'Workspace Overview',
  '/app/trade': 'Trade Terminal',
  '/app/markets': 'Live Markets',
  '/app/watchlist': 'Watchlist & Alerts',
  '/app/bots': 'Automated Bots',
  '/app/strategies': 'Strategy Library',
  '/app/lab': 'Strategy Lab',
  '/app/signals': 'Signals Engine',
  '/app/portfolio': 'Portfolio & Exposure',
  '/app/history': 'Trade History',
  '/app/analytics': 'Performance Analytics',
  '/app/risk': 'Risk Controls',
  '/app/journal': 'Trading Journal',
  '/app/wallet': 'Wallet & Capital Ledger',
  '/app/connections': 'Deriv Connections',
  '/app/partners': 'Partner Hub',
  '/app/learning': 'Learning Centre',
  '/app/settings': 'Account Settings',
};

export function FloatingQuantisAssistant({ mode, onModeChange }: Props) {
  const { deriv, preferences } = useAuth();
  const { symbols } = useMarket();
  const location = useLocation();
  const [tab, setTab] = useState<AssistantTab>('assistant');

  const queryParams = new URLSearchParams(location.search);
  const focusSymbol = queryParams.get('symbol') || preferences?.defaultSymbol || 'R_100';
  const pageTitle = ROUTE_TITLES[location.pathname] || 'QUANTIS Workspace';

  // Assistant chat state (persisted across minimized/expanded/closed toggles)
  const [prompt, setPrompt] = useState('');
  const [messages, setMessages] = useState<Array<{ role: 'user' | 'assistant'; text: string }>>([]);
  const [aiBusy, setAiBusy] = useState(false);

  // Smart Scan state
  const [scanResults, setScanResults] = useState<SmartScanResult[]>([]);
  const [scanBusy, setScanBusy] = useState(false);
  const [scanError, setScanError] = useState('');

  // Alerts state
  const [alerts, setAlerts] = useState<MarketAlertRule[]>([]);
  const [alertSymbol, setAlertSymbol] = useState(focusSymbol);
  const [alertCond, setAlertCond] = useState<MarketAlertRule['conditionType']>('PRICE_ABOVE');
  const [alertThreshold, setAlertThreshold] = useState('1000');
  const [alertNotice, setAlertNotice] = useState('');

  useEffect(() => {
    setAlertSymbol(focusSymbol);
  }, [focusSymbol]);

  const loadAlerts = async () => {
    try {
      const res = await apiFetch<{ alerts: MarketAlertRule[] }>('/api/intelligence/alerts');
      setAlerts(res.alerts);
    } catch {
      // handled silently
    }
  };

  useEffect(() => {
    if (mode === 'expanded' && tab === 'alerts') {
      loadAlerts();
    }
  }, [mode, tab]);

  const submitQuery = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = prompt.trim();
    if (!q || aiBusy) return;
    setMessages((prev) => [...prev, { role: 'user', text: q }]);
    setPrompt('');
    setAiBusy(true);
    try {
      const res = await apiFetch<{ answer: string }>('/api/ai/query', {
        method: 'POST',
        body: JSON.stringify({
          prompt: q,
          symbol: focusSymbol,
          context: { route: location.pathname, pageTitle },
        }),
      });
      setMessages((prev) => [...prev, { role: 'assistant', text: res.answer }]);
    } catch (err: unknown) {
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', text: err instanceof Error ? err.message : 'Assistant request unavailable.' },
      ]);
    } finally {
      setAiBusy(false);
    }
  };

  const runSmartScanNow = async (singleOnly = false) => {
    setScanBusy(true);
    setScanError('');
    try {
      const res = await apiFetch<{ results: SmartScanResult[] }>('/api/intelligence/smart-scan', {
        method: 'POST',
        body: JSON.stringify(singleOnly ? { symbol: focusSymbol, granularity: 60 } : { granularity: 60 }),
      });
      setScanResults(res.results);
    } catch (err: unknown) {
      setScanError(err instanceof Error ? err.message : 'Unable to execute Smart Scan.');
    } finally {
      setScanBusy(false);
    }
  };

  const createAlert = async (e: React.FormEvent) => {
    e.preventDefault();
    setAlertNotice('');
    const num = Number(alertThreshold);
    if (!Number.isFinite(num)) return;
    try {
      await apiFetch('/api/intelligence/alerts', {
        method: 'POST',
        body: JSON.stringify({ symbol: alertSymbol, conditionType: alertCond, threshold: num }),
      });
      await loadAlerts();
      setAlertNotice(`Alert added for ${alertSymbol}.`);
    } catch (err: unknown) {
      setAlertNotice(err instanceof Error ? err.message : 'Unable to save alert.');
    }
  };

  const evaluateAlerts = async () => {
    const res = await apiFetch<{ alerts: MarketAlertRule[]; triggeredCount: number }>(
      '/api/intelligence/alerts/evaluate',
      { method: 'POST' }
    );
    setAlerts(res.alerts);
    setAlertNotice(`Evaluated live market conditions (${res.triggeredCount} newly triggered).`);
  };

  const removeAlert = async (id: string) => {
    await apiFetch(`/api/intelligence/alerts/${id}`, { method: 'DELETE' });
    await loadAlerts();
  };

  if (mode === 'closed') return null;

  if (mode === 'floating') {
    return (
      <div className="fixed bottom-4 right-4 z-40">
        <button
          type="button"
          onClick={() => onModeChange('expanded')}
          aria-label="Open QUANTIS AI Assistant & Smart Scan"
          className="quantis-ai-orb flex items-center gap-2 rounded-full bg-[#12161C] dark:bg-[#00B894] text-white dark:text-[#0B0E11] border border-[#00B894]/40 px-4 py-2.5 shadow-lg cursor-pointer hover:scale-[1.02] transition-transform"
        >
          <Sparkles className="w-4 h-4 text-[#00B894] dark:text-[#0B0E11]" />
          <span className="text-xs font-semibold tracking-tight">QUANTIS AI</span>
        </button>
      </div>
    );
  }

  if (mode === 'minimized') {
    return (
      <div className="fixed bottom-4 right-4 z-40 flex items-center gap-2 rounded-xl border border-[#E5E7EB] dark:border-[#222834] bg-[#FFFFFF] dark:bg-[#12161C] px-3 py-2 shadow-xl">
        <Sparkles className="w-4 h-4 text-[#00B894]" />
        <span className="text-xs font-semibold">QUANTIS AI · {focusSymbol}</span>
        <button
          type="button"
          onClick={() => onModeChange('expanded')}
          aria-label="Expand QUANTIS AI Assistant"
          className="p-1 text-[#6B7280] hover:text-[#111827] dark:hover:text-[#F5F7FA] cursor-pointer"
        >
          <Maximize2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => onModeChange('closed')}
          aria-label="Close QUANTIS AI Assistant"
          className="p-1 text-[#6B7280] hover:text-[#EF4444] cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  }

  return (
    <div
      role="dialog"
      aria-label="QUANTIS Intelligence Assistant"
      className="fixed bottom-4 right-4 z-50 w-[min(420px,calc(100vw-1.5rem))] h-[min(560px,calc(100vh-5rem))] rounded-2xl border border-[#E5E7EB] dark:border-[#222834] bg-[#FFFFFF] dark:bg-[#12161C] shadow-2xl flex flex-col overflow-hidden"
    >
      {/* Header */}
      <div className="px-4 py-3 border-b border-[#E5E7EB] dark:border-[#222834] flex items-center justify-between gap-2 bg-[#F7F8FA] dark:bg-[#0B0E11]">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#00B894] shrink-0" />
            <span className="text-sm font-semibold truncate">QUANTIS Intelligence</span>
          </div>
          <div className="text-[11px] font-mono text-[#6B7280] truncate">
            {pageTitle} · {focusSymbol} · {deriv.connected ? `${deriv.accountType?.toUpperCase()}` : 'Feed Only'}
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => onModeChange('minimized')}
            aria-label="Minimize assistant"
            className="p-1.5 rounded-md text-[#6B7280] hover:bg-[#E5E7EB]/50 dark:hover:bg-[#171C24] cursor-pointer"
          >
            <Minimize2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onModeChange('closed')}
            aria-label="Hide assistant"
            className="p-1.5 rounded-md text-[#6B7280] hover:text-[#EF4444] hover:bg-[#EF4444]/10 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Mode Tabs */}
      <div className="grid grid-cols-3 border-b border-[#E5E7EB] dark:border-[#222834] text-xs font-semibold">
        <button
          type="button"
          onClick={() => setTab('assistant')}
          className={`py-2.5 cursor-pointer ${
            tab === 'assistant'
              ? 'text-[#00B894] border-b-2 border-[#00B894]'
              : 'text-[#6B7280] hover:text-[#111827] dark:hover:text-[#F5F7FA]'
          }`}
        >
          Assistant
        </button>
        <button
          type="button"
          onClick={() => setTab('scan')}
          className={`py-2.5 cursor-pointer flex items-center justify-center gap-1 ${
            tab === 'scan'
              ? 'text-[#00B894] border-b-2 border-[#00B894]'
              : 'text-[#6B7280] hover:text-[#111827] dark:hover:text-[#F5F7FA]'
          }`}
        >
          <Radar className="w-3.5 h-3.5" />
          Smart Scan
        </button>
        <button
          type="button"
          onClick={() => setTab('alerts')}
          className={`py-2.5 cursor-pointer flex items-center justify-center gap-1 ${
            tab === 'alerts'
              ? 'text-[#00B894] border-b-2 border-[#00B894]'
              : 'text-[#6B7280] hover:text-[#111827] dark:hover:text-[#F5F7FA]'
          }`}
        >
          <BellRing className="w-3.5 h-3.5" />
          Alerts
        </button>
      </div>

      {/* Tab Body */}
      {tab === 'assistant' && (
        <>
          <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5 text-xs">
            {messages.length === 0 && (
              <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] p-3 text-[#6B7280] dark:text-[#9CA3AF] leading-relaxed space-y-2">
                <div>
                  Grounded in your live <span className="font-mono font-semibold">{focusSymbol}</span> feed, active account state, and Risk Controls.
                </div>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => setPrompt(`Summarize ${focusSymbol} setup & risk bounds.`)}
                    className="rounded border border-[#E5E7EB] dark:border-[#222834] px-2 py-1 text-[11px] hover:border-[#00B894] cursor-pointer"
                  >
                    Scan {focusSymbol} setup
                  </button>
                  <button
                    type="button"
                    onClick={() => setPrompt('Review my current risk exposure & bot constraints.')}
                    className="rounded border border-[#E5E7EB] dark:border-[#222834] px-2 py-1 text-[11px] hover:border-[#00B894] cursor-pointer"
                  >
                    Review Risk Limits
                  </button>
                </div>
              </div>
            )}
            {messages.map((m, i) => (
              <div
                key={i}
                className={`rounded-lg p-3 whitespace-pre-wrap leading-relaxed ${
                  m.role === 'user'
                    ? 'bg-[#00B894]/12 border border-[#00B894]/25 ml-6'
                    : 'bg-[#F7F8FA] dark:bg-[#0B0E11] border border-[#E5E7EB] dark:border-[#222834] mr-4'
                }`}
              >
                {m.text}
              </div>
            ))}
            {aiBusy && <div className="text-[11px] font-mono text-[#6B7280]">Evaluating live workspace context...</div>}
          </div>
          <form onSubmit={submitQuery} className="p-3 border-t border-[#E5E7EB] dark:border-[#222834] flex gap-2">
            <input
              type="text"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={`Ask about ${focusSymbol}, strategy, or risk...`}
              className="flex-1 rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] px-3 py-2 text-xs focus:outline-none focus:border-[#00B894]"
            />
            <button
              type="submit"
              disabled={aiBusy || !prompt.trim()}
              className="rounded-lg bg-[#00B894] px-3.5 py-2 text-xs font-semibold text-white dark:text-[#0B0E11] disabled:opacity-50 cursor-pointer"
            >
              Send
            </button>
          </form>
        </>
      )}

      {tab === 'scan' && (
        <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => runSmartScanNow(true)}
              disabled={scanBusy}
              className="rounded-lg bg-[#00B894] px-3 py-1.5 font-semibold text-white dark:text-[#0B0E11] cursor-pointer disabled:opacity-50"
            >
              {scanBusy ? 'Scanning...' : `Scan ${focusSymbol}`}
            </button>
            <button
              type="button"
              onClick={() => runSmartScanNow(false)}
              disabled={scanBusy}
              className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] px-3 py-1.5 font-medium hover:border-[#00B894] cursor-pointer"
            >
              Scan Watchlist
            </button>
          </div>

          {scanError && (
            <div className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 p-2.5 text-[#EF4444]">
              {scanError}
            </div>
          )}

          {scanResults.length === 0 ? (
            <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] p-3 text-[#6B7280]">
              Run Smart Scan to compute live EMA(9/21), RSI(14), MACD histogram, ATR(14), and directional setup structure directly from Deriv candles.
            </div>
          ) : (
            <div className="space-y-2.5">
              {scanResults.map((r) => (
                <div
                  key={r.symbol}
                  className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] p-3 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold">{r.symbol}</span>
                    <span
                      className={`font-semibold uppercase text-[11px] ${
                        r.classification === 'Bullish'
                          ? 'text-[#00B894]'
                          : r.classification === 'Bearish'
                            ? 'text-[#EF4444]'
                            : 'text-[#D97706] dark:text-[#F59E0B]'
                      }`}
                    >
                      {r.classification}
                    </span>
                  </div>
                  <div className="text-[#6B7280] dark:text-[#9CA3AF]">{r.summary}</div>
                  <div className="flex flex-wrap gap-3 font-mono text-[11px] text-[#6B7280]">
                    <span>Spot: {r.quote ?? '—'}</span>
                    <span>RSI: {r.indicators.rsi14 ?? '—'}</span>
                    {r.invalidationLevel !== null && <span>Invalidation: {r.invalidationLevel}</span>}
                  </div>
                  <div className="flex gap-3 pt-1">
                    <Link
                      to={`/app/trade?symbol=${encodeURIComponent(r.symbol)}`}
                      className="text-[#00B894] font-semibold hover:underline"
                    >
                      Open Chart
                    </Link>
                    <Link
                      to={`/app/lab?symbol=${encodeURIComponent(r.symbol)}`}
                      className="text-[#6B7280] hover:text-[#111827] dark:hover:text-[#F5F7FA]"
                    >
                      Test in Lab
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'alerts' && (
        <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
          <form onSubmit={createAlert} className="space-y-2 rounded-lg border border-[#E5E7EB] dark:border-[#222834] p-2.5">
            <div className="grid grid-cols-2 gap-2">
              <select
                value={alertSymbol}
                onChange={(e) => setAlertSymbol(e.target.value)}
                className="rounded border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] px-2 py-1.5 text-xs"
              >
                {(symbols.length > 0 ? symbols : [{ symbol: 'R_100', displayName: 'Volatility 100' }]).map((s) => (
                  <option key={s.symbol} value={s.symbol}>{s.symbol}</option>
                ))}
              </select>
              <select
                value={alertCond}
                onChange={(e) => setAlertCond(e.target.value as MarketAlertRule['conditionType'])}
                className="rounded border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] px-2 py-1.5 text-xs"
              >
                <option value="PRICE_ABOVE">Price &gt;=</option>
                <option value="PRICE_BELOW">Price &lt;=</option>
                <option value="RSI_ABOVE">RSI(14) &gt;=</option>
                <option value="RSI_BELOW">RSI(14) &lt;=</option>
                <option value="VOLATILITY_SPIKE">ATR % &gt;=</option>
              </select>
            </div>
            <div className="flex gap-2">
              <input
                type="number"
                step="any"
                value={alertThreshold}
                onChange={(e) => setAlertThreshold(e.target.value)}
                className="flex-1 rounded border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] px-2.5 py-1.5 font-mono text-xs"
                required
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1 rounded bg-[#00B894] px-2.5 py-1.5 font-semibold text-white dark:text-[#0B0E11] cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Add
              </button>
            </div>
          </form>

          <div className="flex items-center justify-between">
            <span className="font-semibold">Active Alert Rules ({alerts.length})</span>
            <button
              type="button"
              onClick={evaluateAlerts}
              className="text-[#00B894] font-semibold hover:underline cursor-pointer"
            >
              Evaluate Now
            </button>
          </div>

          {alertNotice && <div className="text-[#00B894]">{alertNotice}</div>}

          <div className="space-y-1.5">
            {alerts.length === 0 ? (
              <div className="text-[#6B7280]">No alert thresholds configured.</div>
            ) : (
              alerts.map((al) => (
                <div
                  key={al.id}
                  className="flex items-center justify-between rounded border border-[#E5E7EB] dark:border-[#222834] px-2.5 py-2 font-mono"
                >
                  <div>
                    <span className="font-bold">{al.symbol}</span> · {al.conditionType} {al.threshold}
                  </div>
                  <button
                    type="button"
                    onClick={() => removeAlert(al.id)}
                    aria-label="Remove alert"
                    className="text-[#6B7280] hover:text-[#EF4444] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
