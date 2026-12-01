import React, { useEffect, useRef } from 'react';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  LineSeries,
  type IChartApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { CandleBar } from '../../shared/types.ts';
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

export function TradingChart({
  candles,
  chartType = 'candles',
  overlays = {},
  enabledOverlays = [],
  height = 420,
}: {
  candles: CandleBar[];
  chartType?: 'candles' | 'line';
  overlays?: IndicatorOverlayData;
  enabledOverlays?: Array<'SMA20' | 'EMA9' | 'EMA21' | 'BB' | 'VWAP'>;
  height?: number;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { resolvedTheme } = useTheme();

  useEffect(() => {
    const el = containerRef.current;
    if (!el || candles.length === 0) return;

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
        candles.map((c) => ({
          time: c.time as UTCTimestamp,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
        }))
      );
    } else {
      const lineSeries = chart.addSeries(LineSeries, {
        color: '#00B894',
        lineWidth: 2,
      });
      lineSeries.setData(
        candles.map((c) => ({
          time: c.time as UTCTimestamp,
          value: c.close,
        }))
      );
    }

    const addLineOverlay = (seriesValues: Array<number | null> | undefined, color: string) => {
      if (!seriesValues) return;
      const line = chart.addSeries(LineSeries, {
        color,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      const pts: Array<{ time: UTCTimestamp; value: number }> = [];
      for (let i = 0; i < candles.length; i++) {
        const val = seriesValues[i];
        if (val !== null && val !== undefined) {
          pts.push({ time: candles[i].time as UTCTimestamp, value: val });
        }
      }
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
      resizeObserver.disconnect();
      chart.remove();
    };
  }, [candles, chartType, enabledOverlays, height, overlays, resolvedTheme]);

  return (
    <div
      ref={containerRef}
      style={{ height: `${height}px` }}
      className="w-full overflow-hidden rounded-lg"
    />
  );
}
