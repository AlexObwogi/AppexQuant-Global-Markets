import type {
  FinancialTransactionRecord,
  FinancialTxStatus,
  WalletAccountSummary,
} from '../../shared/types.ts';
import { getSafeDerivConnection } from '../deriv/oauth.ts';
import { generateId } from './crypto.ts';
import { store } from '../store/persistence.ts';

export interface FundingMethodDescriptor {
  id: string;
  label: string;
  category: 'MPESA' | 'CRYPTO' | 'CARD' | 'BANK' | 'E_WALLET' | 'DERIV_CASHIER';
  supportedCurrencies: string[];
  eligibleCountries: string[] | 'ALL';
  minAmount: number;
  maxAmount: number;
  feePct: number;
  estimatedTime: string;
  requiresExternalCashier: boolean;
  configured: boolean;
  note: string;
}

export const FUNDING_METHODS: FundingMethodDescriptor[] = [
  {
    id: 'DERIV_CASHIER',
    label: 'Deriv Official Cashier',
    category: 'DERIV_CASHIER',
    supportedCurrencies: ['USD', 'EUR', 'GBP', 'AUD', 'BTC', 'ETH', 'USDT', 'USDC'],
    eligibleCountries: 'ALL',
    minAmount: 5,
    maxAmount: 50000,
    feePct: 0,
    estimatedTime: 'Instant to 24h by rail',
    requiresExternalCashier: true,
    configured: true,
    note: 'Authoritative Deriv deposit & withdrawal rails verified against your connected Deriv account.',
  },
  {
    id: 'MPESA_KE',
    label: 'M-Pesa Mobile Money (Kenya)',
    category: 'MPESA',
    supportedCurrencies: ['USD', 'KES'],
    eligibleCountries: ['KE'],
    minAmount: 5,
    maxAmount: 2500,
    feePct: 0,
    estimatedTime: '1 - 5 minutes',
    requiresExternalCashier: true,
    configured: Boolean(process.env.MPESA_CONSUMER_KEY && process.env.MPESA_CONSUMER_SECRET),
    note: 'Available when Kenyan mobile money rail is supported by your Deriv cashier or Daraja credentials.',
  },
  {
    id: 'CRYPTO_USDT',
    label: 'USDT (TRC20 / ERC20)',
    category: 'CRYPTO',
    supportedCurrencies: ['USD', 'USDT'],
    eligibleCountries: 'ALL',
    minAmount: 10,
    maxAmount: 100000,
    feePct: 0,
    estimatedTime: '5 - 15 minutes',
    requiresExternalCashier: true,
    configured: true,
    note: 'On-chain settlement via Deriv crypto cashier wallet address.',
  },
  {
    id: 'CARD_GATEWAY',
    label: 'Visa / Mastercard',
    category: 'CARD',
    supportedCurrencies: ['USD', 'EUR', 'GBP'],
    eligibleCountries: 'ALL',
    minAmount: 10,
    maxAmount: 10000,
    feePct: 0,
    estimatedTime: 'Instant on confirmation',
    requiresExternalCashier: true,
    configured: Boolean(process.env.STRIPE_SECRET_KEY),
    note: 'Card deposits route through Deriv Cashier or configured payment processor.',
  },
  {
    id: 'BANK_WIRE',
    label: 'Bank Transfer / SEPA / EFT',
    category: 'BANK',
    supportedCurrencies: ['USD', 'EUR', 'GBP'],
    eligibleCountries: 'ALL',
    minAmount: 50,
    maxAmount: 100000,
    feePct: 0,
    estimatedTime: '1 - 3 business days',
    requiresExternalCashier: true,
    configured: true,
    note: 'Processed directly via verified Deriv banking corridors.',
  },
];

export function getEligibleFundingMethods(countryCode: string, currency = 'USD'): FundingMethodDescriptor[] {
  const upperCountry = (countryCode || 'KE').toUpperCase();
  const upperCurr = (currency || 'USD').toUpperCase();
  return FUNDING_METHODS.filter(
    (m) =>
      (m.eligibleCountries === 'ALL' || m.eligibleCountries.includes(upperCountry)) &&
      (m.supportedCurrencies.includes(upperCurr) || m.id === 'DERIV_CASHIER')
  );
}

