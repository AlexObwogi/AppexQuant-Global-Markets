import crypto from 'crypto';
import type {
  DerivWalletRecord,
  DerivWalletTransactionRecord,
  WalletAccountSummary,
} from '../../shared/types.ts';
import {
  DerivApiAuthError,
  ensureValidDerivAccessToken,
  getDerivOAuthConfig,
  getSafeDerivConnection,
  handleDerivTokenExpired,
} from '../deriv/oauth.ts';
import {
  parseDerivExchangeRatePayload,
  parseDerivWalletsPayload,
  parseDerivWalletTransactionsPayload,
} from '../deriv/schemas.ts';
import { invalidateDerivBalanceCache } from '../deriv/balanceCache.ts';
import { store } from '../store/persistence.ts';

export const ALLOWED_WALLET_TYPES = ['main', 'p2p', 'partner', 'payment_agent'] as const;
export type DerivWalletType = (typeof ALLOWED_WALLET_TYPES)[number];

const WALLET_CACHE_TTL_MS = 30_000;

interface CachedWalletsEntry {
  wallets: DerivWalletRecord[];
  fetchedAt: number;
}

interface CachedWalletTxEntry {
  transactions: DerivWalletTransactionRecord[];
  nextCursor: string | null;
  fetchedAt: number;
}

const walletsCache = new Map<string, CachedWalletsEntry>();
const inFlightWallets = new Map<string, Promise<DerivWalletRecord[]>>();
const walletTxCache = new Map<string, CachedWalletTxEntry>();
const inFlightWalletTx = new Map<string, Promise<{ transactions: DerivWalletTransactionRecord[]; nextCursor: string | null }>>();

export function isWalletTransfersEnabled(): boolean {
  return process.env.ENABLE_WALLET_TRANSFERS === 'true';
}

export function getCashierLinks(): {
  depositUrl: string;
  withdrawUrl: string;
  homeUrl: string;
} {
  const sanitizeBase = (raw: string | undefined, fallback: string): string => {
    const val = raw?.trim();
    if (!val) return fallback;
    try {
      const parsed = new URL(val);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return fallback;
      // Strip any query/hash so no tokens or parameters are ever injected
      return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '') || fallback;
    } catch {
      return fallback;
    }
  };

  const homeUrl = 'https://home.deriv.com';
  return {
    depositUrl: sanitizeBase(process.env.VITE_DERIV_DEPOSIT_URL, homeUrl),
    withdrawUrl: sanitizeBase(process.env.VITE_DERIV_WITHDRAW_URL, homeUrl),
    homeUrl,
  };
}

export function getWalletSummaryForUser(userId: string): WalletAccountSummary[] {
  const conn = getSafeDerivConnection(userId);
  const openTrades = store
    .listTrades(userId)
    .filter((t) => t.status === 'OPEN' || t.status === 'UNCERTAIN');

  if (conn.accounts.length === 0) {
    return [];
  }

  return conn.accounts.map((acc) => {
    const reservedBalance = openTrades
      .filter((t) => t.accountLoginId === acc.loginId)
      .reduce((sum, t) => sum + t.stake, 0);

    const availableBalance =
      acc.balance !== null && Number.isFinite(acc.balance)
        ? Math.max(0, Number((acc.balance - reservedBalance).toFixed(6)))
        : null;

    return {
      accountLoginId: acc.loginId,
      accountType: acc.accountType,
      currency: acc.currency,
      availableBalance,
      reservedBalance: Number(reservedBalance.toFixed(6)),
      tradingAccountBalance:
        acc.balance !== null && Number.isFinite(acc.balance)
          ? Number(acc.balance.toFixed(6))
          : null,
    };
  });
}

function assertPaymentScope(userId: string): void {
  const conn = getSafeDerivConnection(userId);
  if (conn.scopes.length > 0 && !conn.scopes.includes('payment')) {
    throw new Error('Deriv authorization is missing the required payment scope. Reconnect Deriv.');
  }
}

