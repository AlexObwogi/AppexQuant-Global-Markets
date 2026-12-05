/**
 * QUANTIS — Centralized Deriv Public WebSocket Connection Manager
 *
 * WebSocket Hygiene Rules:
 * - Single module-level singleton outside React components for public market data only.
 * - Authenticated trading/settlement sockets stay strictly server-side.
 * - If a socket is OPEN or CONNECTING, reuse it instead of creating another.
 * - Close only when OPEN; if CONNECTING, track pending close per WebSocket instance so
 *   an immediate reconnect never cancels closure of the superseded socket.
 * - Reconnect with exponential backoff and jitter.
 * - Cancel pending reconnect timers on dispose.
 * - Heartbeat ping every ~28 seconds.
 * - Resubscribe to active subscriptions after reconnect.
 */

import type { LiveTick, MarketSymbol } from '../shared/types.ts';

const PUBLIC_WS_URL = 'wss://api.derivws.com/trading/v1/options/ws/public';
const PING_INTERVAL_MS = 28_000;

export type SocketState = 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'ERROR';

export interface TickListener {
  (tick: LiveTick): void;
}

export interface StatusListener {
  (status: { state: SocketState; lastTickAt: number | null; latencyMs: number; stale: boolean; symbolsCount?: number }): void;
}

// -------------------------------------------------------------
// PUBLIC DERIV WEBSOCKET MANAGER (Singleton)
// -------------------------------------------------------------
export class PublicDerivSocketManager {
  private ws: WebSocket | null = null;
  private state: SocketState = 'DISCONNECTED';
  private pendingCloseSockets = new WeakSet<WebSocket>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectAttempts = 0;
  private reqId = 1;
  private pendingRequests = new Map<number, { resolve: (res: any) => void; reject: (err: any) => void; timer: ReturnType<typeof setTimeout> }>();
  private activeSubscriptions = new Set<string>();
  private subscriptionIds = new Map<string, string>();
  private latestTicks = new Map<string, LiveTick>();
  private activeSymbols: MarketSymbol[] = [];
  private lastTickAt: number | null = null;
  private lastLatencyMs = 0;

  private tickListeners = new Map<string, Set<TickListener>>();
  private statusListeners = new Set<StatusListener>();

  public getState(): SocketState {
    return this.state;
  }

  public getStatus() {
    return {
      state: this.state,
      lastTickAt: this.lastTickAt,
      latencyMs: this.lastLatencyMs,
      stale: this.isStale(),
      symbolsCount: this.activeSymbols.length,
    };
  }

  public isStale(): boolean {
    if (!this.lastTickAt) return true;
    return Date.now() - this.lastTickAt > 25_000;
  }

  public getActiveSymbols(): MarketSymbol[] {
    return this.activeSymbols;
  }

  public getTick(symbol: string): LiveTick | undefined {
    return this.latestTicks.get(symbol);
  }

  public getLatestTicks(): LiveTick[] {
    return Array.from(this.latestTicks.values());
  }

  public onStatus(cb: StatusListener): () => void {
    this.statusListeners.add(cb);
    cb(this.getStatus());
    return () => this.statusListeners.delete(cb);
  }

  private emitStatus() {
    const s = this.getStatus();
    for (const cb of this.statusListeners) {
      try { cb(s); } catch {}
    }
  }

  public connect(): WebSocket | null {
    if (typeof WebSocket === 'undefined') return null;

    // Return existing live socket if already OPEN or CONNECTING (unless scheduled for deferred close)
    if (this.ws && !this.pendingCloseSockets.has(this.ws)) {
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        return this.ws;
      }
    }

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    this.state = this.reconnectAttempts > 0 ? 'RECONNECTING' : 'CONNECTING';
    this.emitStatus();

