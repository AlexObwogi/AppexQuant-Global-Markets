import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { LiveTick, MarketSymbol } from '../shared/types.ts';
import { apiFetch } from '../lib/api.ts';

export type BrowserGatewayState = 'CONNECTED' | 'CONNECTING' | 'RECONNECTING' | 'DISCONNECTED' | 'ERROR';

export interface GatewayStatus {
  state: BrowserGatewayState;
  stale: boolean;
  lastTickAt: number | null;
  activeSymbolsCount: number;
  latencyMs: number;
  lastError?: string | null;
  source?: string;
}

interface MarketContextValue {
  symbols: MarketSymbol[];
  ticks: Record<string, LiveTick>;
  gateway: GatewayStatus;
  subscribeSymbol: (symbol: string) => void;
  unsubscribeSymbol: (symbol: string) => void;
  subscribeMany: (symbols: string[]) => void;
  refreshMarkets: () => Promise<void>;
}

const DEFAULT_PUBLIC_DERIV_WS = 'wss://api.derivws.com/trading/v1/options/ws/public';
const MAX_LIVE_SUBSCRIPTIONS = 44;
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

function formatMarketDisplayName(rawMarket: string, explicit?: unknown): string {
  if (typeof explicit === 'string' && explicit.trim()) return explicit.trim();
  const map: Record<string, string> = {
    synthetic_index: 'Derived',
    forex: 'Forex',
    commodities: 'Commodities',
    cryptocurrency: 'Cryptocurrencies',
    indices: 'Stock Indices',
  };
  return map[rawMarket] || rawMarket.replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase()) || 'Market';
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
    lastError: null,
    source: 'DERIV_PUBLIC_WS_DIRECT',
  });

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const staleCheckRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const snapshotRefreshRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const hydrationTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);

  const desiredSymbolsRef = useRef<Set<string>>(new Set(CORE_SYMBOLS));
  const subRefCounts = useRef<Map<string, number>>(new Map());
  const activeSubIds = useRef<Map<string, string>>(new Map());
  const requestedSubs = useRef<Set<string>>(new Set());
  const streamOrderRef = useRef<string[]>([...CORE_SYMBOLS]);

  const reqIdRef = useRef<number>(1);
  const pendingPingAt = useRef<Map<number, number>>(new Map());
  const pendingHistorySymbol = useRef<Map<number, string>>(new Map());
  const lastUpstreamMsgAt = useRef<number>(0);
  const lastTickAtRef = useRef<number | null>(null);
  const lastLiveStreamTickAt = useRef<Map<string, number>>(new Map());
  const symbolsListRef = useRef<MarketSymbol[]>([]);
  const publicWsUrlRef = useRef<string>(DEFAULT_PUBLIC_DERIV_WS);

  const sendWsFrame = useCallback((payload: Record<string, unknown>): number | null => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return null;
    const reqId = reqIdRef.current++;
    try {
      ws.send(JSON.stringify({ ...payload, req_id: reqId }));
      return reqId;
    } catch {
      return null;
    }
  }, []);

  const touchStreamOrder = useCallback((sym: string) => {
    streamOrderRef.current = [...streamOrderRef.current.filter((s) => s !== sym), sym];
  }, []);

  const evictIfAtSubscriptionCap = useCallback(
    (incomingSym: string) => {
      if (requestedSubs.current.has(incomingSym)) return;
      while (requestedSubs.current.size >= MAX_LIVE_SUBSCRIPTIONS) {
        const candidate = streamOrderRef.current.find(
          (s) =>
            s !== incomingSym &&
            requestedSubs.current.has(s) &&
            !CORE_SYMBOLS.includes(s) &&
            (subRefCounts.current.get(s) || 0) === 0
        );
        if (!candidate) break;
        requestedSubs.current.delete(candidate);
        desiredSymbolsRef.current.delete(candidate);
        const subId = activeSubIds.current.get(candidate);
        activeSubIds.current.delete(candidate);
        if (subId) {
          sendWsFrame({ forget: subId });
        }
      }
    },
    [sendWsFrame]
  );

  const requestLiveSubscription = useCallback(
    (clean: string) => {
      if (!clean) return;
      desiredSymbolsRef.current.add(clean);
      touchStreamOrder(clean);
      if (requestedSubs.current.has(clean)) return;
      evictIfAtSubscriptionCap(clean);
      if (requestedSubs.current.size >= MAX_LIVE_SUBSCRIPTIONS && !CORE_SYMBOLS.includes(clean)) {
        return;
      }
      const sent = sendWsFrame({ ticks: clean, subscribe: 1 });
      if (sent !== null) {
        requestedSubs.current.add(clean);
      }
    },
    [evictIfAtSubscriptionCap, sendWsFrame, touchStreamOrder]
  );

  const hydrateCatalogSnapshots = useCallback(
    (catalog: MarketSymbol[], onlyStale = false) => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;

      for (const t of hydrationTimersRef.current) clearTimeout(t);
      hydrationTimersRef.current = [];

      const now = Date.now();
      const targets = catalog
        .map((s) => s.symbol)
        .filter((sym) => {
          if (requestedSubs.current.has(sym)) {
            const lastLive = lastLiveStreamTickAt.current.get(sym) || 0;
            if (now - lastLive < 12_000) return false;
          }
          if (onlyStale) {
            const lastLive = lastLiveStreamTickAt.current.get(sym) || 0;
            return now - lastLive > 14_000;
          }
          return true;
        });

      const CHUNK_SIZE = 12;
      for (let i = 0; i < targets.length; i += CHUNK_SIZE) {
        const chunk = targets.slice(i, i + CHUNK_SIZE);
        const timer = setTimeout(() => {
          const currentWs = wsRef.current;
          if (!currentWs || currentWs.readyState !== WebSocket.OPEN) return;
          for (const sym of chunk) {
            const reqId = sendWsFrame({
              ticks_history: sym,
              count: 2,
              end: 'latest',
              style: 'ticks',
            });
            if (reqId !== null) {
              pendingHistorySymbol.current.set(reqId, sym);
            }
          }
        }, Math.floor(i / CHUNK_SIZE) * 140);
        hydrationTimersRef.current.push(timer);
      }
    },
    [sendWsFrame]
  );

  const refreshMarkets = useCallback(async () => {
    try {
      const [symRes, tickRes] = await Promise.all([
        apiFetch<{ symbols: MarketSymbol[]; gateway?: Partial<GatewayStatus> }>('/api/market/symbols'),
        apiFetch<{ ticks: LiveTick[]; gateway?: Partial<GatewayStatus> }>('/api/market/ticks'),
      ]);
      if (Array.isArray(symRes.symbols) && symRes.symbols.length > 0) {
        setSymbols((prev) => (prev.length >= symRes.symbols.length ? prev : symRes.symbols));
        if (symbolsListRef.current.length < symRes.symbols.length) {
          symbolsListRef.current = symRes.symbols;
        }
      }
      if (Array.isArray(tickRes.ticks)) {
        const next: Record<string, LiveTick> = {};
        for (const t of tickRes.ticks) next[t.symbol] = t;
        setTicks((prev) => ({ ...next, ...prev }));
      }
    } catch {
      // ignore transient REST hydration failure when direct WS is primary
    }
  }, []);

  useEffect(() => {
    let unmounted = false;
    let attempt = 0;

    const clearSocketTimers = () => {
      if (pingIntervalRef.current) {
        clearInterval(pingIntervalRef.current);
        pingIntervalRef.current = null;
      }
      if (staleCheckRef.current) {
        clearInterval(staleCheckRef.current);
        staleCheckRef.current = null;
      }
      if (snapshotRefreshRef.current) {
        clearInterval(snapshotRefreshRef.current);
        snapshotRefreshRef.current = null;
      }
      for (const t of hydrationTimersRef.current) clearTimeout(t);
      hydrationTimersRef.current = [];
      pendingPingAt.current.clear();
      pendingHistorySymbol.current.clear();
    };

    const scheduleReconnect = (nextState: 'RECONNECTING' | 'ERROR', errorMessage?: string) => {
      if (unmounted) return;
      if (reconnectTimer.current) return;
      const base = Math.min(20_000, 1200 * Math.pow(2, Math.min(attempt, 4)));
      const jitter = Math.floor(Math.random() * 500);
      attempt += 1;
      setGateway((prev) => ({
        ...prev,
        state: nextState,
        stale: true,
        lastError: errorMessage ?? prev.lastError,
      }));
      reconnectTimer.current = setTimeout(() => {
        reconnectTimer.current = null;
        connectDirect();
      }, base + jitter);
    };

    const subscribeAllDesired = () => {
      for (const sym of desiredSymbolsRef.current) {
        requestLiveSubscription(sym);
      }
    };

    const connectDirect = () => {
      if (unmounted || typeof WebSocket === 'undefined') return;
      clearSocketTimers();
      requestedSubs.current.clear();
      activeSubIds.current.clear();

      setGateway((prev) => ({
        ...prev,
        state: attempt > 0 ? 'RECONNECTING' : 'CONNECTING',
      }));

      let socket: WebSocket;
      try {
        socket = new WebSocket(publicWsUrlRef.current);
      } catch (err: unknown) {
        scheduleReconnect('ERROR', err instanceof Error ? err.message : 'Unable to open Deriv WebSocket.');
        return;
      }
      wsRef.current = socket;

      const openTimeout = setTimeout(() => {
        if (socket.readyState !== WebSocket.OPEN) {
          try {
            socket.close();
          } catch {
            // ignore
          }
        }
      }, 9_000);

      socket.onopen = () => {
        clearTimeout(openTimeout);
        if (unmounted || wsRef.current !== socket) {
          socket.close();
          return;
        }
        // Discover all live Deriv markets directly in browser and start desired tick streams.
        // State transitions to CONNECTED only once an actual Deriv response frame is received.
        sendWsFrame({ active_symbols: 'brief' });
        subscribeAllDesired();

        pingIntervalRef.current = setInterval(() => {
          if (wsRef.current !== socket || socket.readyState !== WebSocket.OPEN) return;
          const reqId = sendWsFrame({ ping: 1 });
          if (reqId !== null) {
            pendingPingAt.current.set(reqId, Date.now());
          }
        }, 20_000);

        snapshotRefreshRef.current = setInterval(() => {
          if (wsRef.current !== socket || socket.readyState !== WebSocket.OPEN) return;
          if (symbolsListRef.current.length > 0) {
            hydrateCatalogSnapshots(symbolsListRef.current, true);
          }
        }, 16_000);

        staleCheckRef.current = setInterval(() => {
          if (lastUpstreamMsgAt.current > 0 && Date.now() - lastUpstreamMsgAt.current > 28_000) {
            setGateway((prev) => ({ ...prev, stale: true, state: 'RECONNECTING' }));
            try {
              socket.close();
            } catch {
              // ignore
            }
          } else if (lastTickAtRef.current && Date.now() - lastTickAtRef.current > 22_000) {
            setGateway((prev) => ({ ...prev, stale: true }));
          }
        }, 10_000);
      };

      socket.onmessage = (ev) => {
        if (unmounted) return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        } catch {
          return;
        }

        lastUpstreamMsgAt.current = Date.now();
        attempt = 0;

        if (typeof msg.req_id === 'number' && pendingPingAt.current.has(msg.req_id)) {
          const sentAt = pendingPingAt.current.get(msg.req_id)!;
          pendingPingAt.current.delete(msg.req_id);
          const latencyMs = Math.max(1, Date.now() - sentAt);
          setGateway((prev) => ({
            ...prev,
            state: 'CONNECTED',
            latencyMs,
            lastError: null,
            activeSymbolsCount: symbolsListRef.current.length || prev.activeSymbolsCount,
          }));
        }

        const historyReqId = typeof msg.req_id === 'number' ? msg.req_id : undefined;
        const mappedHistorySym = historyReqId ? pendingHistorySymbol.current.get(historyReqId) : undefined;
        if (historyReqId && mappedHistorySym) {
          pendingHistorySymbol.current.delete(historyReqId);
        }

        if (msg.error && typeof msg.error === 'object') {
          const errObj = msg.error as { message?: string; code?: string };
          if (errObj.message && errObj.code !== 'SubscriptionLimitExceeded') {
            setGateway((prev) => ({ ...prev, lastError: errObj.message }));
          }
          return;
        }

        if (msg.msg_type === 'active_symbols' && Array.isArray(msg.active_symbols)) {
          const parsed = (msg.active_symbols as Array<Record<string, unknown>>)
            .map((s): MarketSymbol | null => {
              const sym =
                typeof s.underlying_symbol === 'string'
                  ? s.underlying_symbol
                  : typeof s.symbol === 'string'
                    ? s.symbol
                    : '';
              if (!sym) return null;
              const market = String(s.market || 'synthetic_index');
              return {
                symbol: sym,
                displayName: String(s.underlying_symbol_name || s.display_name || sym),
                market,
                submarket: String(s.submarket || ''),
                pip: Number(s.pip_size ?? s.pip ?? 0.01),
                marketDisplayName: formatMarketDisplayName(market, s.market_display_name),
                exchangeIsOpen: Boolean(s.exchange_is_open ?? true),
              };
            })
            .filter((item): item is MarketSymbol => item !== null);

          if (parsed.length > 0) {
            setSymbols(parsed);
            symbolsListRef.current = parsed;
            hydrateCatalogSnapshots(parsed, false);
          }
          setGateway((prev) => ({
            ...prev,
            state: 'CONNECTED',
            activeSymbolsCount: parsed.length || prev.activeSymbolsCount,
            lastError: null,
          }));
        }

        if (msg.msg_type === 'history' && msg.history && typeof msg.history === 'object') {
          const echo = msg.echo_req as { ticks_history?: string } | undefined;
          const symName = mappedHistorySym || echo?.ticks_history;
          const hist = msg.history as { prices?: unknown[]; times?: unknown[] };
          if (!symName || !Array.isArray(hist.prices) || hist.prices.length === 0) return;

          const latest = Number(hist.prices[hist.prices.length - 1]);
          if (!Number.isFinite(latest)) return;
          const prevFromHistory = hist.prices.length > 1 ? Number(hist.prices[hist.prices.length - 2]) : latest;
          const epochVal =
            Array.isArray(hist.times) && hist.times.length > 0
              ? Number(hist.times[hist.times.length - 1])
              : Math.floor(Date.now() / 1000);
          const now = Date.now();

          setTicks((prev) => {
            const existing = prev[symName];
            // Never overwrite a live WebSocket tick received within the last 5 seconds
            if (existing && now - existing.receivedAt < 5000 && requestedSubs.current.has(symName)) {
              return prev;
            }
            const prevQuote = existing?.quote ?? (Number.isFinite(prevFromHistory) ? prevFromHistory : latest);
            const changePct = prevQuote > 0 ? ((latest - prevQuote) / prevQuote) * 100 : 0;
            return {
              ...prev,
              [symName]: {
                symbol: symName,
                quote: latest,
                epoch: epochVal || Math.floor(now / 1000),
                changePct,
                prevQuote,
                receivedAt: now,
              },
            };
          });
        }

        if (msg.msg_type === 'tick' && msg.tick && typeof msg.tick === 'object') {
          const t = msg.tick as {
            symbol?: string;
            quote?: number;
            bid?: number;
            ask?: number;
            epoch?: number;
            id?: string;
          };
          if (!t.symbol || typeof t.quote !== 'number') return;
          const symName = t.symbol;
          const subObj = msg.subscription as { id?: string } | undefined;
          if (subObj?.id || t.id) {
            activeSubIds.current.set(symName, String(subObj?.id || t.id));
          }
          const now = Date.now();
          lastTickAtRef.current = now;
          lastLiveStreamTickAt.current.set(symName, now);

          setTicks((prev) => {
            const prevTick = prev[symName];
            const prevQuote = prevTick?.quote ?? t.quote!;
            const changePct = prevQuote > 0 ? ((t.quote! - prevQuote) / prevQuote) * 100 : 0;
            return {
              ...prev,
              [symName]: {
                symbol: symName,
                quote: t.quote!,
                bid: t.bid,
                ask: t.ask,
                epoch: t.epoch || Math.floor(now / 1000),
                changePct,
                prevQuote,
                receivedAt: now,
              },
            };
          });

          setGateway((prev) => ({
            ...prev,
            state: 'CONNECTED',
            stale: false,
            lastTickAt: now,
            lastError: null,
            activeSymbolsCount: symbolsListRef.current.length || prev.activeSymbolsCount,
          }));
        }
      };

      socket.onerror = () => {
        clearTimeout(openTimeout);
        if (unmounted || wsRef.current !== socket) return;
        setGateway((prev) => ({
          ...prev,
          state: 'ERROR',
          lastError: 'Unable to reach Deriv public WebSocket stream.',
        }));
      };

      socket.onclose = () => {
        clearTimeout(openTimeout);
        clearSocketTimers();
        if (unmounted) return;
        if (wsRef.current === socket) {
          wsRef.current = null;
        }
        scheduleReconnect('RECONNECTING');
      };
    };

    const bootstrap = async () => {
      try {
        const cfg = await apiFetch<{ publicWsUrl?: string }>('/api/market/config');
        if (cfg.publicWsUrl) {
          publicWsUrlRef.current = cfg.publicWsUrl;
        }
      } catch {
        // use default documented Deriv public WS URL
      }
      if (!unmounted) {
        connectDirect();
        refreshMarkets();
      }
    };

    bootstrap();

    // Only poll REST as an emergency fallback if direct WS cannot stay connected
    const restFallbackTimer = setInterval(() => {
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        refreshMarkets();
      }
    }, 25_000);

    return () => {
      unmounted = true;
      clearInterval(restFallbackTimer);
      clearSocketTimers();
      if (reconnectTimer.current) {
        clearTimeout(reconnectTimer.current);
        reconnectTimer.current = null;
      }
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // ignore
        }
        wsRef.current = null;
      }
      setGateway((prev) => ({ ...prev, state: 'DISCONNECTED' }));
    };
  }, [hydrateCatalogSnapshots, refreshMarkets, requestLiveSubscription, sendWsFrame]);

  const subscribeSymbol = useCallback(
    (symbol: string) => {
      const clean = symbol.trim();
      if (!clean) return;
      subRefCounts.current.set(clean, (subRefCounts.current.get(clean) || 0) + 1);
      requestLiveSubscription(clean);
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        apiFetch(`/api/market/ticks?symbol=${encodeURIComponent(clean)}`).catch(() => {});
      }
    },
    [requestLiveSubscription]
  );

  const subscribeMany = useCallback(
    (list: string[]) => {
      const unique = Array.from(new Set(list.map((s) => s.trim()).filter(Boolean))).slice(0, 22);
      for (const sym of unique) {
        requestLiveSubscription(sym);
      }
    },
    [requestLiveSubscription]
  );

  const unsubscribeSymbol = useCallback(
    (symbol: string) => {
      const clean = symbol.trim();
      if (!clean || CORE_SYMBOLS.includes(clean)) return;
      const nextCount = Math.max(0, (subRefCounts.current.get(clean) || 1) - 1);
      if (nextCount > 0) {
        subRefCounts.current.set(clean, nextCount);
        return;
      }
      subRefCounts.current.delete(clean);
      desiredSymbolsRef.current.delete(clean);
      requestedSubs.current.delete(clean);
      const subId = activeSubIds.current.get(clean);
      activeSubIds.current.delete(clean);
      if (subId) {
        sendWsFrame({ forget: subId });
      }
    },
    [sendWsFrame]
  );

  return (
    <MarketContext.Provider
      value={{ symbols, ticks, gateway, subscribeSymbol, unsubscribeSymbol, subscribeMany, refreshMarkets }}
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
