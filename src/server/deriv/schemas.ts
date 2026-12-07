import { z } from 'zod';
import { logger } from '../services/logger.ts';
import type {
  DerivAccountInfo,
  DerivWalletBalanceEntry,
  DerivWalletRecord,
  DerivWalletTransactionRecord,
} from '../../shared/types.ts';

export interface SchemaMismatchEntry {
  endpoint: string;
  path: string;
  count: number;
  lastSeenAt: string;
}

const schemaMismatchCounts = new Map<string, SchemaMismatchEntry>();

export function recordSchemaMismatch(endpoint: string, path: string): void {
  const cleanPath = path || 'root';
  const key = `${endpoint}::${cleanPath}`;
  const existing = schemaMismatchCounts.get(key);
  const now = new Date().toISOString();
  if (existing) {
    existing.count += 1;
    existing.lastSeenAt = now;
  } else {
    schemaMismatchCounts.set(key, {
      endpoint,
      path: cleanPath,
      count: 1,
      lastSeenAt: now,
    });
  }
  logger.warn('Deriv API response schema mismatch detected', {
    endpoint,
    schemaPath: cleanPath,
  });
}

export function getSchemaMismatchDiagnostics(): {
  totalMismatches: number;
  entries: SchemaMismatchEntry[];
} {
  const entries = Array.from(schemaMismatchCounts.values()).sort((a, b) => b.count - a.count);
  const totalMismatches = entries.reduce((sum, e) => sum + e.count, 0);
  return { totalMismatches, entries };
}

export function resetSchemaMismatchDiagnosticsForTests(): void {
  schemaMismatchCounts.clear();
}

export class DerivSchemaValidationError extends Error {
  public readonly endpoint: string;
  public readonly mismatchPaths: string[];

  constructor(endpoint: string, mismatchPaths: string[], message: string) {
    super(message);
    this.name = 'DerivSchemaValidationError';
    this.endpoint = endpoint;
    this.mismatchPaths = mismatchPaths;
  }
}

const StrictAccountItemSchema = z.object({
  account_id: z.string().min(1),
  account_type: z.enum(['demo', 'real']),
  currency: z.string().min(1).optional(),
  balance: z.number().finite().optional(),
  group: z.string().nullable().optional(),
  status: z.string().nullable().optional(),
});

const LooseAccountItemSchema = z.object({
  account_id: z.unknown().optional(),
  loginid: z.unknown().optional(),
  account_type: z.unknown().optional(),
  currency: z.unknown().optional(),
  balance: z.unknown().optional(),
  group: z.unknown().optional(),
  status: z.unknown().optional(),
});

export const DerivOptionsAccountsEnvelopeSchema = z.object({
  data: z.union([z.array(LooseAccountItemSchema), LooseAccountItemSchema]),
  meta: z.record(z.string(), z.unknown()).optional(),
});

