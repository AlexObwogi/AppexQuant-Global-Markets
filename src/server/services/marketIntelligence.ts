import type {
  MarketAlertRule,
  SignalRecord,
  SmartScanResult,
} from '../../shared/types.ts';
import { derivGateway } from '../deriv/gateway.ts';
import { store } from '../store/persistence.ts';
import { generateId } from './crypto.ts';
import {
  computeATR,
  computeEMA,
  computeMACD,
  computeRSI,
  computeSMA,
} from './indicators.ts';

function lastNonNull(arr: Array<number | null>): number | null {
  for (let i = arr.length - 1; i >= 0; i--) {
    if (arr[i] !== null && Number.isFinite(arr[i]!)) return arr[i]!;
  }
  return null;
}

export async function scanSingleInstrument(
  symbol: string,
  granularity = 60
): Promise<SmartScanResult> {
  const meta = derivGateway.getActiveSymbols().find((s) => s.symbol === symbol);
  const tick = derivGateway.getTick(symbol);
  const gatewayStatus = derivGateway.getStatus();
  const displayName = meta?.displayName || symbol;
  const marketDisplayName = meta?.marketDisplayName || 'Derived';
  const scannedAt = new Date().toISOString();

  await derivGateway.ensureSymbolSubscribed(symbol).catch(() => {});
  const { candles, source } = await derivGateway.getCandles(symbol, granularity, 80);

  if (source === 'UNAVAILABLE' || candles.length < 30) {
    return {
      symbol,
      displayName,
      marketDisplayName,
      timeframe: `${granularity}s`,
      quote: tick?.quote ?? null,
      classification: gatewayStatus.stale ? 'Stale data' : 'Insufficient data',
      summary:
        source === 'UNAVAILABLE'
          ? 'Live historical candles are currently unavailable from Deriv WebSocket.'
          : `Only ${candles.length} closed candle(s) retrieved; minimum 30 required for reliable indicator evaluation.`,
      invalidationLevel: null,
      indicators: {
        rsi14: null,
        ema9: null,
        ema21: null,
        sma20: null,
        atr14: null,
        macdHistogram: null,
      },
      scannedAt,
    };
  }

  const closes = candles.map((c) => c.close);
  const rsi14 = lastNonNull(computeRSI(closes, 14));
  const ema9Series = computeEMA(closes, 9);
  const ema21Series = computeEMA(closes, 21);
  const sma20Series = computeSMA(closes, 20);
  const atrSeries = computeATR(candles, 14);
  const macd = computeMACD(closes);

  const ema9 = lastNonNull(ema9Series);
  const ema21 = lastNonNull(ema21Series);
  const sma20 = lastNonNull(sma20Series);
  const atr14 = lastNonNull(atrSeries);
  const macdHistogram = lastNonNull(macd.histogram);
  const latestClose = closes[closes.length - 1];
  const quote = tick?.quote ?? latestClose;
  const symbolStale =
    derivGateway.isSymbolStale(symbol) &&
    !(tick && Date.now() - tick.receivedAt <= 20_000);

  if (symbolStale) {
    return {
      symbol,
      displayName,
      marketDisplayName,
      timeframe: `${granularity}s`,
      quote,
      classification: 'Stale data',
      summary: 'Last live tick is older than 20s; technical readings reflect the latest cached candles.',
      invalidationLevel: null,
      indicators: {
        rsi14: rsi14 !== null ? Number(rsi14.toFixed(2)) : null,
        ema9: ema9 !== null ? Number(ema9.toFixed(4)) : null,
        ema21: ema21 !== null ? Number(ema21.toFixed(4)) : null,
        sma20: sma20 !== null ? Number(sma20.toFixed(4)) : null,
        atr14: atr14 !== null ? Number(atr14.toFixed(4)) : null,
        macdHistogram: macdHistogram !== null ? Number(macdHistogram.toFixed(5)) : null,
      },
      scannedAt,
    };
  }

  let classification: SmartScanResult['classification'] = 'Neutral';
  const reasons: string[] = [];
  let invalidationLevel: number | null = null;

  const bullEma = ema9 !== null && ema21 !== null && ema9 > ema21;
  const bearEma = ema9 !== null && ema21 !== null && ema9 < ema21;
  const bullRsi = rsi14 !== null && rsi14 >= 52 && rsi14 <= 72;
  const bearRsi = rsi14 !== null && rsi14 <= 48 && rsi14 >= 28;
  const oversoldBounce = rsi14 !== null && rsi14 < 30;
  const overboughtFade = rsi14 !== null && rsi14 > 70;
  const bullMacd = macdHistogram !== null && macdHistogram > 0;
  const bearMacd = macdHistogram !== null && macdHistogram < 0;

  if ((bullEma && (bullRsi || bullMacd)) || (oversoldBounce && bullMacd)) {
    classification = 'Bullish';
    if (bullEma) reasons.push(`EMA(9) (${ema9!.toFixed(2)}) above EMA(21) (${ema21!.toFixed(2)})`);
    if (rsi14 !== null) reasons.push(`RSI(14) at ${rsi14.toFixed(1)}`);
    if (bullMacd) reasons.push('positive MACD histogram');
    invalidationLevel = atr14 !== null ? Number((latestClose - atr14 * 1.5).toFixed(4)) : null;
  } else if ((bearEma && (bearRsi || bearMacd)) || (overboughtFade && bearMacd)) {
    classification = 'Bearish';
    if (bearEma) reasons.push(`EMA(9) (${ema9!.toFixed(2)}) below EMA(21) (${ema21!.toFixed(2)})`);
    if (rsi14 !== null) reasons.push(`RSI(14) at ${rsi14.toFixed(1)}`);
    if (bearMacd) reasons.push('negative MACD histogram');
    invalidationLevel = atr14 !== null ? Number((latestClose + atr14 * 1.5).toFixed(4)) : null;
  } else {
    reasons.push('mixed trend alignment across EMA(9/21) and MACD');
    if (rsi14 !== null) reasons.push(`RSI(14) neutral at ${rsi14.toFixed(1)}`);
  }

  return {
    symbol,
    displayName,
    marketDisplayName,
    timeframe: `${granularity}s`,
    quote: Number(quote.toFixed(meta && meta.pip < 0.001 ? 4 : 2)),
    classification,
    summary: `Observed ${reasons.join(', ')}.`,
    invalidationLevel,
    indicators: {
      rsi14: rsi14 !== null ? Number(rsi14.toFixed(2)) : null,
      ema9: ema9 !== null ? Number(ema9.toFixed(4)) : null,
      ema21: ema21 !== null ? Number(ema21.toFixed(4)) : null,
      sma20: sma20 !== null ? Number(sma20.toFixed(4)) : null,
      atr14: atr14 !== null ? Number(atr14.toFixed(4)) : null,
      macdHistogram: macdHistogram !== null ? Number(macdHistogram.toFixed(5)) : null,
    },
    scannedAt,
  };
}