export async function fetchDerivWallets(
  userId: string,
  options?: { forceRefresh?: boolean }
): Promise<{ wallets: DerivWalletRecord[]; cached: boolean }> {
  if (!options?.forceRefresh) {
    const cached = walletsCache.get(userId);
    if (cached && Date.now() - cached.fetchedAt < WALLET_CACHE_TTL_MS) {
      return { wallets: cached.wallets, cached: true };
    }
  }

  const pending = inFlightWallets.get(userId);
  if (pending) {
    const wallets = await pending;
    return { wallets, cached: true };
  }

  const flight = (async () => {
    const accessToken = await ensureValidDerivAccessToken(userId);
    assertPaymentScope(userId);
    const cfg = getDerivOAuthConfig();

    const resp = await fetch(`${cfg.apiRootUrl}/wallet/v1/wallets`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    });

    if (resp.status === 401 || resp.status === 403) {
      handleDerivTokenExpired(userId, `Deriv rejected wallet API token (${resp.status}).`);
      throw new DerivApiAuthError(resp.status, 'Deriv authorization expired; reconnect Deriv.');
    }
    if (!resp.ok) {
      throw new Error(`Deriv wallets endpoint returned HTTP ${resp.status}.`);
    }

    const json = (await resp.json()) as unknown;
    const { wallets } = parseDerivWalletsPayload(json);
    walletsCache.set(userId, { wallets, fetchedAt: Date.now() });
    return wallets;
  })();

  inFlightWallets.set(userId, flight);
  try {
    const wallets = await flight;
    return { wallets, cached: false };
  } finally {
    inFlightWallets.delete(userId);
  }
}

export async function fetchDerivWalletTransactions(
  userId: string,
  params: {
    walletType?: string;
    currency?: string;
    startDateTime?: string;
    endDateTime?: string;
    perPage?: number;
    pageCursor?: string;
    forceRefresh?: boolean;
  }
): Promise<{
  transactions: DerivWalletTransactionRecord[];
  nextCursor: string | null;
  cached: boolean;
}> {
  const walletType: DerivWalletType = (ALLOWED_WALLET_TYPES as readonly string[]).includes(
    params.walletType || 'main'
  )
    ? ((params.walletType || 'main') as DerivWalletType)
    : 'main';

  const url = new URL(`${getDerivOAuthConfig().apiRootUrl}/wallet/v1/transactions/${walletType}`);
  if (params.currency?.trim()) {
    url.searchParams.set('transaction_currency', params.currency.trim().toUpperCase());
  }
  if (params.startDateTime?.trim()) {
    url.searchParams.set('start_date_time', params.startDateTime.trim());
  }
  if (params.endDateTime?.trim()) {
    url.searchParams.set('end_date_time', params.endDateTime.trim());
  }
  // Deriv API enforces 100 <= per_page <= 1000 when provided; otherwise omit per_page.
  if (typeof params.perPage === 'number' && Number.isFinite(params.perPage)) {
    const clamped = Math.min(1000, Math.max(100, Math.floor(params.perPage)));
    url.searchParams.set('per_page', String(clamped));
  }
  if (params.pageCursor?.trim()) {
    url.searchParams.set('page_cursor', params.pageCursor.trim());
  }

  const cacheKey = `${userId}::${url.pathname}${url.search}`;
  if (!params.forceRefresh) {
    const cached = walletTxCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < WALLET_CACHE_TTL_MS) {
      return {
        transactions: cached.transactions,
        nextCursor: cached.nextCursor,
        cached: true,
      };
    }
  }

  const pending = inFlightWalletTx.get(cacheKey);
  if (pending) {
    const res = await pending;
    return { ...res, cached: true };
  }

  const flight = (async () => {
    const accessToken = await ensureValidDerivAccessToken(userId);
    assertPaymentScope(userId);

    const resp = await fetch(url.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    });

    if (resp.status === 401 || resp.status === 403) {
      handleDerivTokenExpired(userId, `Deriv rejected wallet transactions token (${resp.status}).`);
      throw new DerivApiAuthError(resp.status, 'Deriv authorization expired; reconnect Deriv.');
    }
    if (!resp.ok) {
      throw new Error(`Deriv wallet transactions returned HTTP ${resp.status}.`);
    }

    const json = (await resp.json()) as unknown;
    const parsed = parseDerivWalletTransactionsPayload(json, walletType);
    walletTxCache.set(cacheKey, { ...parsed, fetchedAt: Date.now() });
    return parsed;
  })();

  inFlightWalletTx.set(cacheKey, flight);
  try {
    const res = await flight;
    return { ...res, cached: false };
  } finally {
    inFlightWalletTx.delete(cacheKey);
  }
}

