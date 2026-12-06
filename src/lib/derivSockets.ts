/**
 * QUANTIS — Centralized Deriv Public WebSocket Connection Manager
 *
 * WebSocket Hygiene & Production Rules:
 * - Single module-level singleton outside React components for public market data only.
 * - Authenticated trading/settlement sockets stay strictly server-side.
 * - Strict ref-counted subscriptions per symbol (StrictMode safe, capped at 25 concurrent).
 * - Deduplicates (symbol, epoch) and drops out-of-order ticks.
 * - Gracefully ignores Deriv `AlreadySubscribed` responses.
 * - Pauses subscriptions when tab is hidden > 60s and resumes on visibility restore.
 * - Reconnects with exponential backoff + jitter; heartbeat ping every 28s.
 */

import type { LiveTick, MarketSymbol } from '../shared/types.ts';

const PUBLIC_WS_URL = 'wss://api.derivws.com/trading/v1/options/ws/public';
const PING_INTERVAL_MS = 28_000;
const VISIBILITY_PAUSE_DELAY_MS = 60_000;
export const MAX_CONCURRENT_SUBSCRIPTIONS = 25;

export type SocketState = 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'ERROR';

export interface TickListener {
  (tick: LiveTick): void;
}

export interface StatusListener {
  (status: {
    state: SocketState;
    lastTickAt: number | null;
    latencyMs: number;
    stale: boolean;
    symbolsCount?: number;
    paused?: boolean;
  }): void;
}

interface SubscriptionEntry {
  refCount: number;
  subscriptionId?: string;
}