export async function runSmartScan(params?: {
  symbols?: string[];
  granularity?: number;
}): Promise<{
  results: SmartScanResult[];
  gatewayState: string;
  stale: boolean;
  scannedAt: string;
}> {
  const defaultTargets = ['R_100', 'R_75', '1HZ100V', 'frxEURUSD', 'frxXAUUSD', 'cryBTCUSD'];
  const list = (params?.symbols && params.symbols.length > 0 ? params.symbols : defaultTargets).slice(0, 10);
  const granularity = params?.granularity || 60;
  const results = await Promise.all(list.map((sym) => scanSingleInstrument(sym, granularity)));
  const status = derivGateway.getStatus();

  return {
    results,
    gatewayState: status.state,
    stale: status.stale,
    scannedAt: new Date().toISOString(),
  };
}

export async function evaluateSignalsLifecycle(granularity = 60): Promise<SignalRecord[]> {
  const targets = ['R_100', 'R_75', '1HZ100V', 'frxEURUSD', 'frxXAUUSD', 'cryBTCUSD'];
  const scans = await Promise.all(targets.map((s) => scanSingleInstrument(s, granularity)));
  const existing = store.listSignals();
  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  // Advance or expire existing signals
  for (const sig of existing) {
    if (sig.state === 'INVALIDATED' || sig.state === 'EXPIRED' || sig.state === 'COMPLETED') {
      continue;
    }
    if (now > new Date(sig.expiresAt).getTime()) {
      store.upsertSignal({ ...sig, state: 'EXPIRED', updatedAt: nowIso });
      continue;
    }
    const match = scans.find((sc) => sc.symbol === sig.symbol);
    if (!match || match.quote === null) continue;

    if (
      sig.invalidationLevel !== undefined &&
      ((sig.direction === 'CALL' && match.quote <= sig.invalidationLevel) ||
        (sig.direction === 'PUT' && match.quote >= sig.invalidationLevel))
    ) {
      store.upsertSignal({ ...sig, state: 'INVALIDATED', updatedAt: nowIso });
      continue;
    }

    if (sig.state === 'DETECTED' && match.classification === sig.classification) {
      store.upsertSignal({ ...sig, state: 'CONFIRMED', updatedAt: nowIso });
    } else if (sig.state === 'CONFIRMED' && match.classification === sig.classification) {
      store.upsertSignal({ ...sig, state: 'ACTIVE', updatedAt: nowIso });
    } else if (
      sig.state === 'ACTIVE' &&
      sig.entryPrice &&
      sig.indicators.atr14 &&
      ((sig.direction === 'CALL' && match.quote >= sig.entryPrice + sig.indicators.atr14) ||
        (sig.direction === 'PUT' && match.quote <= sig.entryPrice - sig.indicators.atr14))
    ) {
      store.upsertSignal({ ...sig, state: 'COMPLETED', updatedAt: nowIso });
    }
  }

  // Emit new DETECTED signals when directional conditions trigger without duplicating active symbol+direction
  const latestAll = store.listSignals();
  for (const scan of scans) {
    if (scan.classification !== 'Bullish' && scan.classification !== 'Bearish') continue;
    const direction = scan.classification === 'Bullish' ? 'CALL' : 'PUT';
    const hasOpen = latestAll.some(
      (s) =>
        s.symbol === scan.symbol &&
        s.direction === direction &&
        (s.state === 'DETECTED' || s.state === 'CONFIRMED' || s.state === 'ACTIVE')
    );
    if (!hasOpen && scan.quote !== null) {
      const ruleName =
        scan.indicators.ema9 !== null && scan.indicators.ema21 !== null
          ? 'EMA 9/21 + RSI/MACD Alignment'
          : 'RSI / MACD Momentum';
      store.upsertSignal({
        id: generateId('sig'),
        symbol: scan.symbol,
        displayName: scan.displayName,
        timeframe: scan.timeframe,
        direction,
        classification: scan.classification,
        state: 'DETECTED',
        ruleName,
        rationale: scan.summary,
        entryPrice: scan.quote,
        invalidationLevel: scan.invalidationLevel ?? undefined,
        indicators: {
          rsi14: scan.indicators.rsi14,
          ema9: scan.indicators.ema9,
          ema21: scan.indicators.ema21,
          macdHist: scan.indicators.macdHistogram,
          atr14: scan.indicators.atr14,
        },
        detectedAt: nowIso,
        updatedAt: nowIso,
        expiresAt: new Date(now + 45 * 60 * 1000).toISOString(),
      });
    }
  }

  return store.listSignals();
}

