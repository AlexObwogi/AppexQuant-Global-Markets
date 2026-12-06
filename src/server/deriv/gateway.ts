import WebSocket from 'ws';
import type { CandleBar, LiveTick, MarketSymbol } from '../../shared/types.ts';
import { ensureValidDerivAccessToken, handleDerivTokenExpired, mintDerivOtpWebSocketUrl } from './oauth.ts';
import { store } from '../store/persistence.ts';
import { recordExecutionSocketResult, updateMarketFeedTelemetry } from './statusRegistry.ts';

export type GatewayConnectionState = 'CONNECTED' | 'CONNECTING' | 'RECONNECTING' | 'DISCONNECTED' | 'ERROR';

interface PendingRpc {
  resolve: (data: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}

const DEFAULT_FALLBACK_SYMBOLS: MarketSymbol[] = [
  { symbol: 'R_100', displayName: 'Volatility 100 Index', market: 'synthetic_index', submarket: 'random_index', pip: 0.01, marketDisplayName: 'Derived', exchangeIsOpen: true },
  { symbol: 'R_75', displayName: 'Volatility 75 Index', market: 'synthetic_index', submarket: 'random_index', pip: 0.0001, marketDisplayName: 'Derived', exchangeIsOpen: true },
  { symbol: 'R_50', displayName: 'Volatility 50 Index', market: 'synthetic_index', submarket: 'random_index', pip: 0.0001, marketDisplayName: 'Derived', exchangeIsOpen: true },
  { symbol: 'R_25', displayName: 'Volatility 25 Index', market: 'synthetic_index', submarket: 'random_index', pip: 0.001, marketDisplayName: 'Derived', exchangeIsOpen: true },
  { symbol: 'R_10', displayName: 'Volatility 10 Index', market: 'synthetic_index', submarket: 'random_index', pip: 0.001, marketDisplayName: 'Derived', exchangeIsOpen: true },
  { symbol: '1HZ100V', displayName: 'Volatility 100 (1s) Index', market: 'synthetic_index', submarket: 'random_index', pip: 0.01, marketDisplayName: 'Derived', exchangeIsOpen: true },
  { symbol: '1HZ75V', displayName: 'Volatility 75 (1s) Index', market: 'synthetic_index', submarket: 'random_index', pip: 0.01, marketDisplayName: 'Derived', exchangeIsOpen: true },
  { symbol: 'frxEURUSD', displayName: 'EUR/USD', market: 'forex', submarket: 'major_pairs', pip: 0.00001, marketDisplayName: 'Forex', exchangeIsOpen: true },
  { symbol: 'frxGBPUSD', displayName: 'GBP/USD', market: 'forex', submarket: 'major_pairs', pip: 0.00001, marketDisplayName: 'Forex', exchangeIsOpen: true },
  { symbol: 'frxUSDJPY', displayName: 'USD/JPY', market: 'forex', submarket: 'major_pairs', pip: 0.001, marketDisplayName: 'Forex', exchangeIsOpen: true },
  { symbol: 'frxXAUUSD', displayName: 'Gold/USD', market: 'commodities', submarket: 'metals', pip: 0.01, marketDisplayName: 'Commodities', exchangeIsOpen: true },
  { symbol: 'cryBTCUSD', displayName: 'BTC/USD', market: 'cryptocurrency', submarket: 'non_stable_coin', pip: 0.01, marketDisplayName: 'Cryptocurrencies', exchangeIsOpen: true },
  { symbol: 'cryETHUSD', displayName: 'ETH/USD', market: 'cryptocurrency', submarket: 'non_stable_coin', pip: 0.01, marketDisplayName: 'Cryptocurrencies', exchangeIsOpen: true },
];

const SERVER_CORE_SYMBOLS = [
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
const MAX_SERVER_LIVE_SUBSCRIPTIONS = 44;

class DerivMarketGateway {
  private ws: WebSocket | null = null;
  private state: GatewayConnectionState = 'DISCONNECTED';
  private reqIdCounter = 1;
  private pending = new Map<number, PendingRpc>();
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private startedAt = Date.now();
  private lastTickAt: number | null = null;
  private lastLatencyMs = 0;
  private lastError: string | null = null;

  private activeSymbols: MarketSymbol[] = [...DEFAULT_FALLBACK_SYMBOLS];
  private symbolsFetchedAt: number | null = null;
  private subscribedSymbols = new Set<string>(SERVER_CORE_SYMBOLS);
  private activeUpstreamSubscriptions = new Set<string>();
  private subscriptionIds = new Map<string, string>();
  private inFlightSubscriptions = new Map<string, Promise<void>>();
  private lastSubscribeAttemptAt = new Map<string, number>();
  private latestTicks = new Map<string, LiveTick>();
  private candleCache = new Map<string, { candles: CandleBar[]; fetchedAt: number }>();

  private tickListeners = new Map<string, Set<(tick: LiveTick) => void>>();
  private statusListeners = new Set<(status: ReturnType<DerivMarketGateway['getStatus']>) => void>();

  private resolvePublicWsUrl(): string {
    const explicit = process.env.DERIV_PUBLIC_WS_URL?.trim();
    if (explicit) return explicit;
    return 'wss://api.derivws.com/trading/v1/options/ws/public';
  }

  public getPublicWsUrl(): string {
    return this.resolvePublicWsUrl();
  }

  public getConnectionState(): GatewayConnectionState {
    return this.state;
  }

  public isMarketDataStale(): boolean {
    if (!this.lastTickAt) return true;
    return Date.now() - this.lastTickAt > 20_000;
  }

  public getStatus() {
    return {
      state: this.state,
      stale: this.isMarketDataStale(),
      lastTickAt: this.lastTickAt,
      lastError: this.lastError,
      activeSymbolsCount: this.activeSymbols.length,
      symbolsSource: this.symbolsFetchedAt !== null ? ('DERIV_LIVE' as const) : ('FALLBACK' as const),
      subscribedSymbolsCount: this.subscribedSymbols.size,
      latencyMs: this.lastLatencyMs,
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
      source: 'DERIV_PUBLIC_WS_OPTIONS',
      publicWsUrl: this.resolvePublicWsUrl(),
    };
  }

  private emitStatus(): void {
    updateMarketFeedTelemetry({
      state: this.state,
      lastTickAt: this.lastTickAt,
      lastError: this.lastError,
    });
    const status = this.getStatus();
    for (const cb of this.statusListeners) {
      try {
        cb(status);
      } catch {
        // ignore listener failure
      }
    }
  }

  public async connect(): Promise<void> {
    if (this.state === 'CONNECTED' || this.state === 'CONNECTING') return;
    if (process.env.VITEST || process.env.NODE_ENV === 'test') return;

    this.state = this.reconnectAttempt > 0 ? 'RECONNECTING' : 'CONNECTING';
    this.emitStatus();

    const wsUrl = this.resolvePublicWsUrl();

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      try {
        const socket = new WebSocket(wsUrl);
        this.ws = socket;

        const connectTimeout = setTimeout(() => {
          if (socket.readyState !== WebSocket.OPEN) {
            socket.terminate();
            done();
          }
        }, 8000);

        socket.on('open', () => {
          clearTimeout(connectTimeout);
          this.reconnectAttempt = 0;
          this.lastError = null;
          this.startHeartbeat();
          this.bootstrapFeed().catch(() => {});
          done();
        });

        socket.on('message', (raw) => {
          this.handleMessage(String(raw));
        });

        socket.on('close', () => {
          clearTimeout(connectTimeout);
          this.stopHeartbeat();
          this.activeUpstreamSubscriptions.clear();
          this.subscriptionIds.clear();
          this.inFlightSubscriptions.clear();
          this.rejectAllPending(new Error('Deriv public WebSocket closed.'));
          if (this.ws === socket) {
            this.ws = null;
          }
          if (this.state !== 'DISCONNECTED') {
            this.state = 'RECONNECTING';
            this.emitStatus();
            this.scheduleReconnect();
          }
          done();
        });

        socket.on('error', (err) => {
          clearTimeout(connectTimeout);
          this.lastError = err instanceof Error ? err.message : 'Deriv public WebSocket error.';
          if (this.state !== 'DISCONNECTED') {
            this.state = 'ERROR';
            this.emitStatus();
          }
          done();
        });
      } catch {
        this.state = 'DISCONNECTED';
        this.scheduleReconnect();
        done();
      }
    });
  }

