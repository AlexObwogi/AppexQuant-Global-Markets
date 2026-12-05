import type { DerivAccountInfo } from '../../shared/types.ts';

export interface CachedDerivBalancePayload {
  balance: number;
  currency: string;
  activeLoginId: string;
  accountType: 'demo' | 'real';
  accounts: DerivAccountInfo[];
  lastSyncedAt: string;
  fetchedAt: number;
}

const BALANCE_CACHE_TTL_MS = 5_000;
const balanceCache = new Map<string, CachedDerivBalancePayload>();

export function getCachedDerivBalance(userId: string): CachedDerivBalancePayload | null {
  const entry = balanceCache.get(userId);
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt >= BALANCE_CACHE_TTL_MS) {
    balanceCache.delete(userId);
    return null;
  }
  return entry;
}

export function setCachedDerivBalance(userId: string, payload: Omit<CachedDerivBalancePayload, 'fetchedAt'>): CachedDerivBalancePayload {
  const entry: CachedDerivBalancePayload = { ...payload, fetchedAt: Date.now() };
  balanceCache.set(userId, entry);
  return entry;
}

export function invalidateDerivBalanceCache(userId?: string): void {
  if (userId) {
    balanceCache.delete(userId);
  } else {
    balanceCache.clear();
  }
}
