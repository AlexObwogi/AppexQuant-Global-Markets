import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { LiveTick, MarketSymbol } from '../shared/types.ts';
import { apiFetch } from '../lib/api.ts';
import { publicDerivSocket, type SocketState } from '../lib/derivSockets.ts';

export interface GatewayStatus {
  state: SocketState;
  stale: boolean;
  lastTickAt: number | null;
  activeSymbolsCount: number;
  latencyMs: number;
  lastError?: string | null;
  source?: string;
}

interface MarketContextValue {
  symbols: MarketSymbol[];
  symbolsSource: 'DERIV_LIVE' | 'FALLBACK';
  symbolsStale: boolean;
  ticks: Record<string, LiveTick>;
  gateway: GatewayStatus;
  subscribeSymbol: (symbol: string) => void;
  unsubscribeSymbol: (symbol: string) => void;
  subscribeMany: (symbols: string[]) => void;
  refreshMarkets: () => Promise<void>;
}

const CORE_SYMBOLS = [
  '1HZ100V',
  '1HZ10V',
  '1HZ15V',
  '1HZ25V',
  '1HZ30V',
  '1HZ50V',
  '1HZ75V',
  '1HZ90V',
  'R_100',
  'R_75',
  'R_50',
  'R_25',
  'R_10',
  'frxEURUSD',
  'frxGBPUSD',
  'frxUSDJPY',
  'frxXAUUSD',
  'cryBTCUSD',
  'cryETHUSD',
];

const MarketContext = createContext<MarketContextValue | null>(null);

export function MarketProvider({ children }: { children: React.ReactNode }) {
  const [symbols, setSymbols] = useState<MarketSymbol[]>([]);
  const [symbolsSource, setSymbolsSource] = useState<'DERIV_LIVE' | 'FALLBACK'>('FALLBACK');
  const [symbolsStale, setSymbolsStale] = useState<boolean>(true);
  const [ticks, setTicks] = useState<Record<string, LiveTick>>({});
  const [gateway, setGateway] = useState<GatewayStatus>({
    state: publicDerivSocket.getState(),
    stale: true,
    lastTickAt: null,
    activeSymbolsCount: 0,
    latencyMs: 0,
    lastError: null,
    source: 'DERIV_PUBLIC_WS_OPTIONS',
  });

  const activeUnsubs = useRef<Map<string, () => void>>(new Map());

  const refreshMarkets = useCallback(async () => {
    try {
      const symRes = await apiFetch<{
        symbols: MarketSymbol[];
        source?: 'DERIV_LIVE' | 'FALLBACK';
        stale?: boolean;
      }>('/api/market/symbols');
      if (Array.isArray(symRes?.symbols) && symRes.symbols.length > 0) {
        setSymbols(symRes.symbols);
      }
      if (symRes?.source) {
        setSymbolsSource(symRes.source);
      }
      if (typeof symRes?.stale === 'boolean') {
        setSymbolsStale(symRes.stale);
      }
    } catch {
      // Keep current fallback indicator cleanly when API is unreachable
    }
  }, []);

  // Listen to status updates from singleton public socket
  useEffect(() => {
    publicDerivSocket.connect();
    void refreshMarkets();

    const unsubStatus = publicDerivSocket.onStatus((status) => {
      const activeSyms = publicDerivSocket.getActiveSymbols();
      if (activeSyms.length > 0) {
        setSymbols(activeSyms);
        setSymbolsSource('DERIV_LIVE');
        setSymbolsStale(false);
      }
      setGateway({
        state: status.state,
        stale: status.stale,
        lastTickAt: status.lastTickAt,
        activeSymbolsCount: activeSyms.length || status.symbolsCount || 0,
        latencyMs: status.latencyMs,
        lastError: null,
        source: 'DERIV_PUBLIC_WS_OPTIONS',
      });
    });

    // Subscribe to default core symbols
    for (const sym of CORE_SYMBOLS) {
      if (!activeUnsubs.current.has(sym)) {
        publicDerivSocket.subscribeTick(sym, (tick) => {
          setTicks((prev) => ({ ...prev, [tick.symbol]: tick }));
        }).then((unsub) => {
          activeUnsubs.current.set(sym, unsub);
        }).catch(() => {});
      }
    }

    return () => {
      unsubStatus();
    };
  }, [refreshMarkets]);

  const subscribeSymbol = useCallback((symbol: string) => {
    const clean = symbol.trim();
    if (!clean) return;

    if (!activeUnsubs.current.has(clean)) {
      publicDerivSocket.subscribeTick(clean, (tick) => {
        setTicks((prev) => ({ ...prev, [tick.symbol]: tick }));
      }).then((unsub) => {
        activeUnsubs.current.set(clean, unsub);
      }).catch(() => {});
    }
  }, []);

  const subscribeMany = useCallback((list: string[]) => {
    const unique = Array.from(new Set(list.map((s) => s.trim()).filter(Boolean))).slice(0, 30);
    for (const sym of unique) {
      subscribeSymbol(sym);
    }
  }, [subscribeSymbol]);

  const unsubscribeSymbol = useCallback((symbol: string) => {
    const clean = symbol.trim();
    if (!clean || CORE_SYMBOLS.includes(clean)) return;

    const unsub = activeUnsubs.current.get(clean);
    if (unsub) {
      unsub();
      activeUnsubs.current.delete(clean);
    }
  }, []);

  return (
    <MarketContext.Provider
      value={{
        symbols,
        symbolsSource,
        symbolsStale,
        ticks,
        gateway,
        subscribeSymbol,
        unsubscribeSymbol,
        subscribeMany,
        refreshMarkets,
      }}
    >
      {children}
    </MarketContext.Provider>
  );
}

export function useMarket() {
  const ctx = useContext(MarketContext);
  if (!ctx) throw new Error('useMarket must be used inside MarketProvider');
  return ctx;
}