export class PublicDerivSocketManager {
  private ws: WebSocket | null = null;
  private state: SocketState = 'DISCONNECTED';
  private pendingCloseSockets = new WeakSet<WebSocket>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private visibilityPauseTimer: ReturnType<typeof setTimeout> | null = null;
  private visibilityHooked = false;
  private pausedByVisibility = false;
  private reconnectAttempts = 0;
  private reqId = 1;
  private pendingRequests = new Map<
    number,
    { resolve: (res: any) => void; reject: (err: any) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private subscriptions = new Map<string, SubscriptionEntry>();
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
      paused: this.pausedByVisibility,
    };
  }

  public isStale(): boolean {
    if (!this.lastTickAt) return true;
    return Date.now() - this.lastTickAt > 25_000;
  }

  public getActiveSymbols(): MarketSymbol[] {
    return this.activeSymbols;
  }

  public getActiveSubscriptionCount(): number {
    return this.subscriptions.size;
  }

  public getSubscriptionRefCount(symbol: string): number {
    return this.subscriptions.get(symbol.trim())?.refCount ?? 0;
  }

  public isPausedByVisibility(): boolean {
    return this.pausedByVisibility;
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
      try {
        cb(s);
      } catch {
        // ignore listener errors
      }
    }
  }

  private ensureVisibilityHook() {
    if (this.visibilityHooked || typeof document === 'undefined') return;
    this.visibilityHooked = true;
    document.addEventListener('visibilitychange', () => {
      this.handleVisibilityState(document.visibilityState === 'visible');
    });
  }

  public handleVisibilityState(visible: boolean) {
    if (visible) {
      if (this.visibilityPauseTimer) {
        clearTimeout(this.visibilityPauseTimer);
        this.visibilityPauseTimer = null;
      }
      if (this.pausedByVisibility) {
        this.pausedByVisibility = false;
        this.emitStatus();
        for (const symbol of this.subscriptions.keys()) {
          void this.sendSubscribe(symbol);
        }
      }
      return;
    }

    if (this.visibilityPauseTimer || this.pausedByVisibility) return;
    this.visibilityPauseTimer = setTimeout(() => {
      this.visibilityPauseTimer = null;
      this.pauseSubscriptionsForHiddenTab();
    }, VISIBILITY_PAUSE_DELAY_MS);
  }

  public pauseSubscriptionsForHiddenTab() {
    if (this.pausedByVisibility) return;
    this.pausedByVisibility = true;
    for (const [symbol, entry] of this.subscriptions.entries()) {
      const subId = entry.subscriptionId;
      entry.subscriptionId = undefined;
      if (subId && this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.send({ forget: subId }, 3000).catch(() => {});
      }
      void symbol;
    }
    this.emitStatus();
  }

  public connect(): WebSocket | null {
    if (typeof WebSocket === 'undefined') return null;
    this.ensureVisibilityHook();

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
          try {
            ws.close();
          } catch {}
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

        this.send({ active_symbols: 'brief' })
          .then((res) => {
            if (Array.isArray(res?.active_symbols)) {
              this.activeSymbols = res.active_symbols
                .map((s: any) => {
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
                })
                .filter((s: MarketSymbol) => Boolean(s.symbol));
              this.emitStatus();
            }
          })
          .catch(() => {});

        if (!this.pausedByVisibility) {
          for (const [symbol, entry] of this.subscriptions.entries()) {
            if (entry.refCount > 0) {
              this.sendSubscribe(symbol).catch(() => {});
            }
          }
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
        if (this.ws !== ws) return;

        this.stopHeartbeat();
        for (const entry of this.subscriptions.values()) {
          entry.subscriptionId = undefined;
        }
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

  public ingestMessage(msg: any) {
    this.handleMessage(msg);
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
        const code = String(msg.error.code || '');
        const message = String(msg.error.message || 'Deriv error');
        if (code === 'AlreadySubscribed' || /already subscribed/i.test(message)) {
          p.resolve({ ...msg, alreadySubscribed: true });
        } else {
          p.reject(new Error(message));
        }
      } else {
        p.resolve(msg);
      }
    }

    if (msg.msg_type === 'tick' && msg.tick) {
      const t = msg.tick;
      const symbol = typeof t.symbol === 'string' ? t.symbol.trim() : '';
      const quote = Number(t.quote);
      const epoch = Number(t.epoch);
      if (!symbol || !Number.isFinite(quote) || !Number.isFinite(epoch)) return;

      const subId = msg.subscription?.id || t.id;
      const activeEntry = this.subscriptions.get(symbol);
      if (!activeEntry || activeEntry.refCount <= 0) {
        if (subId && this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.send({ forget: String(subId) }, 3000).catch(() => {});
        }
        return;
      }

      if (subId) {
        activeEntry.subscriptionId = String(subId);
      }

      const prev = this.latestTicks.get(symbol);
      if (prev) {
        if (epoch < prev.epoch) {
          return;
        }
        if (epoch === prev.epoch && quote === prev.quote) {
          return;
        }
      }

      const prevQuote = prev?.quote ?? quote;
      const changePct = prevQuote > 0 ? ((quote - prevQuote) / prevQuote) * 100 : 0;
      const now = Date.now();
      const liveTick: LiveTick = {
        symbol,
        quote,
        bid: typeof t.bid === 'number' ? t.bid : undefined,
        ask: typeof t.ask === 'number' ? t.ask : undefined,
        epoch,
        changePct,
        prevQuote,
        receivedAt: now,
      };

      this.lastTickAt = now;
      this.latestTicks.set(symbol, liveTick);

      const listeners = this.tickListeners.get(symbol);
      if (listeners) {
        for (const cb of listeners) {
          try {
            cb(liveTick);
          } catch {}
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

    let listeners = this.tickListeners.get(clean);
    if (!listeners) {
      listeners = new Set();
      this.tickListeners.set(clean, listeners);
    }
    listeners.add(cb);

    let entry = this.subscriptions.get(clean);
    const isNewSymbol = !entry;
    if (!entry) {
      if (this.subscriptions.size >= MAX_CONCURRENT_SUBSCRIPTIONS) {
        const oldestSymbol = this.subscriptions.keys().next().value;
        if (oldestSymbol) {
          const oldEntry = this.subscriptions.get(oldestSymbol);
          this.subscriptions.delete(oldestSymbol);
          this.tickListeners.delete(oldestSymbol);
          if (oldEntry?.subscriptionId) {
            void this.forgetSubscriptionId(oldEntry.subscriptionId);
          }
        }
      }
      entry = { refCount: 0 };
      this.subscriptions.set(clean, entry);
    }
    entry.refCount += 1;

    const cached = this.latestTicks.get(clean);
    if (cached) {
      try {
        cb(cached);
      } catch {}
    }

    if (isNewSymbol && !this.pausedByVisibility) {
      await this.sendSubscribe(clean).catch(() => {});
    }

    let released = false;
    return () => {
      if (released) return;
      released = true;

      const set = this.tickListeners.get(clean);
      if (set) {
        set.delete(cb);
        if (set.size === 0) {
          this.tickListeners.delete(clean);
        }
      }

      const current = this.subscriptions.get(clean);
      if (current) {
        current.refCount = Math.max(0, current.refCount - 1);
        if (current.refCount === 0) {
          const subId = current.subscriptionId;
          this.subscriptions.delete(clean);
          if (subId) {
            void this.forgetSubscriptionId(subId);
          }
        }
      }
    };
  }

  private async sendSubscribe(symbol: string): Promise<void> {
    const entry = this.subscriptions.get(symbol);
    if (!entry || entry.refCount <= 0 || this.pausedByVisibility) return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.connect();
      return;
    }
    try {
      const res = await this.send({ ticks: symbol, subscribe: 1 }, 6000);
      const subId = res?.subscription?.id ? String(res.subscription.id) : undefined;
      const latestEntry = this.subscriptions.get(symbol);
      if (!latestEntry || latestEntry.refCount <= 0) {
        if (subId) {
          await this.forgetSubscriptionId(subId);
        }
        return;
      }
      if (subId) {
        latestEntry.subscriptionId = subId;
      }
    } catch {
      // Transient failures handled on reconnect
    }
  }

  private async forgetSubscriptionId(subId: string): Promise<void> {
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
    if (this.visibilityPauseTimer) {
      clearTimeout(this.visibilityPauseTimer);
      this.visibilityPauseTimer = null;
    }
    this.stopHeartbeat();
    this.subscriptions.clear();
    this.tickListeners.clear();
    this.pausedByVisibility = false;
    this.rejectAllPending(new Error('Public socket closed'));

    const current = this.ws;
    this.ws = null;
    this.state = 'DISCONNECTED';

    if (!current) {
      this.emitStatus();
      return;
    }

    if (current.readyState === WebSocket.OPEN) {
      try {
        current.close();
      } catch {}
    } else if (current.readyState === WebSocket.CONNECTING) {
      this.pendingCloseSockets.add(current);
    }
    this.emitStatus();
  }
}

export const publicDerivSocket = new PublicDerivSocketManager();