  public disconnect(): void {
    this.state = 'DISCONNECTED';
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopHeartbeat();
    this.activeUpstreamSubscriptions.clear();
    this.subscriptionIds.clear();
    this.inFlightSubscriptions.clear();
    this.rejectAllPending(new Error('Deriv gateway disconnected.'));
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.emitStatus();
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || process.env.VITEST || process.env.NODE_ENV === 'test') return;
    const baseMs = Math.min(30_000, 1000 * Math.pow(2, Math.min(this.reconnectAttempt, 5)));
    const jitter = Math.floor(Math.random() * 400);
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect().catch(() => {});
    }, baseMs + jitter);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        const sentAt = Date.now();
        this.sendRpc({ ping: 1 }, 6000)
          .then(() => {
            this.lastLatencyMs = Date.now() - sentAt;
          })
          .catch(() => {
            try {
              this.ws?.terminate();
            } catch {
              // ignore
            }
          });
      }
    }, 20_000);
  }

  private stopHeartbeat(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private rejectAllPending(err: Error): void {
    for (const [id, item] of this.pending.entries()) {
      clearTimeout(item.timeout);
      item.reject(err);
      this.pending.delete(id);
    }
  }

  private sendRpc(payload: Record<string, unknown>, timeoutMs = 10_000): Promise<Record<string, unknown>> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Deriv market feed is not currently connected.'));
    }
    const reqId = this.reqIdCounter++;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error('Deriv WebSocket request timed out.'));
      }, timeoutMs);
      this.pending.set(reqId, { resolve, reject, timeout });
      this.ws!.send(JSON.stringify({ ...payload, req_id: reqId }));
    });
  }

  private async oneShotPublicRpc(payload: Record<string, unknown>, timeoutMs = 10_000): Promise<Record<string, unknown>> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return this.sendRpc(payload, timeoutMs);
    }
    if (process.env.VITEST || process.env.NODE_ENV === 'test') {
      throw new Error('Deriv market feed is not currently connected.');
    }

    const wsUrl = this.resolvePublicWsUrl();
    const reqId = this.reqIdCounter++;
    const socket = new WebSocket(wsUrl);

    try {
      return await new Promise<Record<string, unknown>>((resolve, reject) => {
        let settled = false;
        const finishResolve = (val: Record<string, unknown>) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(val);
          }
        };
        const finishReject = (err: Error) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(err);
          }
        };

        const timer = setTimeout(() => {
          finishReject(new Error('Deriv one-shot public WebSocket request timed out.'));
        }, timeoutMs);

        socket.on('open', () => {
          try {
            socket.send(JSON.stringify({ ...payload, req_id: reqId }));
          } catch (err) {
            finishReject(err instanceof Error ? err : new Error('Failed sending Deriv one-shot request.'));
          }
        });

        socket.on('message', (raw) => {
          try {
            const msg = JSON.parse(String(raw)) as Record<string, unknown>;
            if (msg.req_id !== undefined && Number(msg.req_id) !== reqId) return;
            if (msg.error && typeof msg.error === 'object') {
              const errObj = msg.error as { message?: string };
              finishReject(new Error(errObj.message || 'Deriv API returned an error.'));
              return;
            }
            finishResolve(msg);
          } catch {
            // ignore non-JSON frame
          }
        });

        socket.on('error', (err) => {
          finishReject(err instanceof Error ? err : new Error('Deriv one-shot socket error.'));
        });

        socket.on('close', () => {
          finishReject(new Error('Deriv one-shot socket closed before response.'));
        });
      });
    } finally {
      try {
        if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
          socket.close();
        }
      } catch {
        // ignore close error
      }
    }
  }

  private async sendOrOneShotRpc(payload: Record<string, unknown>, timeoutMs = 10_000): Promise<Record<string, unknown>> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return this.sendRpc(payload, timeoutMs);
    }
    return this.oneShotPublicRpc(payload, timeoutMs);
  }

  private handleMessage(raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    if (this.state !== 'CONNECTED' && !msg.error) {
      this.state = 'CONNECTED';
      this.lastError = null;
      this.emitStatus();
    }

    const reqId = typeof msg.req_id === 'number' ? msg.req_id : undefined;
    if (reqId && this.pending.has(reqId)) {
      const entry = this.pending.get(reqId)!;
      clearTimeout(entry.timeout);
      this.pending.delete(reqId);
      if (msg.error && typeof msg.error === 'object') {
        const errObj = msg.error as { message?: string };
        entry.reject(new Error(errObj.message || 'Deriv API returned an error.'));
      } else {
        entry.resolve(msg);
      }
    }

    if (msg.msg_type === 'tick' && msg.tick && typeof msg.tick === 'object') {
      const t = msg.tick as { symbol?: string; quote?: number; bid?: number; ask?: number; epoch?: number; id?: string };
      if (!t.symbol || typeof t.quote !== 'number') return;
      const subObj = msg.subscription as { id?: string } | undefined;
      if (subObj?.id || t.id) {
        this.subscriptionIds.set(t.symbol, String(subObj?.id || t.id));
        this.activeUpstreamSubscriptions.add(t.symbol);
      }
      const prev = this.latestTicks.get(t.symbol);
      const prevQuote = prev?.quote ?? t.quote;
      const changePct = prevQuote > 0 ? ((t.quote - prevQuote) / prevQuote) * 100 : 0;
      const now = Date.now();
      const liveTick: LiveTick = {
        symbol: t.symbol,
        quote: t.quote,
        bid: t.bid,
        ask: t.ask,
        epoch: t.epoch || Math.floor(now / 1000),
        changePct,
        prevQuote,
        receivedAt: now,
      };
      this.lastTickAt = now;
      this.latestTicks.set(t.symbol, liveTick);
      updateMarketFeedTelemetry({ state: 'CONNECTED', lastTickAt: now, lastError: null });
      this.broadcastTick(liveTick);
    }
  }

  private broadcastTick(tick: LiveTick): void {
    const listeners = this.tickListeners.get(tick.symbol);
    if (listeners) {
      for (const cb of listeners) {
        try {
          cb(tick);
        } catch {
          // ignore
        }
      }
    }
  }

  private formatMarketDisplayName(rawMarket: string, explicit?: unknown): string {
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

  private parseActiveSymbolsResponse(res: Record<string, unknown>): MarketSymbol[] {
    if (!Array.isArray(res.active_symbols)) return [];
    return (res.active_symbols as Array<Record<string, unknown>>)
      .map((s): MarketSymbol | null => {
        const sym = typeof s.underlying_symbol === 'string'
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
          marketDisplayName: this.formatMarketDisplayName(market, s.market_display_name),
          exchangeIsOpen: Boolean(s.exchange_is_open ?? true),
        };
      })
      .filter((item): item is MarketSymbol => item !== null)
      .slice(0, 250);
  }

  public async ensureFreshSymbols(force = false): Promise<MarketSymbol[]> {
    const SYMBOL_CACHE_TTL_MS = 10 * 60 * 1000;
    if (
      !force &&
      this.symbolsFetchedAt !== null &&
      Date.now() - this.symbolsFetchedAt < SYMBOL_CACHE_TTL_MS &&
      this.activeSymbols.length > 0
    ) {
      return this.activeSymbols;
    }
    try {
      const res = await this.sendOrOneShotRpc({ active_symbols: 'brief' }, 10_000);
      const parsed = this.parseActiveSymbolsResponse(res);
      if (parsed.length > 0) {
        this.activeSymbols = parsed;
        this.symbolsFetchedAt = Date.now();
        this.emitStatus();
      }
    } catch {
      // Retain existing catalog cleanly if upstream is temporarily unavailable
    }
    return this.activeSymbols;
  }

  public getActiveSymbolsMeta(): {
    symbols: MarketSymbol[];
    source: 'DERIV_LIVE' | 'FALLBACK';
    stale: boolean;
  } {
    const isLive = this.symbolsFetchedAt !== null;
    const stale = !isLive || Date.now() - this.symbolsFetchedAt! > 15 * 60 * 1000;
    return {
      symbols: this.activeSymbols,
      source: isLive ? 'DERIV_LIVE' : 'FALLBACK',
      stale,
    };
  }

  private async bootstrapFeed(): Promise<void> {
    try {
      const res = await this.sendRpc({ active_symbols: 'brief' }, 12_000);
      const parsed = this.parseActiveSymbolsResponse(res);
      if (parsed.length > 0) {
        this.activeSymbols = parsed;
        this.symbolsFetchedAt = Date.now();
        this.emitStatus();
        this.hydrateCatalogQuotes(parsed).catch(() => {});
      }
    } catch {
      // Keep fallback symbol directory cleanly if upstream is unreachable
    }

    for (const symbol of this.subscribedSymbols) {
      this.ensureSymbolSubscribed(symbol).catch(() => {});
    }
  }

  private async hydrateCatalogQuotes(catalog: MarketSymbol[]): Promise<void> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (process.env.VITEST || process.env.NODE_ENV === 'test') return;

    const remaining = catalog
      .map((s) => s.symbol)
      .filter((sym) => !this.subscribedSymbols.has(sym) && !this.latestTicks.has(sym));

    const CHUNK_SIZE = 12;
    for (let i = 0; i < remaining.length; i += CHUNK_SIZE) {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) break;
      const chunk = remaining.slice(i, i + CHUNK_SIZE);
      await Promise.allSettled(
        chunk.map(async (sym) => {
          const resp = await this.sendRpc(
            { ticks_history: sym, count: 2, end: 'latest', style: 'ticks' },
            8_000
          );
          const hist = resp.history as { prices?: unknown[]; times?: unknown[] } | undefined;
          if (!hist || !Array.isArray(hist.prices) || hist.prices.length === 0) return;
          const quote = Number(hist.prices[hist.prices.length - 1]);
          if (!Number.isFinite(quote)) return;
          const prevQuote =
            hist.prices.length > 1 && Number.isFinite(Number(hist.prices[hist.prices.length - 2]))
              ? Number(hist.prices[hist.prices.length - 2])
              : quote;
          const epoch =
            Array.isArray(hist.times) && hist.times.length > 0
              ? Number(hist.times[hist.times.length - 1])
              : Math.floor(Date.now() / 1000);
          const changePct = prevQuote > 0 ? ((quote - prevQuote) / prevQuote) * 100 : 0;
          if (!this.latestTicks.has(sym)) {
            this.latestTicks.set(sym, {
              symbol: sym,
              quote,
              epoch,
              changePct,
              prevQuote,
              receivedAt: Date.now(),
            });
          }
        })
      );
    }
  }

  public async ensureSymbolSubscribed(symbol: string): Promise<void> {
    const clean = symbol.trim();
    if (!clean) return;
    this.subscribedSymbols.add(clean);
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (this.activeUpstreamSubscriptions.has(clean)) return;

    if (this.activeUpstreamSubscriptions.size >= MAX_SERVER_LIVE_SUBSCRIPTIONS && !SERVER_CORE_SYMBOLS.includes(clean)) {
      const oldestNonCore = Array.from(this.activeUpstreamSubscriptions).find((s) => !SERVER_CORE_SYMBOLS.includes(s));
      if (oldestNonCore) {
        await this.unsubscribeSymbol(oldestNonCore).catch(() => {});
      }
    }

    const existingFlight = this.inFlightSubscriptions.get(clean);
    if (existingFlight) {
      return existingFlight;
    }

    const lastAttempt = this.lastSubscribeAttemptAt.get(clean) || 0;
    if (Date.now() - lastAttempt < 1200) {
      return;
    }
    this.lastSubscribeAttemptAt.set(clean, Date.now());

    const flight = (async () => {
      try {
        const res = await this.sendRpc({ ticks: clean, subscribe: 1 }, 6000);
        this.activeUpstreamSubscriptions.add(clean);
        const subId = (res.subscription as { id?: string } | undefined)?.id;
        if (subId) {
          this.subscriptionIds.set(clean, String(subId));
        }
      } catch {
        // Retry allowed after cooldown if upstream failed
      } finally {
        this.inFlightSubscriptions.delete(clean);
      }
    })();

    this.inFlightSubscriptions.set(clean, flight);
    return flight;
  }

  public async unsubscribeSymbol(symbol: string): Promise<void> {
    const clean = symbol.trim();
    const subId = this.subscriptionIds.get(clean);
    this.activeUpstreamSubscriptions.delete(clean);
    this.subscriptionIds.delete(clean);
    if (subId && this.ws && this.ws.readyState === WebSocket.OPEN) {
      await this.sendRpc({ forget: subId }, 4000).catch(() => {});
    }
  }

  public getActiveSymbols(): MarketSymbol[] {
    return this.activeSymbols;
  }

  public getLatestTicks(): LiveTick[] {
    return Array.from(this.latestTicks.values());
  }

  public getTick(symbol: string): LiveTick | undefined {
    return this.latestTicks.get(symbol);
  }

  public async getCandles(symbol: string, granularity = 60, count = 300): Promise<{
    candles: CandleBar[];
    source: 'DERIV_LIVE' | 'UNAVAILABLE';
  }> {
    const cacheKey = `${symbol}:${granularity}:${count}`;
    const cached = this.candleCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < 10_000) {
      return { candles: cached.candles, source: 'DERIV_LIVE' };
    }

    try {
      const resp = await this.sendOrOneShotRpc(
        {
          ticks_history: symbol,
          adjust_start_time: 1,
          count,
          end: 'latest',
          granularity,
          style: 'candles',
        },
        12_000
      );
      if (Array.isArray(resp.candles)) {
        const candles: CandleBar[] = (resp.candles as Array<Record<string, unknown>>).map((c) => ({
          time: Number(c.epoch),
          open: Number(c.open),
          high: Number(c.high),
          low: Number(c.low),
          close: Number(c.close),
        }));
        this.candleCache.set(cacheKey, { candles, fetchedAt: Date.now() });
        return { candles, source: 'DERIV_LIVE' };
      }
    } catch {
      // fall through to cached or unavailable
    }

    if (cached) {
      return { candles: cached.candles, source: 'DERIV_LIVE' };
    }

    return { candles: [], source: 'UNAVAILABLE' };
  }

  public async getContractsFor(symbol: string, _currency = 'USD'): Promise<unknown[]> {
    try {
      const resp = await this.sendOrOneShotRpc({ contracts_for: symbol }, 10_000);
      const cf = resp.contracts_for as { available?: unknown[] } | unknown[] | undefined;
      if (Array.isArray(cf)) return cf;
      const contracts = cf?.available;
      return Array.isArray(contracts) ? contracts : [];
    } catch {
      return [];
    }
  }

  public async getPriceProposal(params: {
    symbol: string;
    contractType: 'CALL' | 'PUT';
    stake: number;
    duration: number;
    durationUnit: 't' | 's' | 'm';
    currency: string;
  }): Promise<Record<string, unknown>> {
    const resp = await this.sendOrOneShotRpc({
      proposal: 1,
      amount: params.stake,
      basis: 'stake',
      contract_type: params.contractType,
      currency: params.currency,
      duration: params.duration,
      duration_unit: params.durationUnit,
      underlying_symbol: params.symbol,
    });
    return (resp.proposal as Record<string, unknown>) || {};
  }

  public async mintAuthenticatedWsUrl(userId: string, accountLoginId: string): Promise<string> {
    const validAccessToken = await ensureValidDerivAccessToken(userId);
    const conn = store.getDerivConnection(userId);
    if (!conn || conn.status !== 'CONNECTED' || !validAccessToken) {
      throw new Error('Deriv account is not connected or authorization expired.');
    }

    try {
      // Single-use OTP URL (valid for 120s); never send legacy authorize message over this socket.
      return await mintDerivOtpWebSocketUrl({
        accessToken: validAccessToken,
        accountLoginId,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('(401)') || msg.includes('(403)')) {
        handleDerivTokenExpired(userId, 'Deriv OAuth token was rejected; please reauthorize.');
      }
      throw err;
    }
  }

  public async executeContractOrder(params: {
    userId: string;
    accountLoginId: string;
    symbol: string;
    contractType: 'CALL' | 'PUT';
    stake: number;
    duration: number;
    durationUnit: 't' | 's' | 'm';
    currency: string;
  }): Promise<{
    contractId: string;
    transactionRef: string;
    buyPrice: number;
    payout: number;
    entrySpot?: number;
  }> {
    const otpWsUrl = await this.mintAuthenticatedWsUrl(params.userId, params.accountLoginId);

    return new Promise((resolve, reject) => {
      const authSocket = new WebSocket(otpWsUrl);
      const timer = setTimeout(() => {
        try {
          authSocket.close();
        } catch {
          // ignore
        }
        const err = new Error('Execution socket timed out waiting for Deriv confirmation.');
        recordExecutionSocketResult(false, err.message);
        reject(err);
      }, 15_000);

      authSocket.on('open', () => {
        authSocket.send(
          JSON.stringify({
            proposal: 1,
            amount: params.stake,
            basis: 'stake',
            contract_type: params.contractType,
            currency: params.currency,
            duration: params.duration,
            duration_unit: params.durationUnit,
            underlying_symbol: params.symbol,
            req_id: 100,
          })
        );
      });

      authSocket.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw)) as {
            error?: { message?: string };
            proposal?: { id?: string; ask_price?: number; payout?: number };
            buy?: {
              contract_id?: string | number;
              transaction_id?: string | number;
              buy_price?: number;
              payout?: number;
              spot?: number;
            };
          };
          if (msg.error) {
            clearTimeout(timer);
            authSocket.close();
            const err = new Error(msg.error.message || 'Deriv rejected order execution.');
            recordExecutionSocketResult(false, err.message);
            reject(err);
            return;
          }
          if (msg.proposal?.id) {
            const askPrice = Number(msg.proposal.ask_price);
            if (!Number.isFinite(askPrice) || askPrice <= 0 || askPrice > params.stake * 1.01) {
              clearTimeout(timer);
              authSocket.close();
              const err = new Error(
                `Order aborted: Deriv proposal ask price (${Number.isFinite(askPrice) ? askPrice : 'invalid'}) exceeds permitted stake limit (${(params.stake * 1.01).toFixed(2)}).`
              );
              recordExecutionSocketResult(false, err.message);
              reject(err);
              return;
            }
            authSocket.send(
              JSON.stringify({
                buy: msg.proposal.id,
                price: askPrice,
                req_id: 101,
              })
            );
            return;
          }
          if (msg.buy) {
            clearTimeout(timer);
            authSocket.close();
            recordExecutionSocketResult(true);
            resolve({
              contractId: String(msg.buy.contract_id || ''),
              transactionRef: String(msg.buy.transaction_id || ''),
              buyPrice: Number(msg.buy.buy_price || params.stake),
              payout: Number(msg.buy.payout || 0),
              entrySpot: msg.buy.spot !== undefined ? Number(msg.buy.spot) : undefined,
            });
          }
        } catch (err) {
          clearTimeout(timer);
          authSocket.close();
          const normalized = err instanceof Error ? err : new Error('Failed parsing Deriv order response.');
          recordExecutionSocketResult(false, normalized.message);
          reject(normalized);
        }
      });

      authSocket.on('error', (err) => {
        clearTimeout(timer);
        const normalized = new Error(err.message || 'Deriv execution socket error.');
        recordExecutionSocketResult(false, normalized.message);
        reject(normalized);
      });
    });
  }

  public async sellOpenContract(params: {
    userId: string;
    accountLoginId: string;
    contractId: string;
    price?: number;
  }): Promise<{ soldFor: number; transactionId: string }> {
    const otpWsUrl = await this.mintAuthenticatedWsUrl(params.userId, params.accountLoginId);

    return new Promise((resolve, reject) => {
      const authSocket = new WebSocket(otpWsUrl);
      const timer = setTimeout(() => {
        try {
          authSocket.close();
        } catch {
          // ignore
        }
        reject(new Error('Sell request timed out.'));
      }, 15_000);

      authSocket.on('open', () => {
        authSocket.send(
          JSON.stringify({
            sell: Number(params.contractId) || params.contractId,
            price: params.price ?? 0,
            req_id: 202,
          })
        );
      });

      authSocket.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw)) as {
            error?: { message?: string };
            sell?: { sold_for?: number; transaction_id?: string | number };
          };
          if (msg.error) {
            clearTimeout(timer);
            authSocket.close();
            reject(new Error(msg.error.message || 'Deriv rejected sell request.'));
            return;
          }
          if (msg.sell) {
            clearTimeout(timer);
            authSocket.close();
            resolve({
              soldFor: Number(msg.sell.sold_for || 0),
              transactionId: String(msg.sell.transaction_id || ''),
            });
          }
        } catch (err) {
          clearTimeout(timer);
          authSocket.close();
          reject(err instanceof Error ? err : new Error('Failed parsing sell response.'));
        }
      });

      authSocket.on('error', (err) => {
        clearTimeout(timer);
        reject(new Error(err.message || 'Deriv sell socket error.'));
      });
    });
  }

  public async checkOpenContracts(params: {
    userId: string;
    accountLoginId: string;
    contractIds: string[];
  }): Promise<
    Record<
      string,
      {
        contractId: string;
        isSold: boolean;
        status?: string;
        sellPrice?: number;
        payout?: number;
        profit?: number;
        exitSpot?: number;
        currentSpot?: number;
      }
    >
  > {
    const ids = Array.from(new Set(params.contractIds.map((c) => c.trim()).filter(Boolean)));
    if (ids.length === 0) return {};

    const otpWsUrl = await this.mintAuthenticatedWsUrl(params.userId, params.accountLoginId);
    const results: Record<
      string,
      {
        contractId: string;
        isSold: boolean;
        status?: string;
        sellPrice?: number;
        payout?: number;
        profit?: number;
        exitSpot?: number;
        currentSpot?: number;
      }
    > = {};

    const authSocket = new WebSocket(otpWsUrl);
    try {
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const reqMap = new Map<number, string>();
        let reqSeq = 3000;

        const done = (err?: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (err && Object.keys(results).length === 0) {
            reject(err);
          } else {
            resolve();
          }
        };

        const timer = setTimeout(() => {
          done();
        }, 8_000);

        authSocket.on('open', () => {
          for (const cid of ids) {
            const reqId = reqSeq++;
            reqMap.set(reqId, cid);
            authSocket.send(
              JSON.stringify({
                proposal_open_contract: 1,
                contract_id: Number(cid) || cid,
                req_id: reqId,
              })
            );
          }
        });

        authSocket.on('message', (raw) => {
          try {
            const msg = JSON.parse(String(raw)) as {
              req_id?: number;
              error?: { message?: string };
              proposal_open_contract?: {
                contract_id?: string | number;
                is_sold?: number | boolean;
                status?: string;
                sell_price?: number | string;
                payout?: number | string;
                profit?: number | string;
                exit_tick?: number | string;
                current_spot?: number | string;
              };
            };
            const reqId = typeof msg.req_id === 'number' ? msg.req_id : undefined;
            if (msg.error && reqId && reqMap.has(reqId)) {
              reqMap.delete(reqId);
            } else if (msg.proposal_open_contract) {
              const poc = msg.proposal_open_contract;
              const cid = String(poc.contract_id || (reqId ? reqMap.get(reqId) : '') || '');
              if (cid) {
                const isSold = poc.is_sold === 1 || poc.is_sold === true || poc.status === 'won' || poc.status === 'lost' || poc.status === 'sold';
                results[cid] = {
                  contractId: cid,
                  isSold,
                  status: typeof poc.status === 'string' ? poc.status.toLowerCase() : undefined,
                  sellPrice: poc.sell_price !== undefined ? Number(poc.sell_price) : undefined,
                  payout: poc.payout !== undefined ? Number(poc.payout) : undefined,
                  profit: poc.profit !== undefined ? Number(poc.profit) : undefined,
                  exitSpot: poc.exit_tick !== undefined ? Number(poc.exit_tick) : undefined,
                  currentSpot: poc.current_spot !== undefined ? Number(poc.current_spot) : undefined,
                };
              }
              if (reqId) reqMap.delete(reqId);
            }
            if (reqMap.size === 0) {
              done();
            }
          } catch {
            // ignore non-JSON frame
          }
        });

        authSocket.on('error', (err) => {
          done(new Error(err.message || 'Deriv settlement check socket error.'));
        });

        authSocket.on('close', () => {
          done();
        });
      });
    } finally {
      try {
        if (authSocket.readyState === WebSocket.OPEN || authSocket.readyState === WebSocket.CONNECTING) {
          authSocket.close();
        }
      } catch {
        // ignore close error
      }
    }

    return results;
  }

  public async reconcileContractsViaProfitTableOrStatement(params: {
    userId: string;
    accountLoginId: string;
    contractIds: string[];
    dateFromEpoch?: number;
  }): Promise<
    Record<
      string,
      {
        contractId: string;
        status: 'WON' | 'LOST' | 'SOLD';
        payout: number;
        profit: number;
        settledAt?: string;
      }
    >
  > {
    const ids = new Set(params.contractIds.map((c) => c.trim()).filter(Boolean));
    if (ids.size === 0) return {};

    const otpWsUrl = await this.mintAuthenticatedWsUrl(params.userId, params.accountLoginId);
    const out: Record<
      string,
      {
        contractId: string;
        status: 'WON' | 'LOST' | 'SOLD';
        payout: number;
        profit: number;
        settledAt?: string;
      }
    > = {};

    const authSocket = new WebSocket(otpWsUrl);
    try {
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        let statementSent = false;
        const done = (err?: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (err && Object.keys(out).length === 0) reject(err);
          else resolve();
        };

        const timer = setTimeout(() => done(), 8_000);

        authSocket.on('open', () => {
          authSocket.send(
            JSON.stringify({
              profit_table: 1,
              description: 1,
              limit: 50,
              sort: 'DESC',
              ...(params.dateFromEpoch ? { date_from: params.dateFromEpoch } : {}),
              req_id: 4100,
            })
          );
        });

        authSocket.on('message', (raw) => {
          try {
            const msg = JSON.parse(String(raw)) as {
              req_id?: number;
              profit_table?: {
                transactions?: Array<{
                  contract_id?: string | number;
                  buy_price?: number | string;
                  sell_price?: number | string;
                  sell_time?: number;
                }>;
              };
              statement?: {
                transactions?: Array<{
                  action_type?: string;
                  contract_id?: string | number;
                  amount?: number | string;
                  transaction_time?: number;
                }>;
              };
            };

            if (msg.profit_table && Array.isArray(msg.profit_table.transactions)) {
              for (const tx of msg.profit_table.transactions) {
                const cid = tx.contract_id !== undefined ? String(tx.contract_id) : '';
                if (!cid || !ids.has(cid)) continue;
                const buyPrice = Number(tx.buy_price ?? 0);
                const sellPrice = Number(tx.sell_price ?? 0);
                const profit = Number((sellPrice - buyPrice).toFixed(2));
                const status: 'WON' | 'LOST' | 'SOLD' = profit > 0 ? 'WON' : sellPrice > 0 ? 'SOLD' : 'LOST';
                out[cid] = {
                  contractId: cid,
                  status,
                  payout: Number(sellPrice.toFixed(2)),
                  profit,
                  settledAt: tx.sell_time ? new Date(tx.sell_time * 1000).toISOString() : undefined,
                };
              }
              const unresolved = Array.from(ids).some((cid) => !out[cid]);
              if (unresolved && !statementSent) {
                statementSent = true;
                authSocket.send(
                  JSON.stringify({
                    statement: 1,
                    description: 1,
                    limit: 50,
                    ...(params.dateFromEpoch ? { date_from: params.dateFromEpoch } : {}),
                    req_id: 4101,
                  })
                );
                return;
              }
              done();
              return;
            }

            if (msg.statement && Array.isArray(msg.statement.transactions)) {
              for (const tx of msg.statement.transactions) {
                if (tx.action_type !== 'sell') continue;
                const cid = tx.contract_id !== undefined ? String(tx.contract_id) : '';
                if (!cid || !ids.has(cid) || out[cid]) continue;
                const amount = Number(tx.amount ?? 0);
                out[cid] = {
                  contractId: cid,
                  status: amount > 0 ? 'WON' : 'LOST',
                  payout: Number(Math.max(0, amount).toFixed(2)),
                  profit: Number(amount.toFixed(2)),
                  settledAt: tx.transaction_time ? new Date(tx.transaction_time * 1000).toISOString() : undefined,
                };
              }
              done();
            } else if (msg.req_id === 4101 || (msg.req_id === 4100 && !statementSent)) {
              done();
            }
          } catch {
            // ignore non-JSON frame
          }
        });

        authSocket.on('error', (err) => {
          done(new Error(err.message || 'Deriv reconciliation socket error.'));
        });
        authSocket.on('close', () => done());
      });
    } finally {
      try {
        if (authSocket.readyState === WebSocket.OPEN || authSocket.readyState === WebSocket.CONNECTING) {
          authSocket.close();
        }
      } catch {
        // ignore close error
      }
    }

    return out;
  }

  public subscribeTick(symbol: string, cb: (tick: LiveTick) => void): () => void {
    this.ensureSymbolSubscribed(symbol).catch(() => {});
    if (!this.tickListeners.has(symbol)) {
      this.tickListeners.set(symbol, new Set());
    }
    this.tickListeners.get(symbol)!.add(cb);
    return () => {
      this.tickListeners.get(symbol)?.delete(cb);
    };
  }

  public onStatusChange(cb: (status: ReturnType<DerivMarketGateway['getStatus']>) => void): () => void {
    this.statusListeners.add(cb);
    return () => {
      this.statusListeners.delete(cb);
    };
  }
}

export const derivGateway = new DerivMarketGateway();