export function invalidateWalletCacheForUser(userId?: string): void {
  if (!userId) {
    walletsCache.clear();
    walletTxCache.clear();
    return;
  }
  walletsCache.delete(userId);
  for (const key of Array.from(walletTxCache.keys())) {
    if (key.startsWith(`${userId}::`)) {
      walletTxCache.delete(key);
    }
  }
}

function assertTransfersFeatureEnabled(): void {
  if (!isWalletTransfersEnabled()) {
    throw new Error('Own-account wallet transfers are disabled on this deployment.');
  }
}

async function assertOwnAccountOrWalletIds(userId: string, ids: string[]): Promise<void> {
  const conn = getSafeDerivConnection(userId);
  const ownedIds = new Set<string>(conn.accounts.map((a) => a.loginId));
  try {
    const { wallets } = await fetchDerivWallets(userId);
    for (const w of wallets) {
      ownedIds.add(w.walletId);
    }
  } catch {
    // If wallets endpoint unavailable, require match against discovered accounts
  }

  for (const id of ids) {
    if (!ownedIds.has(id)) {
      throw new Error(`Transfer endpoint ID "${id}" does not belong to your authorized Deriv profile.`);
    }
  }
}

export async function fetchDerivExchangeRate(
  userId: string,
  params: { sourceCurrency: string; destinationCurrency: string }
): Promise<{ exchangeRate: string; rateToken: string }> {
  assertTransfersFeatureEnabled();
  const accessToken = await ensureValidDerivAccessToken(userId);
  assertPaymentScope(userId);

  const cfg = getDerivOAuthConfig();
  const url = new URL(`${cfg.apiRootUrl}/wallet/v1/exchange-rate`);
  url.searchParams.set('source_currency', params.sourceCurrency.trim().toUpperCase());
  url.searchParams.set('destination_currency', params.destinationCurrency.trim().toUpperCase());

  const resp = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
  });

  if (resp.status === 401 || resp.status === 403) {
    handleDerivTokenExpired(userId, `Deriv rejected exchange-rate token (${resp.status}).`);
    throw new DerivApiAuthError(resp.status, 'Deriv authorization expired; reconnect Deriv.');
  }
  if (!resp.ok) {
    throw new Error(`Deriv exchange-rate returned HTTP ${resp.status}.`);
  }

  const json = (await resp.json()) as unknown;
  return parseDerivExchangeRatePayload(json);
}

export interface WalletTransferPayload {
  requestId?: string;
  fromAccount: string;
  toAccount: string;
  amount: string | number;
  currency: string;
  destinationCurrency?: string;
  rateToken?: string;
  platformTransfer?: boolean;
}

export async function validateDerivTransfer(
  userId: string,
  payload: WalletTransferPayload
): Promise<{ valid: boolean; data: unknown }> {
  assertTransfersFeatureEnabled();
  const accessToken = await ensureValidDerivAccessToken(userId);
  assertPaymentScope(userId);
  await assertOwnAccountOrWalletIds(userId, [payload.fromAccount, payload.toAccount]);

  const cfg = getDerivOAuthConfig();
  const requestId = payload.requestId || crypto.randomUUID();

  const resp = await fetch(`${cfg.apiRootUrl}/wallet/v1/transfers/validate`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      request_id: requestId,
      from_account: payload.fromAccount,
      to_account: payload.toAccount,
      amount: String(payload.amount),
      currency: payload.currency.trim().toUpperCase(),
    }),
  });

  if (resp.status === 401 || resp.status === 403) {
    handleDerivTokenExpired(userId, `Deriv rejected transfer validate token (${resp.status}).`);
    throw new DerivApiAuthError(resp.status, 'Deriv authorization expired; reconnect Deriv.');
  }
  const body = (await resp.json().catch(() => ({}))) as { data?: unknown; error?: { message?: string } };
  if (!resp.ok) {
    throw new Error(body?.error?.message || `Deriv transfer validation failed (${resp.status}).`);
  }
  return { valid: true, data: body.data ?? body };
}

