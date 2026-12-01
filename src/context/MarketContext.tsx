import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { LiveTick, MarketSymbol } from '../shared/types.ts';
import { apiFetch } from '../lib/api.ts';

export interface GatewayStatus {
  state: 'CONNECTED' | 'CONNECTING' | 'RECONNECTING' | 'DISCONNECTED';
  stale: boolean;
  lastTickAt: number | null;
  activeSymbolsCount: number;
  latencyMs: number;
}

interface MarketContextValue {
  symbols: MarketSymbol[];
  ticks: Record<string, LiveTick>;
  gateway: GatewayStatus;
  subscribeSymbol: (symbol: string) => void;
  refreshMarkets: () => Promise<void>;
}

const MarketContext = createContext<MarketContextValue | null>(null);

export function MarketProvider({ children }: { children: React.ReactNode }) {
  const [symbols, setSymbols] = useState<MarketSymbol[]>([]);
  const [ticks, setTicks] = useState<Record<string, LiveTick>>({});
  const [gateway, setGateway] = useState<GatewayStatus>({
    state: 'CONNECTING',
    stale: true,
    lastTickAt: null,
    activeSymbolsCount: 0,
    latencyMs: 0,
  });

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshMarkets = useCallback(async () => {
    try {
      const [symRes, tickRes] = await Promise.all([
        apiFetch<{ symbols: MarketSymbol[]; gateway: GatewayStatus }>('/api/market/symbols'),
        apiFetch<{ ticks: LiveTick[]; gateway: GatewayStatus }>('/api/market/ticks'),
      ]);
      if (Array.isArray(symRes.symbols)) setSymbols(symRes.symbols);
      if (Array.isArray(tickRes.ticks)) {
        const next: Record<string, LiveTick> = {};
        for (const t of tickRes.ticks) next[t.symbol] = t;
        setTicks((prev) => ({ ...prev, ...next }));
      }
      if (tickRes.gateway) setGateway(tickRes.gateway);
    } catch {
      // ignore transient network error
    }
  }, []);

  useEffect(() => {
    refreshMarkets();
    let unmounted = false;
    let attempt = 0;

    const connectWs = () => {
      if (unmounted) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/api/deriv/stream`;
      try {
        const socket = new WebSocket(url);
        wsRef.current = socket;

        socket.onopen = () => {
          attempt = 0;
        };

        socket.onmessage = (ev) => {
          try {
            const msg = JSON.parse(String(ev.data)) as { type?: string; data?: unknown };
            if (msg.type === 'tick' && msg.data) {
              const tick = msg.data as LiveTick;
              setTicks((prev) => ({ ...prev, [tick.symbol]: tick }));
            } else if (msg.type === 'status' && msg.data) {
              setGateway(msg.data as GatewayStatus);
            }
          } catch {
            // ignore
          }
        };

        socket.onclose = () => {
          if (unmounted) return;
          const wait = Math.min(20_000, 1500 * Math.pow(2, Math.min(attempt, 4)));
          attempt += 1;
          reconnectTimer.current = setTimeout(connectWs, wait);
        };
      } catch {
        // Fallback polling handled below
      }
    };

    connectWs();
    const pollId = setInterval(refreshMarkets, 12_000);

    return () => {
      unmounted = true;
      clearInterval(pollId);
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // ignore
        }
      }
    };
  }, [refreshMarkets]);

  const subscribeSymbol = useCallback((symbol: string) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ action: 'subscribe', symbol }));
    } else {
      apiFetch(`/api/market/ticks?symbol=${encodeURIComponent(symbol)}`).catch(() => {});
    }
  }, []);

  return (
    <MarketContext.Provider value={{ symbols, ticks, gateway, subscribeSymbol, refreshMarkets }}>
      {children}
    </MarketContext.Provider>
  );
}

export function useMarket() {
  const ctx = useContext(MarketContext);
  if (!ctx) throw new Error('useMarket must be used inside MarketProvider');
  return ctx;
}
