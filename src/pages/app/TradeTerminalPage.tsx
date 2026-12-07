import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Activity, AlertTriangle, ArrowDownRight, ArrowUpRight, RefreshCw, RotateCcw, ShieldAlert } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { useMarket } from '../../context/MarketContext.tsx';
import { ApiError, apiFetch } from '../../lib/api.ts';
import {
  computeDigitAnalytics,
  formatQuoteWithPip,
  isDigitBarrierRequired,
  type DigitSampleWindow,
} from '../../shared/digitAnalytics.ts';
import type { CandleBar, DerivProposalQuote, QuantisContractType, TradeRecord } from '../../shared/types.ts';
import { TradingChart, type IndicatorOverlayData } from '../../components/charts/TradingChart.tsx';
import { AdvancedDigitAnalysisTools } from '../../components/analytics/AdvancedDigitAnalysisTools.tsx';
import {
  DangerButton,
  FieldInput,
  FieldSelect,
  PrimaryButton,
  SecondaryButton,
  StatusText,
  Surface,
} from '../../components/ui/Primitives.tsx';

const CONTRACT_OPTIONS: Array<{ value: QuantisContractType; label: string; group: 'DIGITS' | 'RISE_FALL' }> = [
  { value: 'DIGITOVER', label: 'Digits Over', group: 'DIGITS' },
  { value: 'DIGITUNDER', label: 'Digits Under', group: 'DIGITS' },
  { value: 'DIGITMATCH', label: 'Digits Matches', group: 'DIGITS' },
  { value: 'DIGITDIFF', label: 'Digits Differs', group: 'DIGITS' },
  { value: 'DIGITEVEN', label: 'Digits Even', group: 'DIGITS' },
  { value: 'DIGITODD', label: 'Digits Odd', group: 'DIGITS' },
  { value: 'CALL', label: 'Rise (CALL)', group: 'RISE_FALL' },
  { value: 'PUT', label: 'Fall (PUT)', group: 'RISE_FALL' },
];

