import React, { useEffect, useMemo, useRef } from 'react';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  LineSeries,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { CandleBar, LiveTick } from '../../shared/types.ts';
import { useTheme } from '../../context/ThemeContext.tsx';

export interface IndicatorOverlayData {
  sma20?: Array<number | null>;
  ema9?: Array<number | null>;
  ema21?: Array<number | null>;
  bollinger?: {
    upper: Array<number | null>;
    middle: Array<number | null>;
    lower: Array<number | null>;
  };
  vwap?: Array<number | null>;
}

export function normalizeAndSortCandles(raw: CandleBar[]): CandleBar[] {
  const byTime = new Map<number, CandleBar>();
  for (const c of raw) {
    if (
      !Number.isFinite(c.time) ||
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.close)
    ) {
      continue;
    }
    byTime.set(Math.floor(c.time), {
      time: Math.floor(c.time),
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
    });
  }
  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

export function TradingChart({
  candles,
  chartType = 'candles',
  overlays = {},
  enabledOverlays = [],
  height = 420,
  liveTick,
  granularitySec = 60,
}: {
  candles: CandleBar[];
  chartType?: 'candles' | 'line';
  overlays?: IndicatorOverlayData;
  enabledOverlays?: Array<'SMA20' | 'EMA9' | 'EMA21' | 'BB' | 'VWAP'>;
  height?: number;
  liveTick?: LiveTick;
  granularitySec?: number;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const lineSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const lastBarRef = useRef<CandleBar | null>(null);
  const { resolvedTheme } = useTheme();

  const sortedCandles = useMemo(() => normalizeAndSortCandles(candles), [candles]);

  useEffect(() => {
    const el = containerRef.current;
    candleSeriesRef.current = null;
    lineSeriesRef.current = null;
    lastBarRef.current = null;

    if (!el || sortedCandles.length === 0) return;

    const isDark = resolvedTheme === 'dark';
    const chart: IChartApi = createChart(el, {
      width: el.clientWidth,
      height,
      layout: {
        background: { type: ColorType.Solid, color: isDark ? '#12161C' : '#FFFFFF' },
        textColor: isDark ? '#9CA3AF' : '#6B7280',
        fontFamily: 'IBM Plex Mono, monospace',
      },
      grid: {
        vertLines: { color: isDark ? '#1C222D' : '#F1F5F9' },
        horzLines: { color: isDark ? '#1C222D' : '#F1F5F9' },
      },
      rightPriceScale: {
        borderColor: isDark ? '#222834' : '#E5E7EB',
      },
      timeScale: {
        borderColor: isDark ? '#222834' : '#E5E7EB',
        timeVisible: true,
        secondsVisible: false,
      },
      crosshair: {
        mode: 0,
      },
    });

    if (chartType === 'candles') {
      const candleSeries = chart.addSeries(CandlestickSeries, {
        upColor: '#00B894',
        downColor: '#EF4444',
        borderVisible: false,
        wickUpColor: '#00B894',
        wickDownColor: '#EF4444',
      });
      candleSeries.setData(
        sortedCandles.map((c) => ({
          time: c.time as UTCTimestamp,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
        }))
      );
      candleSeriesRef.current = candleSeries;
    } else {
      const lineSeries = chart.addSeries(LineSeries, {
        color: '#00B894',
        lineWidth: 2,
      });
      lineSeries.setData(
        sortedCandles.map((c) => ({
          time: c.time as UTCTimestamp,
          value: c.close,
        }))
      );
      lineSeriesRef.current = lineSeries;
    }

    lastBarRef.current = { ...sortedCandles[sortedCandles.length - 1] };

    const addLineOverlay = (seriesValues: Array<number | null> | undefined, color: string) => {
      if (!seriesValues) return;
      const line = chart.addSeries(LineSeries, {
        color,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      const ptMap = new Map<number, number>();
      const len = Math.min(candles.length, seriesValues.length);
      for (let i = 0; i < len; i++) {
        const val = seriesValues[i];
        const t = Math.floor(candles[i]?.time ?? NaN);
        if (val !== null && val !== undefined && Number.isFinite(val) && Number.isFinite(t)) {
          ptMap.set(t, val);
        }
      }
      const pts = Array.from(ptMap.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([time, value]) => ({ time: time as UTCTimestamp, value }));
      if (pts.length > 0) line.setData(pts);
    };

    if (enabledOverlays.includes('SMA20')) addLineOverlay(overlays.sma20, '#3B82F6');
    if (enabledOverlays.includes('EMA9')) addLineOverlay(overlays.ema9, '#F59E0B');
    if (enabledOverlays.includes('EMA21')) addLineOverlay(overlays.ema21, '#A855F7');
    if (enabledOverlays.includes('VWAP')) addLineOverlay(overlays.vwap, '#06B6D4');
    if (enabledOverlays.includes('BB') && overlays.bollinger) {
      addLineOverlay(overlays.bollinger.upper, '#64748B');
      addLineOverlay(overlays.bollinger.lower, '#64748B');
    }

    chart.timeScale().fitContent();

    const resizeObserver = new ResizeObserver(() => {
      if (containerRef.current) {
        chart.applyOptions({ width: containerRef.current.clientWidth });
      }
    });
    resizeObserver.observe(el);

    return () => {
      candleSeriesRef.current = null;
      lineSeriesRef.current = null;
      lastBarRef.current = null;
      resizeObserver.disconnect();
      chart.remove();
    };
  }, [candles, sortedCandles, chartType, enabledOverlays, height, overlays, resolvedTheme]);

  useEffect(() => {
    if (!liveTick || !Number.isFinite(liveTick.quote) || !Number.isFinite(liveTick.epoch)) return;
    const prev = lastBarRef.current;
    if (!prev) return;

    const gran = Math.max(1, Math.floor(granularitySec || 60));
    const bucket = Math.floor(liveTick.epoch / gran) * gran;
    if (bucket < prev.time) return;

    const nextBar: CandleBar =
      bucket === prev.time
        ? {
            time: bucket,
            open: prev.open,
            high: Math.max(prev.high, liveTick.quote),
            low: Math.min(prev.low, liveTick.quote),
            close: liveTick.quote,
          }
        : {
            time: bucket,
            open: liveTick.quote,
            high: liveTick.quote,
            low: liveTick.quote,
            close: liveTick.quote,
          };

    lastBarRef.current = nextBar;
    if (chartType === 'candles' && candleSeriesRef.current) {
      candleSeriesRef.current.update({
        time: nextBar.time as UTCTimestamp,
        open: nextBar.open,
        high: nextBar.high,
        low: nextBar.low,
        close: nextBar.close,
      });
    } else if (chartType === 'line' && lineSeriesRef.current) {
      lineSeriesRef.current.update({
        time: nextBar.time as UTCTimestamp,
        value: nextBar.close,
      });
    }
  }, [liveTick, granularitySec, chartType]);

  return (
    <div
      ref={containerRef}
      style={{ height: `${height}px` }}
      className="w-full overflow-hidden rounded-lg"
    />
  );
}