export function parseDerivOptionsAccountsPayload(
  payload: unknown,
  existingActiveLoginId?: string | null
): {
  accounts: DerivAccountInfo[];
  mismatchPaths: string[];
} {
  const endpoint = 'GET /trading/v1/options/accounts';
  const mismatchPaths: string[] = [];
  const syncedAt = new Date().toISOString();

  const envelope = DerivOptionsAccountsEnvelopeSchema.safeParse(payload);
  if (!envelope.success) {
    for (const issue of envelope.error.issues) {
      const p = issue.path.join('.') || 'data';
      mismatchPaths.push(p);
      recordSchemaMismatch(endpoint, p);
    }
    return { accounts: [], mismatchPaths };
  }

  const rawItems = Array.isArray(envelope.data.data)
    ? envelope.data.data
    : [envelope.data.data];

  const parsedAccounts: DerivAccountInfo[] = [];
  rawItems.forEach((rawItem, idx) => {
    const strict = StrictAccountItemSchema.safeParse(rawItem);
    if (!strict.success) {
      for (const issue of strict.error.issues) {
        const p = `data[${idx}].${issue.path.join('.')}`;
        mismatchPaths.push(p);
        recordSchemaMismatch(endpoint, p);
      }
    }

    const loginId =
      typeof rawItem.account_id === 'string' && rawItem.account_id.trim()
        ? rawItem.account_id.trim()
        : '';

    if (!loginId) {
      return;
    }

    if (rawItem.account_type !== 'demo' && rawItem.account_type !== 'real') {
      const p = `data[${idx}].account_type`;
      if (!mismatchPaths.includes(p)) mismatchPaths.push(p);
      recordSchemaMismatch(endpoint, p);
      throw new DerivSchemaValidationError(
        endpoint,
        mismatchPaths,
        `Rejected Deriv account ${loginId}: invalid account_type "${String(rawItem.account_type)}". Expected "demo" or "real".`
      );
    }
    const accountType: 'demo' | 'real' = rawItem.account_type;

    const currency: string | null =
      typeof rawItem.currency === 'string' && rawItem.currency.trim().length > 0
        ? rawItem.currency.trim().toUpperCase()
        : null;

    const balance: number | null =
      typeof rawItem.balance === 'number' && Number.isFinite(rawItem.balance)
        ? rawItem.balance
        : null;

    const landingCompany: string | null =
      typeof rawItem.group === 'string' && rawItem.group.trim().length > 0
        ? rawItem.group.trim()
        : null;

    let status: DerivAccountInfo['status'] = null;
    if (typeof rawItem.status === 'string') {
      const upper = rawItem.status.trim().toUpperCase();
      if (upper === 'ACTIVE' || upper === 'DISABLED' || upper === 'INACTIVE') {
        status = upper;
      } else {
        recordSchemaMismatch(endpoint, `data[${idx}].status`);
        mismatchPaths.push(`data[${idx}].status`);
      }
    }

    parsedAccounts.push({
      loginId,
      accountType,
      currency,
      balance,
      landingCompany,
      status,
      isActive: existingActiveLoginId ? existingActiveLoginId === loginId : false,
      lastSyncedAt: syncedAt,
    });
  });

  if (parsedAccounts.length > 0 && !parsedAccounts.some((a) => a.isActive)) {
    const firstActiveReal = parsedAccounts.find(
      (a) => a.accountType === 'real' && a.status === 'ACTIVE'
    );
    const firstReal = parsedAccounts.find((a) => a.accountType === 'real');
    const firstActiveDemo = parsedAccounts.find(
      (a) => a.accountType === 'demo' && a.status === 'ACTIVE'
    );
    const chosen = firstActiveReal || firstReal || firstActiveDemo || parsedAccounts[0];
    if (chosen) chosen.isActive = true;
  }

  return { accounts: parsedAccounts, mismatchPaths };
}

const NicknameResponseSchema = z.object({
  data: z.object({
    external_reference_id: z.string().optional(),
    nickname: z.string().nullable().optional(),
  }),
});

export function parseDerivNicknamePayload(payload: unknown): {
  nickname: string | null;
  externalReferenceId: string | null;
} {
  const endpoint = 'GET /account/v1/nickname';
  const parsed = NicknameResponseSchema.safeParse(payload);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      recordSchemaMismatch(endpoint, issue.path.join('.') || 'data');
    }
    return { nickname: null, externalReferenceId: null };
  }
  const nick = parsed.data.data.nickname?.trim();
  const ext = parsed.data.data.external_reference_id?.trim();
  return {
    nickname: nick && nick.length > 0 ? nick : null,
    externalReferenceId: ext && ext.length > 0 ? ext : null,
  };
}

const WalletBalanceEntrySchema = z.object({
  balance: z.string().optional(),
  input: z.string().optional(),
  output: z.string().optional(),
});

const LooseWalletSchema = z.object({
  wallet_id: z.string().min(1),
  type: z.string().min(1),
  balances: z.record(z.string(), z.unknown()).optional(),
  total_balance: z.union([z.string(), z.number()]).nullable().optional(),
});

const WalletsEnvelopeSchema = z.object({
  data: z.array(LooseWalletSchema),
});

