import type { DerivAccountInfo } from '../../shared/types.ts';

export interface CachedDerivBalancePayload {
  balance: number | null;
  currency: string | null;
  activeLoginId: string;
  accountType: 'demo' | 'real' | null;
  accounts: DerivAccountInfo[];
  lastSyncedAt: string;
  fetchedAt: number;
}

export const BALANCE_CACHE_TTL_MS = 10_000;
const balanceCache = new Map<string, CachedDerivBalancePayload>();
const inFlightBalanceFetches = new Map<string, Promise<CachedDerivBalancePayload>>();

export function getCachedDerivBalance(userId: string): CachedDerivBalancePayload | null {
  const entry = balanceCache.get(userId);
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt >= BALANCE_CACHE_TTL_MS) {
    balanceCache.delete(userId);
    return null;
  }
  return entry;
}

export function setCachedDerivBalance(
  userId: string,
  payload: Omit<CachedDerivBalancePayload, 'fetchedAt'>
): CachedDerivBalancePayload {
  const entry: CachedDerivBalancePayload = { ...payload, fetchedAt: Date.now() };
  balanceCache.set(userId, entry);
  return entry;
}

export async function getOrFetchDerivBalance(
  userId: string,
  fetcher: () => Promise<Omit<CachedDerivBalancePayload, 'fetchedAt'>>
): Promise<{ payload: CachedDerivBalancePayload; cached: boolean }> {
  const cached = getCachedDerivBalance(userId);
  if (cached) {
    return { payload: cached, cached: true };
  }

  const existingFlight = inFlightBalanceFetches.get(userId);
  if (existingFlight) {
    const payload = await existingFlight;
    return { payload, cached: true };
  }

  const flight = (async () => {
    const fresh = await fetcher();
    return setCachedDerivBalance(userId, fresh);
  })();

  inFlightBalanceFetches.set(userId, flight);
  try {
    const payload = await flight;
    return { payload, cached: false };
  } finally {
    inFlightBalanceFetches.delete(userId);
  }
}

export function invalidateDerivBalanceCache(userId?: string): void {
  if (userId) {
    balanceCache.delete(userId);
    inFlightBalanceFetches.delete(userId);
  } else {
    balanceCache.clear();
    inFlightBalanceFetches.clear();
  }
}
