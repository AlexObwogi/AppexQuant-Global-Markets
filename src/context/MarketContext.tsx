import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { LiveTick, MarketSymbol } from '../shared/types.ts';
import { apiFetch } from '../lib/api.ts';
import {
  publicDerivSocket,
  type SocketState,
  type TickHistoryPoint,
} from '../lib/derivSockets.ts';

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
  symbolsSource: 'DERIV_LIVE' | 'UNAVAILABLE';
  symbolsStale: boolean;
  ticks: Record<string, LiveTick>;
  tickHistories: Record<string, TickHistoryPoint[]>;
  gateway: GatewayStatus;
  subscribeSymbol: (symbol: string) => void;
  unsubscribeSymbol: (symbol: string) => void;
  subscribeMany: (symbols: string[]) => void;
  subscribeTickHistory: (symbol: string, count?: number) => () => void;
  resetTickSession: (symbol: string) => void;
  isSymbolStale: (symbol: string) => boolean;
  refreshMarkets: () => Promise<void>;
}

const CORE_SYMBOLS = [
  '1HZ100V',
  '1HZ75V',
  '1HZ10V',
  'R_100',
  'R_75',
  'R_50',
  'R_10',
  'frxEURUSD',
  'frxXAUUSD',
  'cryBTCUSD',
];

const MarketContext = createContext<MarketContextValue | null>(null);

export function MarketProvider({ children }: { children: React.ReactNode }) {
  const [symbols, setSymbols] = useState<MarketSymbol[]>([]);
  const [symbolsSource, setSymbolsSource] = useState<'DERIV_LIVE' | 'UNAVAILABLE'>('UNAVAILABLE');
  const [symbolsStale, setSymbolsStale] = useState<boolean>(true);
  const [ticks, setTicks] = useState<Record<string, LiveTick>>({});
  const [tickHistories, setTickHistories] = useState<Record<string, TickHistoryPoint[]>>({});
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
  const pendingSubs = useRef<Set<string>>(new Set());

  const refreshMarkets = useCallback(async () => {
    try {
      const symRes = await apiFetch<{
        symbols: MarketSymbol[];
        source?: 'DERIV_LIVE' | 'UNAVAILABLE';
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
      // Preserve live socket symbols or UNAVAILABLE indicator cleanly
    }
  }, []);

  const acquireSubscription = useCallback((symbol: string) => {
    const clean = symbol.trim();
    if (!clean || activeUnsubs.current.has(clean) || pendingSubs.current.has(clean)) return;

    pendingSubs.current.add(clean);
    publicDerivSocket
      .subscribeTick(clean, (tick) => {
        setTicks((prev) => ({ ...prev, [tick.symbol]: tick }));
      })
      .then((unsub) => {
        if (!pendingSubs.current.has(clean)) {
          unsub();
          return;
        }
        pendingSubs.current.delete(clean);
        activeUnsubs.current.set(clean, unsub);
      })
      .catch(() => {
        pendingSubs.current.delete(clean);
      });
  }, []);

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

    for (const sym of CORE_SYMBOLS) {
      acquireSubscription(sym);
    }

    return () => {
      unsubStatus();
      pendingSubs.current.clear();
      for (const unsub of activeUnsubs.current.values()) {
        unsub();
      }
      activeUnsubs.current.clear();
    };
  }, [acquireSubscription, refreshMarkets]);

  const subscribeSymbol = useCallback(
    (symbol: string) => {
      acquireSubscription(symbol);
    },
    [acquireSubscription]
  );

  const subscribeMany = useCallback(
    (list: string[]) => {
      const unique = Array.from(new Set(list.map((s) => s.trim()).filter(Boolean))).slice(0, 15);
      for (const sym of unique) {
        acquireSubscription(sym);
      }
    },
    [acquireSubscription]
  );

  const unsubscribeSymbol = useCallback((symbol: string) => {
    const clean = symbol.trim();
    if (!clean || CORE_SYMBOLS.includes(clean)) return;

    pendingSubs.current.delete(clean);
    const unsub = activeUnsubs.current.get(clean);
    if (unsub) {
      unsub();
      activeUnsubs.current.delete(clean);
    }
  }, []);

  const subscribeTickHistory = useCallback((symbol: string, count = 1000) => {
    const clean = symbol.trim();
    if (!clean) return () => {};
    let cancelled = false;
    let unsubFn: (() => void) | null = null;
    publicDerivSocket
      .subscribeTickHistory(clean, count, (history) => {
        if (!cancelled) {
          setTickHistories((prev) => ({ ...prev, [clean]: history }));
        }
      })
      .then((fn) => {
        if (cancelled) fn();
        else unsubFn = fn;
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      if (unsubFn) unsubFn();
    };
  }, []);

  const resetTickSession = useCallback((symbol: string) => {
    publicDerivSocket.resetLocalTickSession(symbol);
  }, []);

  const isSymbolStale = useCallback((symbol: string) => {
    return publicDerivSocket.isSymbolStale(symbol);
  }, []);

  return (
    <MarketContext.Provider
      value={{
        symbols,
        symbolsSource,
        symbolsStale,
        ticks,
        tickHistories,
        gateway,
        subscribeSymbol,
        unsubscribeSymbol,
        subscribeMany,
        subscribeTickHistory,
        resetTickSession,
        isSymbolStale,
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