export function TradeTerminalPage() {
  const [params, setParams] = useSearchParams();
  const { deriv, balanceFeedStatus, eligibility, syncDeriv, reauthorizeDeriv } = useAuth();
  const {
    symbols,
    symbolsSource,
    ticks,
    tickHistories,
    gateway,
    subscribeSymbol,
    unsubscribeSymbol,
    subscribeTickHistory,
    resetTickSession,
    isSymbolStale,
  } = useMarket();

  const [symbol, setSymbol] = useState(params.get('symbol') || 'R_100');
  const [granularity, setGranularity] = useState('60');
  const [chartType, setChartType] = useState<'candles' | 'line'>('candles');
  const [enabledOverlays, setEnabledOverlays] = useState<Array<'SMA20' | 'EMA9' | 'EMA21' | 'BB' | 'VWAP'>>(['EMA9', 'EMA21']);

  const [candles, setCandles] = useState<CandleBar[]>([]);
  const [overlays, setOverlays] = useState<IndicatorOverlayData>({});
  const [rsiLatest, setRsiLatest] = useState<number | null>(null);
  const [chartError, setChartError] = useState('');

  // DBTraders Digit Analytics state
  const [sampleWindow, setSampleWindow] = useState<DigitSampleWindow>(100);
  const [analyticsBarrier, setAnalyticsBarrier] = useState<number>(5);
  const [hoveredPointIdx, setHoveredPointIdx] = useState<number | null>(null);

  // Manual Order Ticket state
  const [contractType, setContractType] = useState<QuantisContractType>('DIGITOVER');
  const [barrierDigit, setBarrierDigit] = useState<string>('5');
  const [stake, setStake] = useState(10);
  const [duration, setDuration] = useState(1);
  const [durationUnit, setDurationUnit] = useState<'t' | 's' | 'm'>('t');
  const [confirmPhrase, setConfirmPhrase] = useState('');
  const [proposal, setProposal] = useState<DerivProposalQuote | null>(null);
  const [proposalError, setProposalError] = useState('');
  const [trades, setTrades] = useState<TradeRecord[]>([]);
  const [orderNotice, setOrderNotice] = useState('');
  const [orderError, setOrderError] = useState('');
  const [uncertainOrderLock, setUncertainOrderLock] = useState<string | null>(null);
  const [executing, setExecuting] = useState(false);

  const selectedSymbolMeta = useMemo(
    () => symbols.find((s) => s.symbol === symbol),
    [symbols, symbol]
  );
  const symbolPip = selectedSymbolMeta?.pip ?? 0.01;
  const isSuspended = Boolean(selectedSymbolMeta?.isTradingSuspended);
  const feedStale = gateway.stale || isSymbolStale(symbol);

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
    const unsubHistory = subscribeTickHistory(symbol, 1000);
    loadCandles();
    const id = setInterval(loadCandles, 15_000);
    return () => {
      clearInterval(id);
      unsubHistory();
      unsubscribeSymbol(symbol);
    };
  }, [symbol, granularity, subscribeSymbol, unsubscribeSymbol, subscribeTickHistory, loadCandles]);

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

  const rawHistory = tickHistories[symbol] || [];
  const digitAnalytics = useMemo(
    () =>
      computeDigitAnalytics({
        symbol,
        pip: symbolPip,
        ticks: rawHistory,
        sampleWindow,
      }),
    [symbol, symbolPip, rawHistory, sampleWindow]
  );

  const selectedBarrierStats =
    digitAnalytics.overUnderByBarrier.find((b) => b.barrier === analyticsBarrier) ||
    digitAnalytics.overUnderByBarrier[5];

  const needsBarrier = isDigitBarrierRequired(contractType);
  const isRealAccount = deriv.accountType === 'real';
  const realTradingAllowedByEnv = eligibility ? eligibility.enableRealTrading : false;
  const realPhraseValid =
    !isRealAccount ||
    confirmPhrase.trim() === 'CONFIRM REAL TRADE' ||
    (Boolean(deriv.activeLoginId) && confirmPhrase.trim().toUpperCase() === deriv.activeLoginId!.toUpperCase());

  const fetchProposal = async (targetContract = contractType) => {
    setProposalError('');
    try {
      const res = await apiFetch<{ proposal: DerivProposalQuote }>('/api/trade/proposal', {
        method: 'POST',
        body: JSON.stringify({
          symbol,
          contractType: targetContract,
          stake: Number(stake),
          duration: Number(duration),
          durationUnit,
          ...(isDigitBarrierRequired(targetContract) ? { barrier: barrierDigit } : {}),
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

  const executeOrder = async (targetContract = contractType) => {
    setOrderError('');
    setOrderNotice('');
    if (uncertainOrderLock) {
      setOrderError('Previous order outcome is uncertain. Refresh your trade history and verify Deriv statement before placing another order.');
      return;
    }
    if (isRealAccount && !realTradingAllowedByEnv) {
      setOrderError('Real-money trading is disabled on this environment (ENABLE_REAL_TRADING=false). Switch to DEMO to trade.');
      return;
    }
    if (isRealAccount && !realPhraseValid) {
      setOrderError(`Type "CONFIRM REAL TRADE" or "${deriv.activeLoginId}" to authorize this REAL-account order.`);
      return;
    }

    setExecuting(true);
    try {
      const res = await apiFetch<{ trade: TradeRecord }>('/api/trade/execute', {
        method: 'POST',
        body: JSON.stringify({
          symbol,
          contractType: targetContract,
          stake: Number(stake),
          duration: Number(duration),
          durationUnit,
          ...(isDigitBarrierRequired(targetContract)
            ? { barrier: barrierDigit, targetDigit: Number(barrierDigit) }
            : {}),
          ...(isRealAccount ? { confirmPhrase: confirmPhrase.trim() } : {}),
          accountLoginId: deriv.activeLoginId,
        }),
      });
      setOrderNotice(
        `${targetContract}${isDigitBarrierRequired(targetContract) ? ` (${barrierDigit})` : ''} placed on ${res.trade.symbol} · Contract ${res.trade.contractId || res.trade.id} (${res.trade.accountMode.toUpperCase()} · ${res.trade.accountLoginId}).`
      );
      if (isRealAccount) setConfirmPhrase('');
      await Promise.all([loadTrades(), syncDeriv().catch(() => {})]);
    } catch (err: unknown) {
      if (err instanceof ApiError && err.code === 'REQUIRES_REAUTHORIZATION') {
        setOrderError('Deriv authorization expired. Reauthorize Deriv before placing new orders.');
      } else if (err instanceof ApiError && (err.status === 504 || err.code === 'TRADE_OUTCOME_UNCERTAIN')) {
        const msg = 'Outcome uncertain — check your Deriv statement before retrying.';
        setUncertainOrderLock(msg);
        setOrderError(msg);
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

  const handleSelectContractFromAnalytics = useCallback(
    (nextType: QuantisContractType, nextBarrier?: string) => {
      setContractType(nextType);
      if (nextBarrier !== undefined) {
        setBarrierDigit(nextBarrier);
        const parsedBarrier = Number(nextBarrier);
        if (Number.isInteger(parsedBarrier) && parsedBarrier >= 0 && parsedBarrier <= 9) {
          setAnalyticsBarrier(parsedBarrier);
        }
      }
      setProposal(null);
      setProposalError('');
    },
    []
  );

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

  const formattedCurrentSpot = currentTick
    ? formatQuoteWithPip(currentTick.quote, symbolPip)
    : digitAnalytics.latestFormattedQuote;
  const highlightedLastDigit =
    formattedCurrentSpot && formattedCurrentSpot.length > 0
      ? formattedCurrentSpot.replace(/[^0-9]/g, '').slice(-1)
      : null;

  // Sparkline geometry for last 50 ticks
  const sparkPoints = digitAnalytics.last50Ticks;
  const sparkSvg = useMemo(() => {
    if (sparkPoints.length < 2) return null;
    const width = 420;
    const height = 84;
    const padX = 6;
    const padY = 8;
    const quotes = sparkPoints.map((p) => p.quote);
    const minQ = Math.min(...quotes);
    const maxQ = Math.max(...quotes);
    const span = maxQ - minQ || symbolPip || 0.01;
    const coords = sparkPoints.map((p, idx) => {
      const x = padX + (idx / Math.max(1, sparkPoints.length - 1)) * (width - padX * 2);
      const y = height - padY - ((p.quote - minQ) / span) * (height - padY * 2);
      return { x, y, point: p, idx };
    });
    const polyline = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
    return { width, height, coords, polyline };
  }, [sparkPoints, symbolPip]);

  const hoveredPoint =
    hoveredPointIdx !== null && sparkPoints[hoveredPointIdx]
      ? sparkPoints[hoveredPointIdx]
      : sparkPoints[sparkPoints.length - 1] || null;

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

      {isSuspended && (
        <div className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 p-3 text-xs text-[#EF4444] flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 shrink-0" />
          <span>Market trading is currently suspended on {symbol}. Dependent order actions are disabled.</span>
        </div>
      )}

      {uncertainOrderLock && (
        <div className="rounded-lg border border-[#F59E0B]/45 bg-[#F59E0B]/10 p-3 text-xs text-[#D97706] dark:text-[#F59E0B] flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            {uncertainOrderLock}
          </span>
          <SecondaryButton
            type="button"
            onClick={() => {
              setUncertainOrderLock(null);
              void loadTrades();
              void syncDeriv().catch(() => {});
            }}
            className="px-3 py-1 text-xs"
          >
            Refresh History & Unlock
          </SecondaryButton>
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
              setHoveredPointIdx(null);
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
            <div className="text-lg font-bold flex items-baseline gap-1">
              {formattedCurrentSpot ? (
                <>
                  <span>{formattedCurrentSpot.slice(0, -1)}</span>
                  <span className="inline-block rounded bg-[#00B894]/15 px-1 text-[#008A6E] dark:text-[#16C784]">
                    {formattedCurrentSpot.slice(-1)}
                  </span>
                </>
              ) : (
                'Awaiting quote'
              )}
            </div>
            {currentTick && (
              <div className={`text-xs ${currentTick.changePct >= 0 ? 'text-[#00B894]' : 'text-[#EF4444]'}`}>
                {currentTick.changePct >= 0 ? '+' : ''}
                {currentTick.changePct.toFixed(3)}%
                {feedStale && <span className="ml-2 text-[#F59E0B] font-semibold">STALE</span>}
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
        <div className="lg:col-span-8 space-y-4">
          {/* Candlestick / Line Chart */}
          <Surface className="p-4 space-y-3">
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
              <div className="h-[380px] flex flex-col items-center justify-center text-center p-6 border border-dashed border-[#E5E7EB] dark:border-[#222834] rounded-lg">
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
                height={380}
                liveTick={currentTick}
                granularitySec={Number(granularity)}
              />
            ) : (
              <div className="h-[380px] flex items-center justify-center text-sm text-[#6B7280]">
                Loading live market candles...
              </div>
            )}
          </Surface>

          {/* DBTraders Live Digit Analytics Panel */}
          <Surface className="p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5E7EB] dark:border-[#222834] pb-3">
              <div>
                <h2 className="text-base font-semibold flex items-center gap-2">
                  <Activity className="w-4 h-4 text-[#00B894]" />
                  Live Digit & Tick Analytics
                </h2>
                <p className="text-xs text-[#6B7280] dark:text-[#9CA3AF]">
                  Exact pip-formatted stream ({digitAnalytics.decimalPlaces} dp) · {digitAnalytics.sampleSizeActual} / {digitAnalytics.sampleSizeRequested} real ticks
                  {highlightedLastDigit !== null ? ` · Last digit: ${highlightedLastDigit}` : ''}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {feedStale && (
                  <span className="rounded px-2 py-0.5 text-[11px] font-mono font-semibold bg-[#F59E0B]/15 text-[#D97706] dark:text-[#F59E0B]">
                    FEED STALE
                  </span>
                )}
                {([100, 200, 500, 1000] as DigitSampleWindow[]).map((win) => (
                  <button
                    key={win}
                    type="button"
                    onClick={() => setSampleWindow(win)}
                    className={`rounded-md px-2 py-1 text-xs font-mono cursor-pointer ${
                      sampleWindow === win
                        ? 'bg-[#00B894] text-white dark:text-[#0B0E11] font-semibold'
                        : 'border border-[#E5E7EB] dark:border-[#222834] text-[#6B7280] dark:text-[#9CA3AF]'
                    }`}
                  >
                    {win}t
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => resetTickSession(symbol)}
                  className="inline-flex items-center gap-1 rounded-md border border-[#E5E7EB] dark:border-[#222834] px-2.5 py-1 text-xs font-medium hover:border-[#00B894] cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" /> Reset Session
                </button>
              </div>
            </div>

            {digitAnalytics.sampleSizeActual === 0 ? (
              <div className="py-6 text-center text-xs text-[#6B7280]">
                Awaiting real tick history for {symbol} from Deriv WebSocket...
              </div>
            ) : (
              <>
                {/* 0-9 Digit Distribution Bars */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between text-xs">
                    <span className="font-semibold">Digit Frequency (0–9)</span>
                    <span className="font-mono text-[#6B7280]">
                      {digitAnalytics.highestCount === digitAnalytics.lowestCount
                        ? 'Uniform distribution (all digits tied)'
                        : `Highest: ${digitAnalytics.highestDigits.join(', ')} (${digitAnalytics.bins[digitAnalytics.highestDigits[0]]?.pct}%) · Lowest: ${digitAnalytics.lowestDigits.join(', ')} (${digitAnalytics.bins[digitAnalytics.lowestDigits[0]]?.pct}%)`}
                    </span>
                  </div>
                  <div className="grid grid-cols-5 sm:grid-cols-10 gap-2">
                    {digitAnalytics.bins.map((bin) => {
                      const barColor = bin.isHighest
                        ? 'bg-[#00B894]'
                        : bin.isLowest
                          ? 'bg-[#EF4444]'
                          : 'bg-[#6B7280]/40 dark:bg-[#9CA3AF]/35';
                      const ringClass =
                        bin.digit === digitAnalytics.latestDigit
                          ? 'border-[#00B894] bg-[#00B894]/8'
                          : 'border-[#E5E7EB] dark:border-[#222834]';
                      return (
                        <button
                          key={bin.digit}
                          type="button"
                          onClick={() => {
                            setAnalyticsBarrier(bin.digit);
                            setBarrierDigit(String(bin.digit));
                            setProposal(null);
                          }}
                          className={`rounded-lg border p-2 text-center transition-colors cursor-pointer ${ringClass}`}
                        >
                          <div className="text-xs font-mono font-bold">{bin.digit}</div>
                          <div className="mt-1.5 h-12 flex items-end justify-center">
                            <div
                              className={`w-4 rounded-t ${barColor}`}
                              style={{ height: `${Math.max(8, Math.min(100, bin.pct * 4))}%` }}
                            />
                          </div>
                          <div className="mt-1 text-[11px] font-mono tabular-nums font-semibold">
                            {bin.pct.toFixed(1)}%
                          </div>
                          <div className="text-[10px] font-mono text-[#6B7280]">{bin.count}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Parity, Rise/Fall, Over/Under Analytics Row */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {/* Over/Under/Equal per barrier */}
                  <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] p-3 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold">Over / Under Barrier</span>
                      <select
                        aria-label="Analytics Barrier Digit"
                        value={analyticsBarrier}
                        onChange={(e) => setAnalyticsBarrier(Number(e.target.value))}
                        className="rounded border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] px-1.5 py-0.5 font-mono text-xs"
                      >
                        {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => (
                          <option key={d} value={d}>Digit {d}</option>
                        ))}
                      </select>
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-center font-mono text-xs">
                      <div className="rounded bg-[#00B894]/10 p-1.5">
                        <div className="text-[10px] text-[#6B7280]">OVER &gt;{analyticsBarrier}</div>
                        <div className="font-bold text-[#00B894]">{selectedBarrierStats.overPct.toFixed(1)}%</div>
                      </div>
                      <div className="rounded bg-[#6B7280]/10 p-1.5">
                        <div className="text-[10px] text-[#6B7280]">EQUAL ={analyticsBarrier}</div>
                        <div className="font-bold">{selectedBarrierStats.equalPct.toFixed(1)}%</div>
                      </div>
                      <div className="rounded bg-[#EF4444]/10 p-1.5">
                        <div className="text-[10px] text-[#6B7280]">UNDER &lt;{analyticsBarrier}</div>
                        <div className="font-bold text-[#EF4444]">{selectedBarrierStats.underPct.toFixed(1)}%</div>
                      </div>
                    </div>
                  </div>

                  {/* Even / Odd */}
                  <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] p-3 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold">Even / Odd Balance</span>
                      <span className="font-mono text-[11px] text-[#6B7280]">
                        Streak: {digitAnalytics.parityStreak.current} × {digitAnalytics.parityStreak.length}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-center font-mono text-xs">
                      <div className="rounded bg-[#00B894]/10 p-1.5">
                        <div className="text-[10px] text-[#6B7280]">EVEN ({digitAnalytics.evenCount})</div>
                        <div className="font-bold text-[#00B894]">{digitAnalytics.evenPct.toFixed(1)}%</div>
                      </div>
                      <div className="rounded bg-[#F59E0B]/10 p-1.5">
                        <div className="text-[10px] text-[#6B7280]">ODD ({digitAnalytics.oddCount})</div>
                        <div className="font-bold text-[#D97706] dark:text-[#F59E0B]">{digitAnalytics.oddPct.toFixed(1)}%</div>
                      </div>
                    </div>
                  </div>

                  {/* Rise / Fall / Unchanged */}
                  <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] p-3 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold">Tick Rise / Fall</span>
                      <span className="font-mono text-[11px] text-[#6B7280]">
                        Streak: {digitAnalytics.directionStreak.current} × {digitAnalytics.directionStreak.length}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-center font-mono text-xs">
                      <div className="rounded bg-[#00B894]/10 p-1.5">
                        <div className="text-[10px] text-[#6B7280]">RISE</div>
                        <div className="font-bold text-[#00B894]">{digitAnalytics.risePct.toFixed(1)}%</div>
                      </div>
                      <div className="rounded bg-[#6B7280]/10 p-1.5">
                        <div className="text-[10px] text-[#6B7280]">FLAT</div>
                        <div className="font-bold">{digitAnalytics.unchangedPct.toFixed(1)}%</div>
                      </div>
                      <div className="rounded bg-[#EF4444]/10 p-1.5">
                        <div className="text-[10px] text-[#6B7280]">FALL</div>
                        <div className="font-bold text-[#EF4444]">{digitAnalytics.fallPct.toFixed(1)}%</div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Last-20 Strips & Last-50-Tick Sparkline */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
                  <div className="lg:col-span-6 space-y-2">
                    <div className="text-xs font-semibold">Last 20 Digits</div>
                    <div className="flex flex-wrap gap-1 font-mono text-xs">
                      {digitAnalytics.last20Digits.map((d, idx) => (
                        <span
                          key={`${d.epoch}-${idx}`}
                          title={`${d.quote} (${d.parity})`}
                          className={`w-6 h-6 rounded flex items-center justify-center font-bold ${
                            d.parity === 'EVEN'
                              ? 'bg-[#00B894]/15 text-[#008A6E] dark:text-[#16C784]'
                              : 'bg-[#F59E0B]/15 text-[#D97706] dark:text-[#F59E0B]'
                          }`}
                        >
                          {d.digit}
                        </span>
                      ))}
                    </div>
                    <div className="text-xs font-semibold pt-1">Last Direction Moves</div>
                    <div className="flex flex-wrap gap-1 font-mono text-[10px]">
                      {digitAnalytics.last20Moves.map((m, idx) => (
                        <span
                          key={idx}
                          className={`w-5 h-5 rounded flex items-center justify-center font-bold ${
                            m === 'RISE'
                              ? 'bg-[#00B894]/15 text-[#00B894]'
                              : m === 'FALL'
                                ? 'bg-[#EF4444]/15 text-[#EF4444]'
                                : 'bg-[#6B7280]/15 text-[#6B7280]'
                          }`}
                        >
                          {m === 'RISE' ? 'R' : m === 'FALL' ? 'F' : '='}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="lg:col-span-6 rounded-lg border border-[#E5E7EB] dark:border-[#222834] p-3">
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="font-semibold">Last 50 Ticks Sequence</span>
                      {hoveredPoint && (
                        <span className="font-mono text-[#00B894]">
                          {hoveredPoint.formattedQuote} · Digit {hoveredPoint.lastDigit}
                        </span>
                      )}
                    </div>
                    {sparkSvg ? (
                      <svg
                        viewBox={`0 0 ${sparkSvg.width} ${sparkSvg.height}`}
                        className="w-full h-20 overflow-visible"
                        onMouseLeave={() => setHoveredPointIdx(null)}
                      >
                        <polyline
                          fill="none"
                          stroke="#00B894"
                          strokeWidth="1.75"
                          points={sparkSvg.polyline}
                        />
                        {sparkSvg.coords.map((c) => (
                          <circle
                            key={c.idx}
                            cx={c.x}
                            cy={c.y}
                            r={hoveredPointIdx === c.idx ? 4 : 2.3}
                            fill={
                              c.point.move === 'RISE'
                                ? '#00B894'
                                : c.point.move === 'FALL'
                                  ? '#EF4444'
                                  : '#9CA3AF'
                            }
                            className="cursor-pointer"
                            onMouseEnter={() => setHoveredPointIdx(c.idx)}
                          />
                        ))}
                      </svg>
                    ) : (
                      <div className="h-20 flex items-center justify-center text-xs text-[#6B7280]">
                        Awaiting more ticks...
                      </div>
                    )}
                  </div>
                </div>

                {/* Advanced Options Digit Analysis Tools */}
                <AdvancedDigitAnalysisTools
                  digitAnalytics={digitAnalytics}
                  analyticsBarrier={analyticsBarrier}
                  onChangeBarrier={setAnalyticsBarrier}
                  onSelectContract={handleSelectContractFromAnalytics}
                  currentProposal={proposal}
                  currentStake={stake}
                />
              </>
            )}
          </Surface>
        </div>

        {/* Manual Order Execution Ticket */}
        <Surface className="lg:col-span-4 p-5 space-y-4 h-fit">
          <div className="flex items-center justify-between border-b border-[#E5E7EB] dark:border-[#222834] pb-3">
            <div>
              <h2 className="text-base font-semibold">Order Ticket</h2>
              {deriv.connected && deriv.activeLoginId && (
                <div className="text-[11px] font-mono text-[#6B7280]">
                  {deriv.activeLoginId} · {balanceFeedStatus}
                </div>
              )}
            </div>
            {deriv.connected ? (
              <span
                className={`text-xs font-mono font-semibold ${
                  isRealAccount ? 'text-[#00B894]' : 'text-[#D97706] dark:text-[#F59E0B]'
                }`}
              >
                {activeTypeLabel} · {activeBalanceLabel}
              </span>
            ) : (
              <Link to="/app/connections" className="text-xs font-semibold text-[#F59E0B] underline">
                Connect Deriv
              </Link>
            )}
          </div>

          {isRealAccount && (
            <div
              className={`rounded-lg border p-2.5 text-xs ${
                realTradingAllowedByEnv
                  ? 'border-[#00B894]/35 bg-[#00B894]/8 text-[#111827] dark:text-[#F5F7FA]'
                  : 'border-[#EF4444]/35 bg-[#EF4444]/10 text-[#EF4444]'
              }`}
            >
              <div className="font-semibold">
                REAL Account Mode {realTradingAllowedByEnv ? '· Enabled' : '· Server Disabled'}
              </div>
              {!realTradingAllowedByEnv ? (
                <div className="mt-0.5 text-[11px]">
                  `ENABLE_REAL_TRADING` is off on the server. Switch to your DEMO account to trade.
                </div>
              ) : (
                <div className="mt-2 space-y-1">
                  <label className="block text-[11px] text-[#6B7280] dark:text-[#9CA3AF]">
                    Type <span className="font-mono font-bold">CONFIRM REAL TRADE</span> or{' '}
                    <span className="font-mono font-bold">{deriv.activeLoginId}</span> to authorize:
                  </label>
                  <FieldInput
                    value={confirmPhrase}
                    onChange={(e) => setConfirmPhrase(e.target.value)}
                    placeholder="CONFIRM REAL TRADE"
                    className="font-mono text-xs"
                  />
                </div>
              )}
            </div>
          )}

          <div>
            <label className="block text-xs font-medium mb-1.5">Contract Type</label>
            <FieldSelect
              aria-label="Contract Type"
              value={contractType}
              onChange={(e) => {
                setContractType(e.target.value as QuantisContractType);
                setProposal(null);
              }}
            >
              <optgroup label="Digits Contracts">
                {CONTRACT_OPTIONS.filter((o) => o.group === 'DIGITS').map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </optgroup>
              <optgroup label="Rise / Fall Contracts">
                {CONTRACT_OPTIONS.filter((o) => o.group === 'RISE_FALL').map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </optgroup>
            </FieldSelect>
          </div>

          {needsBarrier && (
            <div>
              <label className="block text-xs font-medium mb-1.5">Prediction / Barrier Digit (0–9)</label>
              <div className="grid grid-cols-5 gap-1.5">
                {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => {
                      setBarrierDigit(String(d));
                      setAnalyticsBarrier(d);
                      setProposal(null);
                    }}
                    className={`rounded-md py-1.5 font-mono text-xs font-bold cursor-pointer border ${
                      barrierDigit === String(d)
                        ? 'border-[#00B894] bg-[#00B894] text-white dark:text-[#0B0E11]'
                        : 'border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11]'
                    }`}
                  >
                    {d}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium mb-1.5">
              Stake ({activeCurrency || 'Account Currency'})
            </label>
            <FieldInput
              type="number"
              min={0.35}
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
            <button
              type="button"
              disabled={isSuspended || !deriv.connected}
              onClick={() => fetchProposal(contractType)}
              className="text-[#00B894] font-semibold hover:underline cursor-pointer disabled:opacity-40"
            >
              Get Live Proposal
            </button>
          </div>

          {proposalError && (
            <div className="rounded-lg border border-[#F59E0B]/35 bg-[#F59E0B]/10 p-2.5 text-xs text-[#D97706] dark:text-[#F59E0B]">
              {proposalError}
            </div>
          )}

          {proposal && (
            <div className="rounded-lg bg-[#F7F8FA] dark:bg-[#0B0E11] border border-[#E5E7EB] dark:border-[#222834] p-3 space-y-1.5 text-xs font-mono">
              {proposal.longcode && (
                <div className="text-[11px] font-sans text-[#6B7280] dark:text-[#9CA3AF] pb-1 border-b border-[#E5E7EB] dark:border-[#222834]">
                  {proposal.longcode}
                </div>
              )}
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

          {contractType === 'CALL' || contractType === 'PUT' ? (
            <div className="grid grid-cols-2 gap-3 pt-1">
              <PrimaryButton
                type="button"
                disabled={
                  executing ||
                  !deriv.connected ||
                  isSuspended ||
                  Boolean(uncertainOrderLock) ||
                  (isRealAccount && (!realTradingAllowedByEnv || !realPhraseValid))
                }
                onClick={() => executeOrder('CALL')}
                className="w-full py-3"
              >
                <ArrowUpRight className="w-4 h-4" />
                Rise (CALL)
              </PrimaryButton>
              <DangerButton
                type="button"
                disabled={
                  executing ||
                  !deriv.connected ||
                  isSuspended ||
                  Boolean(uncertainOrderLock) ||
                  (isRealAccount && (!realTradingAllowedByEnv || !realPhraseValid))
                }
                onClick={() => executeOrder('PUT')}
                className="w-full py-3"
              >
                <ArrowDownRight className="w-4 h-4" />
                Fall (PUT)
              </DangerButton>
            </div>
          ) : (
            <PrimaryButton
              type="button"
              disabled={
                executing ||
                !deriv.connected ||
                isSuspended ||
                Boolean(uncertainOrderLock) ||
                (isRealAccount && (!realTradingAllowedByEnv || !realPhraseValid))
              }
              onClick={() => executeOrder(contractType)}
              className="w-full py-3"
            >
              {executing
                ? 'Submitting Order...'
                : `Buy ${CONTRACT_OPTIONS.find((o) => o.value === contractType)?.label || contractType}${needsBarrier ? ` (${barrierDigit})` : ''}`}
            </PrimaryButton>
          )}

          <p className="text-[11px] text-[#6B7280] dark:text-[#9CA3AF]">
            Orders execute strictly against your selected Deriv {activeTypeLabel} account after QUANTIS risk validation.
          </p>
        </Surface>
      </div>

      {/* History & Reconciliation Table */}
      <Surface className="p-4">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-base font-semibold">
            Open Positions & Contract Reconciliation ({openPositions.length} open / {trades.length} total)
          </h2>
          <button
            type="button"
            onClick={() => void loadTrades()}
            className="text-xs font-semibold text-[#00B894] hover:underline cursor-pointer"
          >
            Refresh History
          </button>
        </div>
        {trades.length === 0 ? (
          <div className="text-sm text-[#6B7280] dark:text-[#9CA3AF] py-4">
            No orders executed on your session yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono">
              <thead className="border-b border-[#E5E7EB] dark:border-[#222834] uppercase text-[#6B7280]">
                <tr>
                  <th className="py-2 pr-3">Time</th>
                  <th className="py-2 pr-3">Symbol</th>
                  <th className="py-2 pr-3">Contract</th>
                  <th className="py-2 pr-3">Contract ID</th>
                  <th className="py-2 pr-3">Account</th>
                  <th className="py-2 pr-3 text-right">Stake / Buy</th>
                  <th className="py-2 pr-3 text-right">Payout</th>
                  <th className="py-2 pr-3 text-right">Net P&L</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Reconciled</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E7EB] dark:divide-[#222834]">
                {trades.slice(0, 30).map((t) => (
                  <tr key={t.id}>
                    <td className="py-2.5 pr-3 whitespace-nowrap">{new Date(t.openedAt).toLocaleTimeString()}</td>
                    <td className="py-2.5 pr-3 font-semibold">{t.symbol}</td>
                    <td className="py-2.5 pr-3">
                      {t.contractType}
                      {t.barrier !== undefined && t.barrier !== null ? ` (${t.barrier})` : ''}
                    </td>
                    <td className="py-2.5 pr-3 text-[#6B7280]">{t.contractId || '—'}</td>
                    <td className="py-2.5 pr-3">{t.accountLoginId} ({t.accountMode.toUpperCase()})</td>
                    <td className="py-2.5 pr-3 text-right tabular-nums">
                      {(t.buyPrice ?? t.stake).toFixed(2)} {t.currency || ''}
                    </td>
                    <td className="py-2.5 pr-3 text-right tabular-nums">
                      {t.payout.toFixed(2)} {t.currency || ''}
                    </td>
                    <td
                      className={`py-2.5 pr-3 text-right font-semibold tabular-nums ${
                        t.profit > 0 ? 'text-[#00B894]' : t.profit < 0 ? 'text-[#EF4444]' : ''
                      }`}
                    >
                      {t.profit >= 0 ? '+' : ''}
                      {t.profit.toFixed(2)} {t.currency || ''}
                    </td>
                    <td className="py-2.5 pr-3"><StatusText status={t.status} /></td>
                    <td className="py-2.5 pr-3 text-[#6B7280] whitespace-nowrap">
                      {t.reconciledAt
                        ? new Date(t.reconciledAt).toLocaleTimeString()
                        : t.settledAt
                          ? new Date(t.settledAt).toLocaleTimeString()
                          : 'Pending'}
                    </td>
                    <td className="py-2.5 text-right">
                      {t.status === 'OPEN' && t.contractId && (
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
