/**
 * QUANTIS — Centralized Deriv WebSocket Managers
 *
 * 1. PublicDerivSocketManager:
 *    - Unauthenticated public market data only (wss://api.derivws.com/trading/v1/options/ws/public).
 *    - Uses { active_symbols: 'brief', product_type: 'basic' } and tracks is_trading_suspended.
 *    - Ref-counted ticks and ticks_history (style: 'ticks', count <= 1000, subscribe: 1) streams.
 *    - Open-market 15s stale watchdog + heartbeat ping.
 *
 * 2. AccountBalanceSocketManager:
 *    - Browser-session live balance subscription & Browser-OTP bot execution helper.
 *    - Mints single-use OTP WebSocket URL strictly via authenticated backend POST /api/deriv/accounts/:accountId/otp.
 *    - Generation counter cancels stale in-flight switches on rapid account switching.
 *    - Subscribes { balance: 1, subscribe: 1 }, sends { ping: 1 } heartbeat, and requests a fresh OTP on reconnect.
 */

import type { LiveTick, MarketSymbol, QuantisContractType } from '../shared/types.ts';
import { apiFetch } from './api.ts';

const PUBLIC_WS_URL = 'wss://api.derivws.com/trading/v1/options/ws/public';
const PING_INTERVAL_MS = 25_000;
const STALE_TICK_THRESHOLD_MS = 15_000;
const VISIBILITY_PAUSE_DELAY_MS = 60_000;
export const MAX_CONCURRENT_SUBSCRIPTIONS = 25;

export type SocketState = 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'ERROR';
export type BalanceFeedStatus = 'Live' | 'Connecting' | 'Reconnecting' | 'Stale' | 'Disconnected';

export interface TickHistoryPoint {
  quote: number;
  epoch: number;
}

export interface TickListener {
  (tick: LiveTick): void;
}