export function parseDerivWalletsPayload(payload: unknown): {
  wallets: DerivWalletRecord[];
  mismatchPaths: string[];
} {
  const endpoint = 'GET /wallet/v1/wallets';
  const mismatchPaths: string[] = [];
  const envelope = WalletsEnvelopeSchema.safeParse(payload);
  if (!envelope.success) {
    for (const issue of envelope.error.issues) {
      const p = issue.path.join('.') || 'data';
      mismatchPaths.push(p);
      recordSchemaMismatch(endpoint, p);
    }
    return { wallets: [], mismatchPaths };
  }

  const wallets: DerivWalletRecord[] = envelope.data.data.map((w, idx) => {
    const cleanBalances: Record<string, DerivWalletBalanceEntry> = {};
    if (w.balances && typeof w.balances === 'object') {
      for (const [curr, entry] of Object.entries(w.balances)) {
        const parsedEntry = WalletBalanceEntrySchema.safeParse(entry);
        if (!parsedEntry.success) {
          const p = `data[${idx}].balances.${curr}`;
          mismatchPaths.push(p);
          recordSchemaMismatch(endpoint, p);
          cleanBalances[curr.toUpperCase()] = { balance: null, input: null, output: null };
        } else {
          cleanBalances[curr.toUpperCase()] = {
            balance:
              typeof parsedEntry.data.balance === 'string' && /^-?\d+(\.\d+)?$/.test(parsedEntry.data.balance.trim())
                ? parsedEntry.data.balance.trim()
                : null,
            input:
              typeof parsedEntry.data.input === 'string' && /^-?\d+(\.\d+)?$/.test(parsedEntry.data.input.trim())
                ? parsedEntry.data.input.trim()
                : null,
            output:
              typeof parsedEntry.data.output === 'string' && /^-?\d+(\.\d+)?$/.test(parsedEntry.data.output.trim())
                ? parsedEntry.data.output.trim()
                : null,
          };
        }
      }
    } else {
      const p = `data[${idx}].balances`;
      mismatchPaths.push(p);
      recordSchemaMismatch(endpoint, p);
    }

    return {
      walletId: w.wallet_id,
      type: w.type,
      balances: cleanBalances,
      totalBalance:
        w.total_balance !== undefined && w.total_balance !== null ? String(w.total_balance) : null,
    };
  });

  return { wallets, mismatchPaths };
}

const WalletTransactionItemSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  transaction_id: z.union([z.string(), z.number()]).optional(),
  request_id: z.string().optional(),
  type: z.string().optional(),
  transaction_type: z.string().optional(),
  amount: z.union([z.string(), z.number()]).optional(),
  currency: z.string().optional(),
  transaction_currency: z.string().optional(),
  status: z.string().optional(),
  reference_id: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  created_at: z.union([z.string(), z.number()]).optional(),
  transaction_time: z.union([z.string(), z.number()]).optional(),
});

const WalletTransactionsEnvelopeSchema = z.object({
  data: z.array(WalletTransactionItemSchema),
  meta: z
    .object({
      next_cursor: z.string().nullable().optional(),
      page_cursor: z.string().nullable().optional(),
    })
    .passthrough()
    .optional(),
});

export function parseDerivWalletTransactionsPayload(
  payload: unknown,
  walletType: string
): {
  transactions: DerivWalletTransactionRecord[];
  nextCursor: string | null;
} {
  const endpoint = `GET /wallet/v1/transactions/${walletType}`;
  const envelope = WalletTransactionsEnvelopeSchema.safeParse(payload);
  if (!envelope.success) {
    for (const issue of envelope.error.issues) {
      recordSchemaMismatch(endpoint, issue.path.join('.') || 'data');
    }
    return { transactions: [], nextCursor: null };
  }

  const transactions: DerivWalletTransactionRecord[] = envelope.data.data.map((item, idx) => {
    const idRaw = item.id ?? item.transaction_id ?? item.request_id;
    if (idRaw === undefined) {
      recordSchemaMismatch(endpoint, `data[${idx}].id`);
    }
    const rawTime = item.created_at ?? item.transaction_time;
    let createdAt: string | null = null;
    if (typeof rawTime === 'number' && Number.isFinite(rawTime)) {
      createdAt = new Date(rawTime > 1e12 ? rawTime : rawTime * 1000).toISOString();
    } else if (typeof rawTime === 'string' && rawTime.trim()) {
      createdAt = rawTime.trim();
    }
    return {
      id: idRaw !== undefined ? String(idRaw) : `tx_row_${idx}`,
      walletType,
      txType: String(item.transaction_type || item.type || 'UNKNOWN').toUpperCase(),
      amount: item.amount !== undefined && item.amount !== null ? String(item.amount) : null,
      currency: (item.transaction_currency || item.currency)?.toUpperCase() ?? null,
      status: item.status ? item.status.toUpperCase() : null,
      referenceId: item.reference_id ?? item.request_id ?? null,
      description: item.description ?? null,
      createdAt,
    };
  });

  const nextCursor =
    envelope.data.meta?.next_cursor || envelope.data.meta?.page_cursor || null;

  return { transactions, nextCursor };
}