export function isWithinQuietHours(userId: string, now = new Date()): boolean {
  const prefs = store.getPreferences(userId);
  if (!prefs.quietHoursEnabled) return false;
  const start = prefs.quietStartUtc ?? 22;
  const end = prefs.quietEndUtc ?? 6;
  const hour = now.getUTCHours();
  return start <= end ? hour >= start && hour < end : hour >= start || hour < end;
}

export async function evaluateMarketAlertsForUser(userId: string): Promise<{
  alerts: MarketAlertRule[];
  triggeredCount: number;
}> {
  const alerts = store.listMarketAlerts(userId);
  let triggeredCount = 0;
  const quiet = isWithinQuietHours(userId);

  for (const alert of alerts) {
    if (!alert.active) continue;
    const tick = derivGateway.getTick(alert.symbol);
    const symbolStale =
      derivGateway.isSymbolStale(alert.symbol) &&
      !(tick && Date.now() - tick.receivedAt <= 20_000);
    if (symbolStale) continue;

    let met = false;
    let detail = '';

    if (alert.conditionType === 'PRICE_ABOVE' && tick && tick.quote >= alert.threshold) {
      met = true;
      detail = `${alert.symbol} reached ${tick.quote.toFixed(4)} (>= ${alert.threshold}).`;
    } else if (alert.conditionType === 'PRICE_BELOW' && tick && tick.quote <= alert.threshold) {
      met = true;
      detail = `${alert.symbol} dropped to ${tick.quote.toFixed(4)} (<= ${alert.threshold}).`;
    } else if (
      alert.conditionType === 'RSI_ABOVE' ||
      alert.conditionType === 'RSI_BELOW' ||
      alert.conditionType === 'VOLATILITY_SPIKE'
    ) {
      const scan = await scanSingleInstrument(alert.symbol, 60);
      const rsi = scan.indicators.rsi14;
      const atr = scan.indicators.atr14;
      if (alert.conditionType === 'RSI_ABOVE' && rsi !== null && rsi >= alert.threshold) {
        met = true;
        detail = `${alert.symbol} RSI(14) reached ${rsi.toFixed(2)} (>= ${alert.threshold}).`;
      } else if (alert.conditionType === 'RSI_BELOW' && rsi !== null && rsi <= alert.threshold) {
        met = true;
        detail = `${alert.symbol} RSI(14) fell to ${rsi.toFixed(2)} (<= ${alert.threshold}).`;
      } else if (
        alert.conditionType === 'VOLATILITY_SPIKE' &&
        atr !== null &&
        scan.quote &&
        (atr / scan.quote) * 100 >= alert.threshold
      ) {
        met = true;
        detail = `${alert.symbol} ATR volatility reached ${((atr / scan.quote) * 100).toFixed(3)}% (>= ${alert.threshold}%).`;
      }
    }

    if (met) {
      const recentlyTriggered =
        alert.lastTriggeredAt && Date.now() - new Date(alert.lastTriggeredAt).getTime() < 5 * 60 * 1000;
      if (!recentlyTriggered) {
        triggeredCount += 1;
        store.saveMarketAlert({
          ...alert,
          lastTriggeredAt: new Date().toISOString(),
        });
        if (!quiet) {
          store.addNotification(
            userId,
            'RISK_ALERT',
            `Market Alert: ${alert.symbol}`,
            detail
          );
        }
      }
    }
  }

  return { alerts: store.listMarketAlerts(userId), triggeredCount };
}