export interface TickHistoryListener {
  (history: TickHistoryPoint[]): void;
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
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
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
  private tickHistories = new Map<string, TickHistoryPoint[]>();
  private historyListeners = new Map<string, Set<TickHistoryListener>>();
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
    return Date.now() - this.lastTickAt > STALE_TICK_THRESHOLD_MS;
  }

  public isSymbolStale(symbol: string, maxAgeMs = STALE_TICK_THRESHOLD_MS): boolean {
    const symMeta = this.activeSymbols.find((s) => s.symbol === symbol);
    if (symMeta && !symMeta.exchangeIsOpen) return false;
    const latest = this.latestTicks.get(symbol);
    if (!latest) return true;
    return Date.now() - latest.receivedAt > maxAgeMs;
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

  public getTickHistory(symbol: string): TickHistoryPoint[] {
    return this.tickHistories.get(symbol) || [];
  }

  public resetLocalTickSession(symbol: string): void {
    const clean = symbol.trim();
    if (!clean) return;
    const latest = this.latestTicks.get(clean);
    const seed = latest ? [{ quote: latest.quote, epoch: latest.epoch }] : [];
    this.tickHistories.set(clean, seed);
    this.emitHistory(clean);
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

  private emitHistory(symbol: string) {
    const list = this.tickHistories.get(symbol) || [];
    const listeners = this.historyListeners.get(symbol);
    if (!listeners) return;
    const snapshot = [...list];
    for (const cb of listeners) {
      try {
        cb(snapshot);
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
    for (const [, entry] of this.subscriptions.entries()) {
      const subId = entry.subscriptionId;
      entry.subscriptionId = undefined;
      if (subId && this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.send({ forget: subId }, 3000).catch(() => {});
      }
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

        this.send({ active_symbols: 'brief', product_type: 'basic' })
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
                    isTradingSuspended: Boolean(s.is_trading_suspended),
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

    if (msg.msg_type === 'history' && msg.history && msg.echo_req?.ticks_history) {
      const symbol = String(msg.echo_req.ticks_history).trim();
      const prices = Array.isArray(msg.history.prices) ? msg.history.prices : [];
      const times = Array.isArray(msg.history.times) ? msg.history.times : [];
      const pts: TickHistoryPoint[] = [];
      for (let i = 0; i < Math.min(prices.length, times.length); i++) {
        const q = Number(prices[i]);
        const ep = Number(times[i]);
        if (Number.isFinite(q) && Number.isFinite(ep)) {
          pts.push({ quote: q, epoch: ep });
        }
      }
      if (pts.length > 0 && symbol) {
        const sliced = pts.slice(-1000);
        this.tickHistories.set(symbol, sliced);
        const last = sliced[sliced.length - 1];
        const prev = sliced.length > 1 ? sliced[sliced.length - 2] : last;
        const now = Date.now();
        this.lastTickAt = now;
        this.latestTicks.set(symbol, {
          symbol,
          quote: last.quote,
          epoch: last.epoch,
          changePct: prev.quote > 0 ? ((last.quote - prev.quote) / prev.quote) * 100 : 0,
          prevQuote: prev.quote,
          receivedAt: now,
        });
        this.emitHistory(symbol);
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

      const historyBuf = this.tickHistories.get(symbol) || [];
      const nextBuf = [...historyBuf, { quote, epoch }].slice(-1000);
      this.tickHistories.set(symbol, nextBuf);
      this.emitHistory(symbol);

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

    this.watchdogTimer = setInterval(() => {
      this.emitStatus();
    }, 5_000);
  }

  private stopHeartbeat() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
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

  public async subscribeTickHistory(
    symbol: string,
    count: number,
    cb: TickHistoryListener
  ): Promise<() => void> {
    const clean = symbol.trim();
    if (!clean) return () => {};

    let listeners = this.historyListeners.get(clean);
    if (!listeners) {
      listeners = new Set();
      this.historyListeners.set(clean, listeners);
    }
    listeners.add(cb);

    const existingBuf = this.tickHistories.get(clean);
    if (existingBuf && existingBuf.length > 0) {
      try {
        cb([...existingBuf]);
      } catch {}
    }

    const baseUnsub = await this.subscribeTick(clean, () => {});
    const safeCount = Math.min(1000, Math.max(100, Math.floor(count)));
    if ((!existingBuf || existingBuf.length < safeCount) && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.send(
        {
          ticks_history: clean,
          end: 'latest',
          style: 'ticks',
          count: safeCount,
          subscribe: 1,
        },
        8000
      )
        .then((res) => {
          if (res?.subscription?.id) {
            const entry = this.subscriptions.get(clean);
            if (entry) entry.subscriptionId = String(res.subscription.id);
          }
          if (res?.history?.prices && res?.history?.times) {
            this.handleMessage({ msg_type: 'history', history: res.history, echo_req: { ticks_history: clean } });
          }
        })
        .catch(() => {});
    }

    return () => {
      const set = this.historyListeners.get(clean);
      if (set) {
        set.delete(cb);
        if (set.size === 0) this.historyListeners.delete(clean);
      }
      baseUnsub();
    };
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
      const hasHistoryConsumer = this.historyListeners.has(symbol);
      const res = hasHistoryConsumer
        ? await this.send(
            { ticks_history: symbol, end: 'latest', style: 'ticks', count: 1000, subscribe: 1 },
            7000
          )
        : await this.send({ ticks: symbol, subscribe: 1 }, 6000);
      if (res?.history?.prices && res?.history?.times) {
        this.handleMessage({ msg_type: 'history', history: res.history, echo_req: { ticks_history: symbol } });
      }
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
    this.historyListeners.clear();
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

export interface AccountBalanceState {
  accountId: string | null;
  balance: number | null;
  currency: string | null;
  status: BalanceFeedStatus;
  balanceAsOf: string | null;
  lastError: string | null;
  generation: number;
}

export interface BalanceSocketDeps {
  fetchOtpUrl?: (accountId: string) => Promise<{ wsUrl: string; currency?: string | null }>;
  createWebSocket?: (url: string) => WebSocket;
}

export class AccountBalanceSocketManager {
  private ws: WebSocket | null = null;
  private generation = 0;
  private accountId: string | null = null;
  private balance: number | null = null;
  private currency: string | null = null;
  private status: BalanceFeedStatus = 'Disconnected';
  private balanceAsOf: string | null = null;
  private lastError: string | null = null;
  private lastMessageAt = 0;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private staleTimer: ReturnType<typeof setInterval> | null = null;
  private intentionalClose = false;
  private listeners = new Set<(state: AccountBalanceState) => void>();
  private deps: BalanceSocketDeps;

  constructor(deps: BalanceSocketDeps = {}) {
    this.deps = deps;
  }

  public getState(): AccountBalanceState {
    return {
      accountId: this.accountId,
      balance: this.balance,
      currency: this.currency,
      status: this.status,
      balanceAsOf: this.balanceAsOf,
      lastError: this.lastError,
      generation: this.generation,
    };
  }

  public subscribe(cb: (state: AccountBalanceState) => void): () => void {
    this.listeners.add(cb);
    cb(this.getState());
    return () => this.listeners.delete(cb);
  }

  private emit() {
    const snapshot = this.getState();
    for (const cb of this.listeners) {
      try {
        cb(snapshot);
      } catch {}
    }
  }

  public async connectAccount(accountId: string): Promise<void> {
    const clean = accountId.trim();
    if (!clean) {
      this.disconnect();
      return;
    }

    const myGen = ++this.generation;
    this.intentionalClose = false;
    this.clearTimers();
    this.teardownSocket();

    this.accountId = clean;
    this.status = this.reconnectAttempts > 0 ? 'Reconnecting' : 'Connecting';
    this.lastError = null;
    this.emit();

    if (typeof WebSocket === 'undefined' && !this.deps.createWebSocket) {
      return;
    }

    try {
      const otpRes = this.deps.fetchOtpUrl
        ? await this.deps.fetchOtpUrl(clean)
        : await apiFetch<{ wsUrl: string; currency?: string | null }>(
            `/api/deriv/accounts/${encodeURIComponent(clean)}/otp`,
            { method: 'POST', body: JSON.stringify({}) }
          );

      // Generation check: abort if caller switched accounts or disconnected mid-flight
      if (myGen !== this.generation || this.intentionalClose) {
        return;
      }

      if (!otpRes?.wsUrl) {
        throw new Error('OTP WebSocket URL unavailable.');
      }

      const socket = this.deps.createWebSocket
        ? this.deps.createWebSocket(otpRes.wsUrl)
        : new WebSocket(otpRes.wsUrl);
      this.ws = socket;

      socket.onopen = () => {
        if (myGen !== this.generation || this.ws !== socket) {
          try {
            socket.close();
          } catch {}
          return;
        }
        this.reconnectAttempts = 0;
        this.lastMessageAt = Date.now();
        this.startTimers(myGen, socket);
        try {
          socket.send(JSON.stringify({ balance: 1, subscribe: 1, req_id: 1 }));
        } catch {}
      };

      socket.onmessage = (event) => {
        if (myGen !== this.generation || this.ws !== socket) return;
        this.lastMessageAt = Date.now();
        try {
          const msg = JSON.parse(String(event.data)) as {
            error?: { message?: string };
            balance?: { balance?: number | string; currency?: string; loginid?: string };
            msg_type?: string;
          };
          if (msg.error) {
            this.lastError = msg.error.message || 'Balance stream error.';
            this.emit();
            return;
          }
          if (msg.balance && typeof msg.balance.balance !== 'undefined') {
            const rawLoginId = msg.balance.loginid ? String(msg.balance.loginid).trim() : clean;
            if (rawLoginId && rawLoginId !== this.accountId) {
              return;
            }
            const val = Number(msg.balance.balance);
            if (Number.isFinite(val)) {
              this.balance = val;
              if (msg.balance.currency) {
                this.currency = String(msg.balance.currency).toUpperCase();
              }
              this.balanceAsOf = new Date().toISOString();
              this.status = 'Live';
              this.lastError = null;
              this.emit();
            }
          } else if (msg.msg_type === 'ping') {
            if (this.status === 'Stale') {
              this.status = 'Live';
              this.emit();
            }
          }
        } catch {}
      };

      socket.onerror = () => {
        if (myGen !== this.generation || this.ws !== socket) return;
        this.lastError = 'Balance WebSocket connection interrupted.';
        this.emit();
      };

      socket.onclose = () => {
        if (myGen !== this.generation || this.ws !== socket) return;
        this.clearTimers();
        this.ws = null;
        if (!this.intentionalClose && this.accountId === clean) {
          this.scheduleReconnect(clean, myGen);
        } else {
          this.status = 'Disconnected';
          this.emit();
        }
      };
    } catch (err: unknown) {
      if (myGen !== this.generation || this.intentionalClose) return;
      this.lastError = err instanceof Error ? err.message : 'Unable to connect balance socket.';
      const isAuthFailure = /reauthorization|401|403/i.test(this.lastError);
      if (isAuthFailure) {
        this.status = 'Disconnected';
        this.emit();
      } else {
        this.scheduleReconnect(clean, myGen);
      }
    }
  }

  private scheduleReconnect(accountId: string, myGen: number) {
    if (this.reconnectTimer || myGen !== this.generation || this.intentionalClose) return;
    const baseMs = Math.min(30_000, 1200 * Math.pow(2, Math.min(this.reconnectAttempts, 4)));
    this.reconnectAttempts += 1;
    this.status = 'Reconnecting';
    this.emit();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (myGen === this.generation && !this.intentionalClose) {
        void this.connectAccount(accountId);
      }
    }, baseMs);
  }

  private startTimers(myGen: number, socket: WebSocket) {
    this.pingTimer = setInterval(() => {
      if (myGen !== this.generation || this.ws !== socket || socket.readyState !== WebSocket.OPEN) return;
      try {
        socket.send(JSON.stringify({ ping: 1 }));
      } catch {}
    }, PING_INTERVAL_MS);

    this.staleTimer = setInterval(() => {
      if (myGen !== this.generation || this.ws !== socket) return;
      if (this.lastMessageAt > 0 && Date.now() - this.lastMessageAt > 65_000 && this.status === 'Live') {
        this.status = 'Stale';
        this.emit();
      }
    }, 5_000);
  }

  private clearTimers() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.staleTimer) {
      clearInterval(this.staleTimer);
      this.staleTimer = null;
    }
  }

  private teardownSocket() {
    if (this.ws) {
      const sock = this.ws;
      this.ws = null;
      try {
        sock.onopen = null;
        sock.onmessage = null;
        sock.onerror = null;
        sock.onclose = null;
        sock.close();
      } catch {}
    }
  }

  public disconnect() {
    this.generation += 1;
    this.intentionalClose = true;
    this.accountId = null;
    this.reconnectAttempts = 0;
    this.status = 'Disconnected';
    this.clearTimers();
    this.teardownSocket();
    this.emit();
  }
}

export const accountBalanceSocket = new AccountBalanceSocketManager();

export interface BrowserOtpBuyResult {
  contractId: string;
  transactionRef: string;
  buyPrice: number;
  payout: number;
  entrySpot?: number;
  settledStatus?: 'OPEN' | 'WON' | 'LOST' | 'SOLD';
  exitSpot?: number;
  profit?: number;
}

/**
 * Browser-Session OTP Execution helper for User-Driven Browser Bots.
 * Requests a single-use OTP URL via server POST /api/deriv/accounts/:accountId/otp
 * (after server preflight gate), executes proposal + buy, and optionally waits up to 12s
 * for rapid tick-contract settlement before returning.
 */
export async function executeOtpBrowserBotTrade(params: {
  accountId: string;
  symbol: string;
  contractType: QuantisContractType;
  stake: number;
  duration: number;
  durationUnit: 't' | 's' | 'm';
  currency: string;
  barrier?: string;
  waitForSettlementMs?: number;
}): Promise<BrowserOtpBuyResult> {
  const { wsUrl } = await apiFetch<{ wsUrl: string }>(
    `/api/deriv/accounts/${encodeURIComponent(params.accountId)}/otp`,
    { method: 'POST', body: JSON.stringify({}) }
  );

  const proposalPayload: Record<string, unknown> = {
    proposal: 1,
    amount: params.stake,
    basis: 'stake',
    contract_type: params.contractType,
    currency: params.currency,
    duration: params.duration,
    duration_unit: params.durationUnit,
    underlying_symbol: params.symbol,
    ...(params.barrier !== undefined ? { barrier: params.barrier } : {}),
    req_id: 10,
  };

  return new Promise<BrowserOtpBuyResult>((resolve, reject) => {
    const sock = new WebSocket(wsUrl);
    let bought = false;
    let buyResult: BrowserOtpBuyResult | null = null;
    let settled = false;

    const finishResolve = (res: BrowserOtpBuyResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(overallTimer);
      try {
        sock.close();
      } catch {}
      resolve(res);
    };

    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(overallTimer);
      try {
        sock.close();
      } catch {}
      reject(err);
    };

    const overallTimer = setTimeout(() => {
      if (bought && buyResult) {
        finishResolve(buyResult);
      } else {
        finishReject(new Error('Order confirmation timed out after 15s (uncertain — check your Deriv statement).'));
      }
    }, Math.max(15_000, params.waitForSettlementMs || 15_000));

    sock.onopen = () => {
      sock.send(JSON.stringify(proposalPayload));
    };

    sock.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as any;
        if (msg.error) {
          finishReject(new Error(msg.error.message || 'Deriv rejected bot order.'));
          return;
        }
        if (msg.proposal?.id && !bought) {
          const askPrice = Number(msg.proposal.ask_price);
          if (!Number.isFinite(askPrice) || askPrice <= 0 || askPrice > params.stake * 1.1) {
            finishReject(new Error('Proposal ask price exceeded slippage limit.'));
            return;
          }
          sock.send(JSON.stringify({ buy: msg.proposal.id, price: askPrice, req_id: 11 }));
          return;
        }
        if (msg.buy && !bought) {
          bought = true;
          if (!msg.buy.contract_id) {
            finishReject(new Error('Deriv buy response missing contract_id.'));
            return;
          }
          buyResult = {
            contractId: String(msg.buy.contract_id),
            transactionRef: String(msg.buy.transaction_id || ''),
            buyPrice: Number(msg.buy.buy_price ?? params.stake),
            payout: Number(msg.buy.payout ?? 0),
            entrySpot: msg.buy.spot !== undefined ? Number(msg.buy.spot) : undefined,
            settledStatus: 'OPEN',
          };
          if (params.waitForSettlementMs && params.waitForSettlementMs > 0) {
            sock.send(
              JSON.stringify({
                proposal_open_contract: 1,
                contract_id: Number(msg.buy.contract_id) || msg.buy.contract_id,
                subscribe: 1,
                req_id: 12,
              })
            );
          } else {
            finishResolve(buyResult);
          }
          return;
        }
        if (msg.proposal_open_contract && buyResult) {
          const poc = msg.proposal_open_contract;
          const isSold = poc.is_sold === 1 || poc.is_sold === true || poc.status === 'won' || poc.status === 'lost';
          if (isSold) {
            const status =
              poc.status === 'won'
                ? 'WON'
                : poc.status === 'lost'
                  ? 'LOST'
                  : 'SOLD';
            const rawExit = poc.exit_spot ?? poc.exit_tick;
            finishResolve({
              ...buyResult,
              payout: poc.sell_price !== undefined ? Number(poc.sell_price) : buyResult.payout,
              profit: poc.profit !== undefined ? Number(poc.profit) : 0,
              exitSpot: rawExit !== undefined && rawExit !== null ? Number(rawExit) : undefined,
              settledStatus: status,
            });
          }
        }
      } catch (err) {
        finishReject(err instanceof Error ? err : new Error('Malformed Deriv response.'));
      }
    };

    sock.onerror = () => {
      if (bought && buyResult) finishResolve(buyResult);
      else finishReject(new Error('Bot OTP socket error before buy confirmation (uncertain — check your Deriv statement).'));
    };

    sock.onclose = () => {
      if (!settled) {
        if (bought && buyResult) finishResolve(buyResult);
        else finishReject(new Error('Bot OTP socket closed unexpectedly.'));
      }
    };
  });
}