    try {
      const ws = new WebSocket(PUBLIC_WS_URL);
      this.ws = ws;

      ws.onopen = () => {
        if (this.pendingCloseSockets.has(ws) || this.ws !== ws) {
          this.pendingCloseSockets.delete(ws);
          try { ws.close(); } catch {}
          if (this.ws === ws) {
            this.ws = null;
            this.state = 'DISCONNECTED';
            this.emitStatus();
          }
          return;
        }

        this.reconnectAttempts = 0;
        this.state = 'CONNECTED';
        this.emitStatus();
        this.startHeartbeat();

        // Discover active symbols on connection
        this.send({ active_symbols: 'brief' }).then((res) => {
          if (Array.isArray(res?.active_symbols)) {
            this.activeSymbols = res.active_symbols.map((s: any) => {
              const sym = s.underlying_symbol || s.symbol || '';
              return {
                symbol: sym,
                displayName: s.underlying_symbol_name || s.display_name || sym,
                market: s.market || 'synthetic_index',
                submarket: s.submarket || '',
                pip: Number(s.pip_size ?? s.pip ?? 0.01),
                marketDisplayName: s.market_display_name || 'Derived',
                exchangeIsOpen: Boolean(s.exchange_is_open ?? true),
              };
            }).filter((s: MarketSymbol) => Boolean(s.symbol));
            this.emitStatus();
          }
        }).catch(() => {});

        // Resubscribe to all active symbol subscriptions
        for (const symbol of this.activeSubscriptions) {
          this.sendSubscribe(symbol).catch(() => {});
        }
      };

      ws.onmessage = (event) => {
        if (this.ws !== ws || this.pendingCloseSockets.has(ws)) return;
        try {
          const msg = JSON.parse(String(event.data));
          this.handleMessage(msg);
        } catch {}
      };

      ws.onerror = () => {
        if (this.ws !== ws || this.pendingCloseSockets.has(ws)) return;
        if (this.state !== 'DISCONNECTED') {
          this.state = 'ERROR';
          this.emitStatus();
        }
      };

      ws.onclose = () => {
        const wasPendingClose = this.pendingCloseSockets.has(ws);
        this.pendingCloseSockets.delete(ws);
        if (this.ws !== ws) {
          return;
        }
        this.stopHeartbeat();
        this.subscriptionIds.clear();
        this.rejectAllPending(new Error('Public socket closed'));
        this.ws = null;
        if (!wasPendingClose && this.state !== 'DISCONNECTED') {
          this.scheduleReconnect();
        } else {
          this.state = 'DISCONNECTED';
          this.emitStatus();
        }
      };

      return ws;
    } catch {
      this.scheduleReconnect();
      return null;
    }
  }

  private handleMessage(msg: any) {
    if (this.state !== 'CONNECTED' && !msg.error) {
      this.state = 'CONNECTED';
      this.emitStatus();
    }

    if (msg.req_id && this.pendingRequests.has(msg.req_id)) {
      const p = this.pendingRequests.get(msg.req_id)!;
      clearTimeout(p.timer);
      this.pendingRequests.delete(msg.req_id);
      if (msg.error) {
        p.reject(new Error(msg.error.message || 'Deriv error'));
      } else {
        p.resolve(msg);
      }
    }

    // Tick message
    if (msg.msg_type === 'tick' && msg.tick) {
      const t = msg.tick;
      if (!t.symbol || typeof t.quote !== 'number') return;
      const subId = msg.subscription?.id || t.id;
      if (subId) {
        this.subscriptionIds.set(t.symbol, String(subId));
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

      const listeners = this.tickListeners.get(t.symbol);
      if (listeners) {
        for (const cb of listeners) {
          try { cb(liveTick); } catch {}
        }
      }
    }
  }

  private scheduleReconnect() {
    if (this.reconnectTimer) return;
    const base = Math.min(25_000, 1000 * Math.pow(2, Math.min(this.reconnectAttempts, 4)));
    const jitter = Math.floor(Math.random() * 400);
    this.reconnectAttempts++;
    this.state = 'RECONNECTING';
    this.emitStatus();

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, base + jitter);
  }

  private startHeartbeat() {
    this.stopHeartbeat();
    this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        const start = Date.now();
        this.send({ ping: 1 }, 5000)
          .then(() => {
            this.lastLatencyMs = Date.now() - start;
            this.emitStatus();
          })
          .catch(() => {});
      }
    }, PING_INTERVAL_MS);
  }

  private stopHeartbeat() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private rejectAllPending(err: Error) {
    for (const [id, req] of this.pendingRequests.entries()) {
      clearTimeout(req.timer);
      req.reject(err);
      this.pendingRequests.delete(id);
    }
  }

  public send(payload: Record<string, unknown>, timeoutMs = 10_000): Promise<any> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.connect();
      return Promise.reject(new Error('Public WebSocket is connecting'));
    }
    const reqId = this.reqId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(reqId);
        reject(new Error('Request timeout'));
      }, timeoutMs);
      this.pendingRequests.set(reqId, { resolve, reject, timer });
      try {
        this.ws!.send(JSON.stringify({ ...payload, req_id: reqId }));
      } catch (err) {
        clearTimeout(timer);
        this.pendingRequests.delete(reqId);
        reject(err);
      }
    });
  }

  public async subscribeTick(symbol: string, cb: TickListener): Promise<() => void> {
    const clean = symbol.trim();
    if (!clean) return () => {};

    if (!this.tickListeners.has(clean)) {
      this.tickListeners.set(clean, new Set());
    }
    this.tickListeners.get(clean)!.add(cb);
    this.activeSubscriptions.add(clean);

    // If we have a cached tick, invoke immediately
    const cached = this.latestTicks.get(clean);
    if (cached) {
      try { cb(cached); } catch {}
    }

    await this.sendSubscribe(clean).catch(() => {});

    return () => {
      const set = this.tickListeners.get(clean);
      if (set) {
        set.delete(cb);
        if (set.size === 0) {
          this.tickListeners.delete(clean);
          this.activeSubscriptions.delete(clean);
          this.unsubscribe(clean).catch(() => {});
        }
      }
    };
  }

  private async sendSubscribe(symbol: string): Promise<void> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.connect();
      return;
    }
    try {
      const res = await this.send({ ticks: symbol, subscribe: 1 }, 6000);
      if (res?.subscription?.id) {
        this.subscriptionIds.set(symbol, String(res.subscription.id));
      }
    } catch {}
  }

  private async unsubscribe(symbol: string): Promise<void> {
    const subId = this.subscriptionIds.get(symbol);
    this.subscriptionIds.delete(symbol);
    if (subId && this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        await this.send({ forget: subId }, 3000);
      } catch {}
    }
  }

  public close() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopHeartbeat();
    this.activeSubscriptions.clear();
    this.subscriptionIds.clear();
    this.rejectAllPending(new Error('Public socket closed'));

    const current = this.ws;
    this.ws = null;
    this.state = 'DISCONNECTED';

    if (!current) {
      this.emitStatus();
      return;
    }

    if (current.readyState === WebSocket.OPEN) {
      try { current.close(); } catch {}
    } else if (current.readyState === WebSocket.CONNECTING) {
      // Hygiene: track deferred close per WebSocket instance so an immediate connect() never cancels it
      this.pendingCloseSockets.add(current);
    }
    this.emitStatus();
  }
}

// Module-level public market-data singleton
export const publicDerivSocket = new PublicDerivSocketManager();