export async function generateDailyBriefing(userId?: string) {
  const gateway = derivGateway.getStatus();
  const defaultTargets = ['R_100', 'R_75', '1HZ100V', 'frxEURUSD', 'frxXAUUSD', 'cryBTCUSD'];
  const watchlist = userId ? store.getWatchlist(userId).slice(0, 5) : defaultTargets.slice(0, 5);
  const scans = await runSmartScan({ symbols: watchlist, granularity: 60 });
  const trades = userId ? store.listTrades(userId) : [];
  const today = new Date().toISOString().slice(0, 10);
  const todayTrades = trades.filter((t) => t.openedAt.startsWith(today));
  const todayPnl = todayTrades.reduce((sum, t) => sum + t.profit, 0);
  const bots = userId ? store.listBots(userId) : [];

  const bullishCount = scans.results.filter((r) => r.classification === 'Bullish').length;
  const bearishCount = scans.results.filter((r) => r.classification === 'Bearish').length;

  return {
    generatedAt: new Date().toISOString(),
    feedState: gateway.state,
    stale: gateway.stale,
    watchlistCount: watchlist.length,
    regimeSummary:
      scans.results.every((r) => r.classification === 'Insufficient data' || r.classification === 'Stale data')
        ? 'Awaiting sufficient live Deriv candle history for multi-symbol briefing.'
        : `Across ${scans.results.length} watched instruments: ${bullishCount} Bullish, ${bearishCount} Bearish, ${scans.results.length - bullishCount - bearishCount} Neutral/Pending.`,
    sessionSummary: {
      tradesToday: todayTrades.length,
      netPnlToday: Number(todayPnl.toFixed(2)),
      runningBots: bots.filter((b) => b.state === 'RUNNING').length,
      totalBots: bots.length,
    },
    highlights: scans.results.slice(0, 4),
  };
}
