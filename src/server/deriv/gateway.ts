import type { IncomingMessage } from 'http';
import type { Duplex } from 'stream';
import WebSocket, { WebSocketServer } from 'ws';
import type { CandleBar, LiveTick, MarketSymbol } from '../../shared/types.ts';
import { getDerivOAuthConfig, mintDerivOtpWebSocketUrl, pauseUserBotsForReauth, refreshDerivAccessToken } from './oauth.ts';
import { store } from '../store/persistence.ts';

export type GatewayConnectionState = 'CONNECTED' | 'CONNECTING' | 'RECONNECTING' | 'DISCONNECTED';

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

class DerivMarketGateway {
  private ws: WebSocket | null = null;
  private wss: WebSocketServer;
  private state: GatewayConnectionState = 'DISCONNECTED';
  private reqIdCounter = 1;
  private pending = new Map<number, PendingRpc>();
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private startedAt = Date.now();
  private lastTickAt: number | null = null;
  private lastLatencyMs = 0;

  private activeSymbols: MarketSymbol[] = [...DEFAULT_FALLBACK_SYMBOLS];
  private subscribedSymbols = new Set<string>(['R_100', 'R_75', '1HZ100V', 'frxEURUSD', 'frxXAUUSD', 'cryBTCUSD']);
  private activeUpstreamSubscriptions = new Set<string>();
  private subscriptionIds = new Map<string, string>();
  private inFlightSubscriptions = new Map<string, Promise<void>>();
  private consecutivePublicFailures = 0;
  private latestTicks = new Map<string, LiveTick>();
  private candleCache = new Map<string, { candles: CandleBar[]; fetchedAt: number }>();

  private tickListeners = new Map<string, Set<(tick: LiveTick) => void>>();
  private statusListeners = new Set<(status: ReturnType<DerivMarketGateway['getStatus']>) => void>();

