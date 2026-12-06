import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowDownRight, ArrowUpRight, RefreshCw } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { useMarket } from '../../context/MarketContext.tsx';
import { ApiError, apiFetch } from '../../lib/api.ts';
import type { CandleBar, DerivProposalQuote, TradeRecord } from '../../shared/types.ts';
import { TradingChart, type IndicatorOverlayData } from '../../components/charts/TradingChart.tsx';
import { DangerButton, FieldInput, FieldSelect, PrimaryButton, StatusText, Surface } from '../../components/ui/Primitives.tsx';

export function TradeTerminalPage() {
  const [params, setParams] = useSearchParams();
  const { deriv, syncDeriv, reauthorizeDeriv } = useAuth();
  const { symbols, symbolsSource, ticks, subscribeSymbol, unsubscribeSymbol } = useMarket();

  const [symbol, setSymbol] = useState(params.get('symbol') || 'R_100');
  const [granularity, setGranularity] = useState('60');
  const [chartType, setChartType] = useState<'candles' | 'line'>('candles');
  const [enabledOverlays, setEnabledOverlays] = useState<Array<'SMA20' | 'EMA9' | 'EMA21' | 'BB' | 'VWAP'>>(['EMA9', 'EMA21']);

  const [candles, setCandles] = useState<CandleBar[]>([]);
  const [overlays, setOverlays] = useState<IndicatorOverlayData>({});
  const [rsiLatest, setRsiLatest] = useState<number | null>(null);
  const [chartError, setChartError] = useState('');

  const [stake, setStake] = useState(10);
  const [duration, setDuration] = useState(5);
  const [durationUnit, setDurationUnit] = useState<'t' | 's' | 'm'>('t');
  const [proposal, setProposal] = useState<DerivProposalQuote | null>(null);
  const [proposalError, setProposalError] = useState('');
  const [trades, setTrades] = useState<TradeRecord[]>([]);
  const [orderNotice, setOrderNotice] = useState('');
  const [orderError, setOrderError] = useState('');
  const [executing, setExecuting] = useState(false);

  const loadCandles = useCallback(async () => {
    setChartError('');
    try {
      const res = await apiFetch<{
        source?: 'DERIV_LIVE' | 'UNAVAILABLE';
        message?: string;
        candles: CandleBar[];
        indicators?: IndicatorOverlayData & { rsi14?: Array<number | null> };
      }>(`/api/market/candles?symbol=${encodeURIComponent(symbol)}&granularity=${granularity}&count=200`);
      if (res.source === 'UNAVAILABLE' || !res.candles || res.candles.length === 0) {
        setCandles([]);
        setChartError(res.message || 'Live historical candles are currently unavailable from Deriv WebSocket.');
        return;
      }
      setCandles(res.candles);
      setOverlays(res.indicators || {});
      const rsis = res.indicators?.rsi14 || [];
      const lastRsi = [...rsis].reverse().find((v) => v !== null) ?? null;
      setRsiLatest(lastRsi);
    } catch (err: unknown) {
      setCandles([]);
      setChartError(err instanceof Error ? err.message : 'Unable to fetch live candles.');
    }
  }, [symbol, granularity]);

  const prevOpenCountRef = useRef(0);

  const loadTrades = useCallback(async () => {
    try {
      const res = await apiFetch<{ trades: TradeRecord[] }>('/api/trade/history');
      setTrades(res.trades);
      const nextOpenCount = res.trades.filter((t) => t.status === 'OPEN' || t.status === 'UNCERTAIN').length;
      if (prevOpenCountRef.current > 0 && nextOpenCount < prevOpenCountRef.current) {
        syncDeriv().catch(() => {});
      }
      prevOpenCountRef.current = nextOpenCount;
    } catch {
      // ignore
    }
  }, [syncDeriv]);

  useEffect(() => {
    subscribeSymbol(symbol);
    loadCandles();
    const id = setInterval(loadCandles, 15_000);
    return () => {
      clearInterval(id);
      unsubscribeSymbol(symbol);
    };
  }, [symbol, granularity, subscribeSymbol, unsubscribeSymbol, loadCandles]);

  useEffect(() => {
    loadTrades();
  }, [loadTrades]);

  const hasOpenTrades = trades.some((t) => t.status === 'OPEN' || t.status === 'UNCERTAIN');

  useEffect(() => {
    if (!hasOpenTrades) return;
    let timer: ReturnType<typeof setInterval> | null = null;

    const tickPoll = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      void loadTrades();
    };

    const start = () => {
      if (timer) return;
      timer = setInterval(tickPoll, 5_000);
    };

    const stop = () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        tickPoll();
        start();
      } else {
        stop();
      }
    };

    if (typeof document === 'undefined' || document.visibilityState === 'visible') {
      start();
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }

    return () => {
      stop();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [hasOpenTrades, loadTrades]);

  const fetchProposal = async (direction: 'CALL' | 'PUT') => {
    setProposalError('');
    try {
      const res = await apiFetch<{ proposal: DerivProposalQuote }>('/api/trade/proposal', {
        method: 'POST',
        body: JSON.stringify({
          symbol,
          contractType: direction,
          stake: Number(stake),
          duration: Number(duration),
          durationUnit,
          currency: deriv.currency || undefined,
          accountLoginId: deriv.activeLoginId || undefined,
        }),
      });
      setProposal(res.proposal);
    } catch (err: unknown) {
      setProposal(null);
      setProposalError(err instanceof Error ? err.message : 'Unable to fetch authenticated proposal.');
    }
  };

  const executeOrder = async (contractType: 'CALL' | 'PUT') => {
    setOrderError('');
    setOrderNotice('');
    setExecuting(true);
    try {
      const res = await apiFetch<{ trade: TradeRecord }>('/api/trade/execute', {
        method: 'POST',
        body: JSON.stringify({
          symbol,
          contractType,
          stake: Number(stake),
          duration: Number(duration),
          durationUnit,
          accountLoginId: deriv.activeLoginId,
        }),
      });
      setOrderNotice(
        `${contractType} order placed on ${res.trade.symbol} (${res.trade.accountMode.toUpperCase()} · ${res.trade.accountLoginId}).`
      );
      await Promise.all([loadTrades(), syncDeriv().catch(() => {})]);
    } catch (err: unknown) {
      if (err instanceof ApiError && err.code === 'REQUIRES_REAUTHORIZATION') {
        setOrderError('Deriv authorization expired. Reauthorize Deriv before placing new orders.');
      } else {
        setOrderError(err instanceof Error ? err.message : 'Order execution rejected.');
      }
    } finally {
      setExecuting(false);
    }
  };

  const sellEarly = async (tradeId: string) => {
    try {
      await apiFetch('/api/trade/sell', { method: 'POST', body: JSON.stringify({ tradeId }) });
      await loadTrades();
    } catch (err: unknown) {
      setOrderError(err instanceof Error ? err.message : 'Unable to sell position.');
    }
  };

  const toggleOverlay = (key: 'SMA20' | 'EMA9' | 'EMA21' | 'BB' | 'VWAP') => {
    setEnabledOverlays((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const currentTick = ticks[symbol];
  const openPositions = trades.filter((t) => t.status === 'OPEN' || t.status === 'UNCERTAIN');
  const needsReauth =
    !deriv.connected &&
    (deriv.status === 'EXPIRED' ||
      deriv.status === 'REQUIRES_REAUTHORIZATION' ||
      deriv.status === 'RECONNECT_REQUIRED');

  const activeCurrency = deriv.currency || null;
  const activeTypeLabel = deriv.accountType ? deriv.accountType.toUpperCase() : 'UNAVAILABLE';
  const activeBalanceLabel =
    deriv.balance !== null && deriv.balance !== undefined
      ? `${deriv.balance.toFixed(2)} ${activeCurrency || ''}`
      : 'Unavailable';

  return (
    <div className="space-y-4">
      {needsReauth && (
        <div className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 p-3 text-xs text-[#EF4444] flex flex-wrap items-center justify-between gap-2">
          <span>
            Your Deriv session has expired or requires reauthorization ({deriv.status}). Reconnect to resume real-account execution.
          </span>
          <button
            type="button"
            onClick={() => reauthorizeDeriv('/app/trade')}
            className="font-semibold underline cursor-pointer"
          >
            Reauthorize Deriv
          </button>
        </div>
      )}

      {symbolsSource === 'UNAVAILABLE' && (
        <div className="rounded-lg border border-[#F59E0B]/35 bg-[#F59E0B]/10 p-3 text-xs text-[#D97706] dark:text-[#F59E0B]">
          Live Deriv symbol directory is currently unavailable — awaiting live WebSocket `active_symbols`.
        </div>
      )}

      {/* Instrument & Quote Header Bar */}
      <Surface className="p-3 sm:p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <FieldSelect
            aria-label="Trading Instrument"
            value={symbol}
            onChange={(e) => {
              setSymbol(e.target.value);
              setParams({ symbol: e.target.value });
              setProposal(null);
            }}
            className="w-56 font-semibold"
          >
            {symbols.length === 0 ? (
              <option value={symbol}>{symbol}</option>
            ) : (
              symbols.map((s) => (
                <option key={s.symbol} value={s.symbol}>
                  {s.displayName} ({s.symbol})
                </option>
              ))
            )}
          </FieldSelect>

          <div className="font-mono tabular-nums">
            <div className="text-lg font-bold">
              {currentTick ? currentTick.quote.toFixed(4) : 'Awaiting quote'}
            </div>
            {currentTick && (
              <div className={`text-xs ${currentTick.changePct >= 0 ? 'text-[#00B894]' : 'text-[#EF4444]'}`}>
                {currentTick.changePct >= 0 ? '+' : ''}
                {currentTick.changePct.toFixed(3)}%
              </div>
            )}
          </div>

          {rsiLatest !== null && (
            <div className="hidden md:block pl-4 border-l border-[#E5E7EB] dark:border-[#222834] text-xs font-mono">
              <span className="text-[#6B7280] dark:text-[#9CA3AF]">RSI(14): </span>
              <span className="font-semibold">{rsiLatest.toFixed(2)}</span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {[
            { val: '60', label: '1m' },
            { val: '300', label: '5m' },
            { val: '900', label: '15m' },
            { val: '3600', label: '1h' },
          ].map((tf) => (
            <button
              key={tf.val}
              type="button"
              onClick={() => setGranularity(tf.val)}
              className={`rounded-md px-2.5 py-1 text-xs font-mono font-medium cursor-pointer ${
                granularity === tf.val
                  ? 'bg-[#00B894] text-white dark:text-[#0B0E11]'
                  : 'border border-[#E5E7EB] dark:border-[#222834] text-[#6B7280] dark:text-[#9CA3AF]'
              }`}
            >
              {tf.label}
            </button>
          ))}

          <button
            type="button"
            onClick={() => setChartType((c) => (c === 'candles' ? 'line' : 'candles'))}
            className="rounded-md border border-[#E5E7EB] dark:border-[#222834] px-2.5 py-1 text-xs font-medium cursor-pointer"
          >
            {chartType === 'candles' ? 'Candles' : 'Line'}
          </button>

          <button
            type="button"
            onClick={loadCandles}
            aria-label="Refresh candles"
            className="p-1.5 rounded-md border border-[#E5E7EB] dark:border-[#222834] cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </Surface>

      {/* Main Chart + Order Ticket Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <Surface className="lg:col-span-8 p-4 space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[#6B7280] dark:text-[#9CA3AF] mr-1">Indicators:</span>
            {(['SMA20', 'EMA9', 'EMA21', 'BB', 'VWAP'] as const).map((ind) => {
              const active = enabledOverlays.includes(ind);
              return (
                <button
                  key={ind}
                  type="button"
                  onClick={() => toggleOverlay(ind)}
                  className={`rounded px-2 py-0.5 font-mono cursor-pointer border ${
                    active
                      ? 'border-[#00B894] bg-[#00B894]/12 text-[#008A6E] dark:text-[#16C784]'
                      : 'border-[#E5E7EB] dark:border-[#222834] text-[#6B7280] dark:text-[#9CA3AF]'
                  }`}
                >
                  {ind}
                </button>
              );
            })}
          </div>

          {chartError ? (
            <div className="h-[420px] flex flex-col items-center justify-center text-center p-6 border border-dashed border-[#E5E7EB] dark:border-[#222834] rounded-lg">
              <p className="text-sm font-medium text-[#EF4444]">{chartError}</p>
              <button
                type="button"
                onClick={loadCandles}
                className="mt-3 rounded-lg border border-[#E5E7EB] dark:border-[#222834] px-3 py-1.5 text-xs font-medium cursor-pointer"
              >
                Retry Feed
              </button>
            </div>
          ) : candles.length > 0 ? (
            <TradingChart
              candles={candles}
              chartType={chartType}
              overlays={overlays}
              enabledOverlays={enabledOverlays}
              height={420}
              liveTick={currentTick}
              granularitySec={Number(granularity)}
            />
          ) : (
            <div className="h-[420px] flex items-center justify-center text-sm text-[#6B7280]">
              Loading live market candles...
            </div>
          )}
        </Surface>

        {/* Order Execution Ticket */}
        <Surface className="lg:col-span-4 p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-[#E5E7EB] dark:border-[#222834] pb-3">
            <div>
              <h2 className="text-base font-semibold">Order Ticket</h2>
              {deriv.connected && deriv.activeLoginId && (
                <div className="text-[11px] font-mono text-[#6B7280]">{deriv.activeLoginId}</div>
              )}
            </div>
            {deriv.connected ? (
              <span className="text-xs font-mono font-semibold text-[#00B894]">
                {activeTypeLabel} · {activeBalanceLabel}
              </span>
            ) : (
              <Link to="/app/connections" className="text-xs font-semibold text-[#F59E0B] underline">
                Connect Deriv
              </Link>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium mb-1.5">
              Stake ({activeCurrency || 'Account Currency'})
            </label>
            <FieldInput
              type="number"
              min={1}
              step="0.5"
              value={stake}
              onChange={(e) => {
                setStake(Number(e.target.value));
                setProposal(null);
              }}
              className="font-mono"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium mb-1.5">Duration</label>
              <FieldInput
                type="number"
                min={1}
                value={duration}
                onChange={(e) => {
                  setDuration(Number(e.target.value));
                  setProposal(null);
                }}
                className="font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1.5">Unit</label>
              <FieldSelect
                value={durationUnit}
                onChange={(e) => {
                  setDurationUnit(e.target.value as 't' | 's' | 'm');
                  setProposal(null);
                }}
              >
                <option value="t">Ticks</option>
                <option value="s">Seconds</option>
                <option value="m">Minutes</option>
              </FieldSelect>
            </div>
          </div>

          <div className="flex items-center justify-between text-xs text-[#6B7280] dark:text-[#9CA3AF]">
            <span>Authenticated Deriv Quote</span>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => fetchProposal('CALL')}
                className="text-[#00B894] font-semibold hover:underline cursor-pointer"
              >
                Quote Rise
              </button>
              <button
                type="button"
                onClick={() => fetchProposal('PUT')}
                className="text-[#EF4444] font-semibold hover:underline cursor-pointer"
              >
                Quote Fall
              </button>
            </div>
          </div>

          {proposalError && (
            <div className="rounded-lg border border-[#F59E0B]/35 bg-[#F59E0B]/10 p-2.5 text-xs text-[#D97706] dark:text-[#F59E0B]">
              {proposalError}
            </div>
          )}

          {proposal && (
            <div className="rounded-lg bg-[#F7F8FA] dark:bg-[#0B0E11] border border-[#E5E7EB] dark:border-[#222834] p-3 space-y-1.5 text-xs font-mono">
              <div className="flex justify-between">
                <span className="text-[#6B7280]">Stake</span>
                <span>{proposal.stake.toFixed(2)} {proposal.currency}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#6B7280]">App Markup ({proposal.markupPct}%)</span>
                <span>{proposal.markupEstimate.toFixed(2)} {proposal.currency}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#6B7280]">Total Ask Debit</span>
                <span className="font-semibold">{proposal.askPrice.toFixed(2)} {proposal.currency}</span>
              </div>
              <div className="flex justify-between border-t border-[#E5E7EB] dark:border-[#222834] pt-1.5">
                <span className="font-semibold">Quoted Payout</span>
                <span className="font-bold text-[#00B894]">{proposal.payout.toFixed(2)} {proposal.currency}</span>
              </div>
            </div>
          )}

          {orderError && (
            <div className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 p-3 text-xs text-[#EF4444]">
              {orderError}
            </div>
          )}
          {orderNotice && (
            <div className="rounded-lg border border-[#00B894]/35 bg-[#00B894]/10 p-3 text-xs text-[#008A6E] dark:text-[#16C784]">
              {orderNotice}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 pt-1">
            <PrimaryButton
              type="button"
              disabled={executing || !deriv.connected}
              onClick={() => executeOrder('CALL')}
              className="w-full py-3"
            >
              <ArrowUpRight className="w-4 h-4" />
              Rise (CALL)
            </PrimaryButton>
            <DangerButton
              type="button"
              disabled={executing || !deriv.connected}
              onClick={() => executeOrder('PUT')}
              className="w-full py-3"
            >
              <ArrowDownRight className="w-4 h-4" />
              Fall (PUT)
            </DangerButton>
          </div>

          <p className="text-[11px] text-[#6B7280] dark:text-[#9CA3AF]">
            Every order passes independent QUANTIS risk validation prior to reaching your active Deriv account. Quoted debits include any configured platform markup fee.
          </p>
        </Surface>
      </div>

      {/* Open Positions */}
      <Surface className="p-4">
        <h2 className="text-base font-semibold mb-3">Open Positions</h2>
        {openPositions.length === 0 ? (
          <div className="text-sm text-[#6B7280] dark:text-[#9CA3AF] py-4">
            No open contracts on your session.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[#E5E7EB] dark:border-[#222834] text-xs uppercase text-[#6B7280]">
                <tr>
                  <th className="py-2 pr-4">Symbol</th>
                  <th className="py-2 pr-4">Side</th>
                  <th className="py-2 pr-4">Account</th>
                  <th className="py-2 pr-4 text-right">Stake</th>
                  <th className="py-2 pr-4 text-right">Payout</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E7EB] dark:divide-[#222834]">
                {openPositions.map((t) => (
                  <tr key={t.id}>
                    <td className="py-2.5 pr-4 font-mono font-semibold">{t.symbol}</td>
                    <td className="py-2.5 pr-4 font-mono">{t.contractType}</td>
                    <td className="py-2.5 pr-4 font-mono text-xs">{t.accountLoginId} ({t.accountMode.toUpperCase()})</td>
                    <td className="py-2.5 pr-4 text-right font-mono tabular-nums">
                      {t.stake.toFixed(2)} {t.currency || ''}
                    </td>
                    <td className="py-2.5 pr-4 text-right font-mono tabular-nums">
                      {t.payout.toFixed(2)} {t.currency || ''}
                    </td>
                    <td className="py-2.5 pr-4"><StatusText status={t.status} /></td>
                    <td className="py-2.5 text-right">
                      {t.contractId && (
                        <button
                          type="button"
                          onClick={() => sellEarly(t.id)}
                          className="text-xs font-semibold text-[#00B894] hover:underline cursor-pointer"
                        >
                          Sell
                        </button>
                      )}
                    </td>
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