export function resolveCashierHandoffUrl(accountLoginId: string, action: 'deposit' | 'withdrawal' | 'transfer'): string {
  const pathSegment = action === 'withdrawal' ? 'cashier/withdrawal' : action === 'transfer' ? 'cashier/account-transfer' : 'cashier/deposit';
  const configuredOverride =
    action === 'withdrawal'
      ? process.env.VITE_DERIV_WITHDRAW_URL?.trim()
      : action === 'transfer'
        ? process.env.VITE_DERIV_TRANSFER_URL?.trim()
        : process.env.VITE_DERIV_DEPOSIT_URL?.trim();

  if (configuredOverride) {
    const clean = configuredOverride.replace(/\/+$/, '');
    const url = clean.includes('cashier') ? clean : `${clean}/${pathSegment}`;
    return `${url}${url.includes('?') ? '&' : '?'}account=${encodeURIComponent(accountLoginId)}`;
  }

  return `https://app.deriv.com/${pathSegment}?account=${encodeURIComponent(accountLoginId)}`;
}

export function getWalletSummaryForUser(userId: string): WalletAccountSummary[] {
  const conn = getSafeDerivConnection(userId);
  const txs = store.listFinancialTransactions(userId);
  const openTrades = store.listTrades(userId).filter((t) => t.status === 'OPEN' || t.status === 'UNCERTAIN');

  if (!conn.connected || conn.accounts.length === 0) {
    return [];
  }

  return conn.accounts.map((acc) => {
    const accountTxs = txs.filter((t) => t.accountLoginId === acc.loginId);
    const pendingDeposit = accountTxs
      .filter((t) => t.txType === 'DEPOSIT' && (t.status === 'INITIATED' || t.status === 'PENDING' || t.status === 'PROCESSING'))
      .reduce((sum, t) => sum + t.amount, 0);
    const pendingWithdrawal = accountTxs
      .filter((t) => t.txType === 'WITHDRAWAL' && (t.status === 'INITIATED' || t.status === 'PENDING' || t.status === 'PROCESSING'))
      .reduce((sum, t) => sum + t.amount, 0);
    const reservedBalance = openTrades
      .filter((t) => t.accountLoginId === acc.loginId)
      .reduce((sum, t) => sum + t.stake, 0);

    const availableBalance = Math.max(0, Number((acc.balance - pendingWithdrawal).toFixed(2)));

    return {
      accountLoginId: acc.loginId,
      accountType: acc.accountType,
      currency: acc.currency,
      availableBalance,
      reservedBalance: Number(reservedBalance.toFixed(2)),
      pendingDeposit: Number(pendingDeposit.toFixed(2)),
      pendingWithdrawal: Number(pendingWithdrawal.toFixed(2)),
      tradingAccountBalance: Number(acc.balance.toFixed(2)),
    };
  });
}