  constructor() {
    this.wss = new WebSocketServer({ noServer: true });
    this.wss.on('connection', (client) => {
      try {
        client.send(JSON.stringify({ type: 'status', data: this.getStatus() }));
        for (const tick of this.latestTicks.values()) {
          client.send(JSON.stringify({ type: 'tick', data: tick }));
        }
      } catch {
        // ignore closed socket during initial handshake
      }
      client.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw)) as { action?: string; symbol?: string };
          if (!msg || typeof msg !== 'object') return;
          if (msg.action === 'subscribe' && typeof msg.symbol === 'string' && msg.symbol.trim()) {
            this.ensureSymbolSubscribed(msg.symbol.trim()).catch(() => {});
          } else if (msg.action === 'unsubscribe' && typeof msg.symbol === 'string' && msg.symbol.trim()) {
            const sym = msg.symbol.trim();
            if ((this.tickListeners.get(sym)?.size ?? 0) === 0 && this.wss.clients.size <= 1) {
              this.unsubscribeSymbol(sym).catch(() => {});
            }
          }
        } catch {
          // ignore invalid client frame
        }
      });
      client.on('error', () => {
        try {
          client.close();
        } catch {
          // ignore
        }
      });
    });
  }

  private resolvePublicWsUrl(): string {
    const explicit = process.env.DERIV_PUBLIC_WS_URL?.trim();
    if (explicit) return explicit;
    const cfg = getDerivOAuthConfig();
    if (cfg.clientId && this.consecutivePublicFailures % 2 === 0) {
      return `wss://ws.derivws.com/websockets/v3?app_id=${encodeURIComponent(cfg.clientId)}`;
    }
    if (cfg.clientId && this.consecutivePublicFailures >= 2) {
      return 'wss://api.derivws.com/trading/v1/options/ws/public';
    }
    if (cfg.clientId) {
      return `wss://ws.derivws.com/websockets/v3?app_id=${encodeURIComponent(cfg.clientId)}`;
    }
    return 'wss://api.derivws.com/trading/v1/options/ws/public';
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
      activeSymbolsCount: this.activeSymbols.length,
      subscribedSymbolsCount: this.subscribedSymbols.size,
      connectedClientsCount: this.wss.clients.size,
      latencyMs: this.lastLatencyMs,
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
      source: this.resolvePublicWsUrl().includes('ws.derivws.com') ? 'DERIV_PUBLIC_WS_V3' : 'DERIV_PUBLIC_WS_OPTIONS',
    };
  }

  private emitStatus(): void {
    const status = this.getStatus();
    for (const cb of this.statusListeners) {
      try {
        cb(status);
      } catch {
        // ignore listener failure
      }
    }
    const payload = JSON.stringify({ type: 'status', data: status });
    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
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
          this.state = 'CONNECTED';
          this.reconnectAttempt = 0;
          this.consecutivePublicFailures = 0;
          this.emitStatus();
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
            this.consecutivePublicFailures += 1;
            this.state = 'RECONNECTING';
            this.emitStatus();
            this.scheduleReconnect();
          }
          done();
        });

        socket.on('error', () => {
          clearTimeout(connectTimeout);
          this.consecutivePublicFailures += 1;
          done();
        });
      } catch {
        this.consecutivePublicFailures += 1;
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

  private handleMessage(raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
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
      const liveTick: LiveTick = {
        symbol: t.symbol,
        quote: t.quote,
        bid: t.bid,
        ask: t.ask,
        epoch: t.epoch || Math.floor(Date.now() / 1000),
        changePct,
        prevQuote,
        receivedAt: Date.now(),
      };
      this.lastTickAt = Date.now();
      this.latestTicks.set(t.symbol, liveTick);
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
    const frame = JSON.stringify({ type: 'tick', data: tick });
    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(frame);
      }
    }
  }

  private async bootstrapFeed(): Promise<void> {
    try {
      const res = await this.sendRpc({ active_symbols: 'brief', product_type: 'basic' }, 12_000);
      if (Array.isArray(res.active_symbols)) {
        this.activeSymbols = (res.active_symbols as Array<Record<string, unknown>>)
          .filter((s) => typeof s.symbol === 'string')
          .slice(0, 120)
          .map((s) => ({
            symbol: String(s.symbol),
            displayName: String(s.display_name || s.symbol),
            market: String(s.market || 'derived'),
            submarket: String(s.submarket || ''),
            pip: Number(s.pip || 0.01),
            marketDisplayName: String(s.market_display_name || s.market || 'Market'),
            exchangeIsOpen: Boolean(s.exchange_is_open ?? true),
          }));
      }
    } catch {
      // Keep fallback symbol directory cleanly if upstream is unreachable
    }

    for (const symbol of this.subscribedSymbols) {
      this.ensureSymbolSubscribed(symbol).catch(() => {});
    }
  }

  public async ensureSymbolSubscribed(symbol: string): Promise<void> {
    const clean = symbol.trim();
    if (!clean) return;
    this.subscribedSymbols.add(clean);
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (this.activeUpstreamSubscriptions.has(clean)) return;

    const existingFlight = this.inFlightSubscriptions.get(clean);
    if (existingFlight) {
      return existingFlight;
    }

    const flight = (async () => {
      try {
        const res = await this.sendRpc({ ticks: clean, subscribe: 1 }, 6000);
        this.activeUpstreamSubscriptions.add(clean);
        const subId = (res.subscription as { id?: string } | undefined)?.id;
        if (subId) {
          this.subscriptionIds.set(clean, String(subId));
        }
      } catch {
        // Retry allowed on next subscription call if upstream failed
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

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        const resp = await this.sendRpc(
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
    }

    if (cached) {
      return { candles: cached.candles, source: 'DERIV_LIVE' };
    }

    return { candles: [], source: 'UNAVAILABLE' };
  }

  public async getContractsFor(symbol: string, currency = 'USD'): Promise<unknown[]> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return [];
    try {
      const resp = await this.sendRpc({ contracts_for: symbol, currency, product_type: 'basic' }, 10_000);
      const contracts = (resp.contracts_for as { available?: unknown[] } | undefined)?.available;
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
    const resp = await this.sendRpc({
      proposal: 1,
      amount: params.stake,
      basis: 'stake',
      contract_type: params.contractType,
      currency: params.currency,
      duration: params.duration,
      duration_unit: params.durationUnit,
      symbol: params.symbol,
    });
    return (resp.proposal as Record<string, unknown>) || {};
  }

  public async mintAuthenticatedWsUrl(userId: string, accountLoginId: string): Promise<string> {
    let conn = store.getDerivConnection(userId);
    if (!conn || conn.status !== 'CONNECTED' || !conn.accessToken) {
      throw new Error('Deriv account is not connected or authorization expired.');
    }
    if (conn.expiresAt && Date.now() > new Date(conn.expiresAt).getTime() - 15_000) {
      const ok = await refreshDerivAccessToken(userId);
      if (!ok) {
        store.updateDerivStatus(userId, 'EXPIRED', 'Deriv access token expired; reauthorize to trade.');
        pauseUserBotsForReauth(userId, 'Deriv authorization expired.');
        throw new Error('Deriv authorization expired. Please reconnect your Deriv account.');
      }
      conn = store.getDerivConnection(userId)!;
    }

    try {
      return await mintDerivOtpWebSocketUrl({
        accessToken: conn.accessToken!,
        accountLoginId,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('(401)') || msg.includes('(403)')) {
        const refreshed = await refreshDerivAccessToken(userId);
        if (refreshed) {
          const freshConn = store.getDerivConnection(userId);
          if (freshConn?.accessToken) {
            return await mintDerivOtpWebSocketUrl({
              accessToken: freshConn.accessToken,
              accountLoginId,
            });
          }
        }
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
        reject(new Error('Execution socket timed out waiting for Deriv confirmation.'));
      }, 15_000);

      authSocket.on('open', () => {
        authSocket.send(
          JSON.stringify({
            buy: 1,
            price: params.stake,
            parameters: {
              amount: params.stake,
              basis: 'stake',
              contract_type: params.contractType,
              currency: params.currency,
              duration: params.duration,
              duration_unit: params.durationUnit,
              symbol: params.symbol,
            },
            req_id: 101,
          })
        );
      });

      authSocket.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw)) as {
            error?: { message?: string };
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
            reject(new Error(msg.error.message || 'Deriv rejected order execution.'));
            return;
          }
          if (msg.buy) {
            clearTimeout(timer);
            authSocket.close();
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
          reject(err instanceof Error ? err : new Error('Failed parsing Deriv order response.'));
        }
      });

      authSocket.on('error', (err) => {
        clearTimeout(timer);
        reject(new Error(err.message || 'Deriv execution socket error.'));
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

  public handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.wss.emit('connection', ws, req);
    });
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