export async function executeDerivTransfer(
  userId: string,
  payload: WalletTransferPayload
): Promise<{ requestId: string; data: unknown }> {
  assertTransfersFeatureEnabled();
  const accessToken = await ensureValidDerivAccessToken(userId);
  assertPaymentScope(userId);
  await assertOwnAccountOrWalletIds(userId, [payload.fromAccount, payload.toAccount]);

  const cfg = getDerivOAuthConfig();
  const requestId = payload.requestId || crypto.randomUUID();
  const sourceCurr = payload.currency.trim().toUpperCase();
  const destCurr = payload.destinationCurrency?.trim().toUpperCase() || sourceCurr;

  const isExchange = Boolean(payload.rateToken || destCurr !== sourceCurr);
  const path = payload.platformTransfer
    ? '/wallet/v1/transfers/platforms'
    : isExchange
      ? '/wallet/v1/transfers/exchange'
      : '/wallet/v1/transfers';

  const reqBody: Record<string, unknown> = {
    request_id: requestId,
    from_account: payload.fromAccount,
    to_account: payload.toAccount,
    amount: String(payload.amount),
    currency: sourceCurr,
    ...(isExchange && payload.rateToken ? { rate_token: payload.rateToken } : {}),
    ...(isExchange && destCurr !== sourceCurr ? { destination_currency: destCurr } : {}),
  };

  const resp = await fetch(`${cfg.apiRootUrl}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(reqBody),
  });

  if (resp.status === 401 || resp.status === 403) {
    handleDerivTokenExpired(userId, `Deriv rejected transfer token (${resp.status}).`);
    throw new DerivApiAuthError(resp.status, 'Deriv authorization expired; reconnect Deriv.');
  }
  const body = (await resp.json().catch(() => ({}))) as { data?: unknown; error?: { message?: string } };
  if (!resp.ok) {
    throw new Error(body?.error?.message || `Deriv transfer failed (${resp.status}).`);
  }

  invalidateWalletCacheForUser(userId);
  invalidateDerivBalanceCache(userId);

  store.addNotification(
    userId,
    'TRANSFER_UPDATE',
    'Wallet Transfer Submitted',
    `Submitted transfer of ${payload.amount} ${sourceCurr} from ${payload.fromAccount} to ${payload.toAccount}.`
  );
  store.addAuditLog({
    userId,
    actorId: userId,
    action: 'DERIV_WALLET_TRANSFER_EXECUTED',
    resourceType: 'wallet_transfer',
    resourceId: requestId,
    metadata: {
      fromAccount: payload.fromAccount,
      toAccount: payload.toAccount,
      amount: String(payload.amount),
      currency: sourceCurr,
      endpoint: path,
    },
  });

  return { requestId, data: body.data ?? body };
}

export async function exportTransactionsCsv(userId: string, walletType = 'main'): Promise<string> {
  const { transactions } = await fetchDerivWalletTransactions(userId, { walletType });
  const header = ['ID', 'Wallet', 'Date', 'Type', 'Currency', 'Amount', 'Status', 'Reference', 'Description'];
  const sanitizeCell = (raw: unknown): string => {
    const str = String(raw ?? '');
    const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const lines = transactions.map((r) =>
    [
      r.id,
      r.walletType,
      r.createdAt || '',
      r.txType,
      r.currency || '',
      r.amount || '',
      r.status || '',
      r.referenceId || '',
      r.description || '',
    ]
      .map(sanitizeCell)
      .join(',')
  );
  return [header.join(','), ...lines].join('\n');
}