export function createFinancialRequest(params: {
  userId: string;
  accountLoginId: string;
  txType: 'DEPOSIT' | 'WITHDRAWAL' | 'TRANSFER';
  method: string;
  currency: string;
  amount: number;
  idempotencyKey: string;
  note?: string;
}): { transaction: FinancialTransactionRecord; deduplicated: boolean } {
  if (!Number.isFinite(params.amount) || params.amount <= 0) {
    throw new Error('Transaction amount must be greater than zero.');
  }

  const existing = store.findFinancialTransactionByIdempotency(params.userId, params.idempotencyKey);
  if (existing) {
    return { transaction: existing, deduplicated: true };
  }

  const conn = getSafeDerivConnection(params.userId);
  if (!conn.connected) {
    throw new Error('Connect a verified Deriv account before initiating financial operations.');
  }
  const targetAccount = conn.accounts.find((a) => a.loginId === params.accountLoginId);
  if (!targetAccount) {
    throw new Error('Target Deriv account was not found on your active connection.');
  }

  if (params.txType === 'WITHDRAWAL') {
    const summary = getWalletSummaryForUser(params.userId).find((w) => w.accountLoginId === params.accountLoginId);
    const available = summary?.availableBalance ?? targetAccount.balance;
    if (params.amount > available) {
      throw new Error(
        `Requested withdrawal ($${params.amount.toFixed(2)}) exceeds available balance ($${available.toFixed(2)}).`
      );
    }
  }

  const actionPath = params.txType === 'WITHDRAWAL' ? 'withdrawal' : params.txType === 'TRANSFER' ? 'transfer' : 'deposit';
  const cashierUrl = resolveCashierHandoffUrl(params.accountLoginId, actionPath);

  const tx: FinancialTransactionRecord = {
    id: generateId('fin'),
    userId: params.userId,
    accountLoginId: params.accountLoginId,
    idempotencyKey: params.idempotencyKey,
    txType: params.txType,
    method: params.method,
    currency: (params.currency || targetAccount.currency || 'USD').toUpperCase(),
    amount: Number(params.amount.toFixed(2)),
    fee: 0,
    // Strictly stays INITIATED/PENDING until verified payment provider or Deriv cashier webhook/sync confirms completion
    status: 'PENDING',
    providerReference: `${params.method}_${generateId('ref')}`,
    cashierUrl,
    note: params.note,
    createdAt: new Date().toISOString(),
  };

  store.saveFinancialTransaction(tx);

  const notifCat =
    params.txType === 'DEPOSIT'
      ? 'DEPOSIT_UPDATE'
      : params.txType === 'WITHDRAWAL'
        ? 'WITHDRAWAL_UPDATE'
        : 'TRANSFER_UPDATE';

  store.addNotification(
    params.userId,
    notifCat,
    `${params.txType} Initiated`,
    `${params.txType} request of ${tx.amount.toFixed(2)} ${tx.currency} (${tx.method}) recorded as PENDING provider confirmation.`
  );

  store.addAuditLog({
    userId: params.userId,
    actorId: params.userId,
    action: `FIN_${params.txType}_INITIATED`,
    resourceType: 'financial_transaction',
    resourceId: tx.id,
    metadata: { amount: tx.amount, currency: tx.currency, method: tx.method, accountLoginId: tx.accountLoginId },
  });

  return { transaction: tx, deduplicated: false };
}

export function transitionFinancialTxStatus(params: {
  txId: string;
  actorId: string;
  newStatus: FinancialTxStatus;
  providerReference?: string;
}): FinancialTransactionRecord {
  const all = store.listFinancialTransactions();
  const tx = all.find((t) => t.id === params.txId);
  if (!tx) throw new Error('Financial transaction not found.');

  const terminal: FinancialTxStatus[] = ['COMPLETED', 'REJECTED', 'CANCELLED', 'FAILED'];
  if (terminal.includes(tx.status)) {
    throw new Error(`Transaction ${tx.id} is already in terminal state ${tx.status}.`);
  }

  const updated: FinancialTransactionRecord = {
    ...tx,
    status: params.newStatus,
    providerReference: params.providerReference || tx.providerReference,
    finalizedAt: terminal.includes(params.newStatus) ? new Date().toISOString() : undefined,
  };
  store.saveFinancialTransaction(updated);

  store.addAuditLog({
    userId: tx.userId,
    actorId: params.actorId,
    action: `FIN_STATUS_${params.newStatus}`,
    resourceType: 'financial_transaction',
    resourceId: tx.id,
  });

  return updated;
}

export function exportTransactionsCsv(userId: string): string {
  const rows = store.listFinancialTransactions(userId);
  const header = ['ID', 'Date', 'Type', 'Method', 'Account', 'Currency', 'Amount', 'Fee', 'Status', 'Provider Reference'];
  const lines = rows.map((r) =>
    [
      r.id,
      r.createdAt,
      r.txType,
      r.method,
      r.accountLoginId,
      r.currency,
      r.amount.toFixed(2),
      r.fee.toFixed(2),
      r.status,
      r.providerReference,
    ]
      .map((cell) => `"${String(cell).replace(/"/g, '""')}"`)
      .join(',')
  );
  return [header.join(','), ...lines].join('\n');
}