const ExchangeRateEnvelopeSchema = z.object({
  data: z.object({
    exchange_rate: z.union([z.number(), z.string()]),
    rate_token: z.string().min(1),
    source_currency: z.string().optional(),
    destination_currency: z.string().optional(),
  }),
});

export function parseDerivExchangeRatePayload(payload: unknown): {
  exchangeRate: string;
  rateToken: string;
} {
  const endpoint = 'GET /wallet/v1/exchange-rate';
  const parsed = ExchangeRateEnvelopeSchema.safeParse(payload);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      recordSchemaMismatch(endpoint, issue.path.join('.') || 'data');
    }
    throw new Error('Deriv exchange-rate response failed schema validation.');
  }
  return {
    exchangeRate: String(parsed.data.data.exchange_rate),
    rateToken: parsed.data.data.rate_token,
  };
}

export const DerivMarkupStatsEnvelopeSchema = z.object({
  data: z.unknown(),
  meta: z.record(z.string(), z.unknown()).optional(),
});

const PartnerClientTagItemSchema = z.object({
  account_id: z.string().optional(),
  loginid: z.string().optional(),
  is_tagged: z.boolean().optional(),
  tagged: z.boolean().optional(),
  is_affiliated: z.boolean().optional(),
  affiliate_tag: z.string().nullable().optional(),
  status: z.string().nullable().optional(),
});

export const PartnerClientTagsEnvelopeSchema = z.object({
  data: z.union([
    z.array(PartnerClientTagItemSchema),
    z.object({
      results: z.array(PartnerClientTagItemSchema).optional(),
      accounts: z.array(PartnerClientTagItemSchema).optional(),
      items: z.array(PartnerClientTagItemSchema).optional(),
    }).passthrough(),
  ]),
});

export function parsePartnerClientTagsPayload(payload: unknown): Array<{
  accountId: string;
  isTagged: boolean | null;
  rawStatus: string | null;
}> {
  const endpoint = 'POST /partners/client-tags/check';
  const parsed = PartnerClientTagsEnvelopeSchema.safeParse(payload);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      recordSchemaMismatch(endpoint, issue.path.join('.') || 'data');
    }
    return [];
  }
  const rows = Array.isArray(parsed.data.data)
    ? parsed.data.data
    : parsed.data.data.results || parsed.data.data.accounts || parsed.data.data.items || [];
  return rows
    .map((item) => {
      const accountId = (item.account_id || item.loginid || '').trim();
      if (!accountId) return null;
      const tagged =
        typeof item.is_tagged === 'boolean'
          ? item.is_tagged
          : typeof item.tagged === 'boolean'
            ? item.tagged
            : typeof item.is_affiliated === 'boolean'
              ? item.is_affiliated
              : null;
      return {
        accountId,
        isTagged: tagged,
        rawStatus: item.status ?? item.affiliate_tag ?? null,
      };
    })
    .filter((r): r is { accountId: string; isTagged: boolean | null; rawStatus: string | null } => r !== null);
}

export const PartnerAnalyticsOverviewEnvelopeSchema = z.object({
  data: z.record(z.string(), z.unknown()),
  meta: z.record(z.string(), z.unknown()).optional(),
});

