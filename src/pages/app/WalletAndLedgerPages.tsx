import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, ExternalLink, RefreshCw } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { apiFetch } from '../../lib/api.ts';
import type { FinancialTransactionRecord, WalletAccountSummary } from '../../shared/types.ts';
import {
  FieldInput,
  FieldSelect,
  PrimaryButton,
  SecondaryButton,
  StatMetric,
  StatusText,
  Surface,
} from '../../components/ui/Primitives.tsx';

interface FundingMethod {
  id: string;
  label: string;
  category: string;
  supportedCurrencies: string[];
  minAmount: number;
  maxAmount: number;
  estimatedTime: string;
  note: string;
}

type CashierUrlsMap = Record<string, { deposit: string; withdrawal: string; transfer: string }>;

export function WalletOverviewPage() {
  const { deriv, syncDeriv } = useAuth();
  const [accounts, setAccounts] = useState<WalletAccountSummary[]>([]);
  const [methods, setMethods] = useState<FundingMethod[]>([]);
  const [cashierUrls, setCashierUrls] = useState<CashierUrlsMap>({});
  const [syncing, setSyncing] = useState(false);

  const loadSummary = useCallback(async () => {
    const res = await apiFetch<{
      accounts: WalletAccountSummary[];
      eligibleMethods: FundingMethod[];
      cashierUrls?: CashierUrlsMap;
    }>('/api/wallet/summary');
    setAccounts(res.accounts);
    setMethods(res.eligibleMethods);
    setCashierUrls(res.cashierUrls || {});
  }, []);

  useEffect(() => {
    loadSummary().catch(() => {});
  }, [loadSummary, deriv.activeLoginId]);

  const handleSync = async () => {
    setSyncing(true);
    try {
      await syncDeriv();
      await loadSummary();
    } finally {
      setSyncing(false);
    }
  };

  const totalAvailable = accounts.reduce((s, a) => s + a.availableBalance, 0);
  const totalReserved = accounts.reduce((s, a) => s + a.reservedBalance, 0);
  const pendingIn = accounts.reduce((s, a) => s + a.pendingDeposit, 0);
  const pendingOut = accounts.reduce((s, a) => s + a.pendingWithdrawal, 0);
  const activeLogin = deriv.activeLoginId || accounts[0]?.accountLoginId || '';
  const directDepositUrl = activeLogin ? cashierUrls[activeLogin]?.deposit : undefined;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Wallet & Capital Ledger</h1>
          <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF]">
            Live balances synced from connected Deriv accounts with direct official Deriv Cashier settlement.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {accounts.length > 0 && (
            <SecondaryButton type="button" onClick={handleSync} disabled={syncing} className="text-xs px-3 py-2">
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Syncing...' : 'Sync Balances'}
            </SecondaryButton>
          )}
          <Link to="/app/wallet/deposit" className="rounded-lg bg-[#00B894] px-4 py-2 text-sm font-semibold text-white dark:text-[#0B0E11]">
            Deposit
          </Link>
          <Link to="/app/wallet/withdraw" className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] px-4 py-2 text-sm font-medium">
            Withdraw
          </Link>
          <Link to="/app/wallet/transfer" className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] px-4 py-2 text-sm font-medium">
            Transfer
          </Link>
          {directDepositUrl && (
            <a
              href={directDepositUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#00B894]/40 bg-[#00B894]/10 px-3.5 py-2 text-xs font-semibold text-[#008A6E] dark:text-[#16C784]"
            >
              Deriv Cashier <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatMetric label="Available Balance" value={`$${totalAvailable.toFixed(2)}`} />
        <StatMetric label="Reserved in Open Trades" value={`$${totalReserved.toFixed(2)}`} />
        <StatMetric label="Pending Deposits" value={`$${pendingIn.toFixed(2)}`} />
        <StatMetric label="Pending Withdrawals" value={`$${pendingOut.toFixed(2)}`} />
      </div>

      <Surface className="p-5 space-y-2 text-xs">
        <div className="font-semibold text-sm">Cashier & Ledger Reconciliation Policy</div>
        <p className="text-[#6B7280] dark:text-[#9CA3AF]">
          Deposits, withdrawals, and account transfers settle authoritatively through official Deriv Cashier for your selected account. Recorded reference entries stay <span className="font-mono">PENDING</span> until confirmed and never mutate Deriv balances locally.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1 font-mono tabular-nums">
          <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] px-3 py-2">
            Synced Equity: ${(totalAvailable + totalReserved).toFixed(2)}
          </div>
          <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] px-3 py-2">
            Net Pending Cashflow: ${(pendingIn - pendingOut).toFixed(2)}
          </div>
          <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] px-3 py-2">
            Linked Accounts: {accounts.length}
          </div>
        </div>
      </Surface>

      <Surface className="p-5">
        <h2 className="text-base font-semibold mb-3">Connected Deriv Account Balances</h2>
        {accounts.length === 0 ? (
          <p className="text-sm text-[#6B7280]">
            No Deriv accounts connected. <Link to="/app/connections" className="text-[#00B894] underline">Connect Deriv</Link> to manage funding.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {accounts.map((acc) => (
              <div key={acc.accountLoginId} className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] p-4 flex items-center justify-between">
                <div>
                  <div className="font-mono font-semibold">{acc.accountLoginId}</div>
                  <div className="text-xs uppercase text-[#6B7280]">{acc.accountType} · {acc.currency}</div>
                </div>
                <div className="text-right font-mono tabular-nums">
                  <div className="font-bold text-lg">{acc.tradingAccountBalance.toFixed(2)} {acc.currency}</div>
                  <div className="text-xs text-[#6B7280]">Available: {acc.availableBalance.toFixed(2)}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </Surface>

      <Surface className="p-5">
        <h2 className="text-base font-semibold mb-3">Eligible Funding Rails</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {methods.map((m) => (
            <div key={m.id} className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] p-3.5 text-sm">
              <div className="font-semibold">{m.label}</div>
              <div className="text-xs text-[#6B7280] mt-1">{m.note}</div>
              <div className="mt-2 text-xs font-mono text-[#00B894]">
                Limits: ${m.minAmount} – ${m.maxAmount.toLocaleString()} · {m.estimatedTime}
              </div>
            </div>
          ))}
        </div>
      </Surface>
    </div>
  );
}

export function WalletOperationPage({ mode }: { mode: 'DEPOSIT' | 'WITHDRAWAL' | 'TRANSFER' }) {
  const { deriv, syncDeriv } = useAuth();
  const [accounts, setAccounts] = useState<WalletAccountSummary[]>([]);
  const [methods, setMethods] = useState<FundingMethod[]>([]);
  const [cashierUrls, setCashierUrls] = useState<CashierUrlsMap>({});
  const [accountLoginId, setAccountLoginId] = useState('');
  const [method, setMethod] = useState('DERIV_CASHIER');
  const [amount, setAmount] = useState(50);
  const [note, setNote] = useState('');
  const [createdTx, setCreatedTx] = useState<FinancialTransactionRecord | null>(null);
  const [error, setError] = useState('');
  const [syncing, setSyncing] = useState(false);

  const loadSummary = useCallback(async () => {
    const res = await apiFetch<{
      accounts: WalletAccountSummary[];
      eligibleMethods: FundingMethod[];
      cashierUrls?: CashierUrlsMap;
    }>('/api/wallet/summary');
    setAccounts(res.accounts);
    setMethods(res.eligibleMethods);
    setCashierUrls(res.cashierUrls || {});
    setAccountLoginId((prev) => {
      if (prev && res.accounts.some((a) => a.accountLoginId === prev)) return prev;
      if (deriv.activeLoginId && res.accounts.some((a) => a.accountLoginId === deriv.activeLoginId)) {
        return deriv.activeLoginId;
      }
      return res.accounts[0]?.accountLoginId || '';
    });
  }, [deriv.activeLoginId]);

  useEffect(() => {
    loadSummary().catch(() => {});
  }, [loadSummary]);

  const handleSyncBalance = async () => {
    setError('');
    setSyncing(true);
    try {
      await syncDeriv();
      await loadSummary();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to sync Deriv account balance.');
    } finally {
      setSyncing(false);
    }
  };

  const endpoint =
    mode === 'DEPOSIT' ? '/api/wallet/deposit' : mode === 'WITHDRAWAL' ? '/api/wallet/withdraw' : '/api/wallet/transfer';
  const title = mode === 'DEPOSIT' ? 'Deposit Funds' : mode === 'WITHDRAWAL' ? 'Withdraw Funds' : 'Account Transfer';
  const actionLabel =
    mode === 'DEPOSIT'
      ? 'Open Deriv Deposit Cashier'
      : mode === 'WITHDRAWAL'
        ? 'Open Deriv Withdrawal Cashier'
        : 'Open Deriv Account Transfer';

  const selectedAcc = accounts.find((a) => a.accountLoginId === accountLoginId) || accounts[0];
  const urlKey = mode === 'DEPOSIT' ? 'deposit' : mode === 'WITHDRAWAL' ? 'withdrawal' : 'transfer';
  const directCashierUrl =
    (accountLoginId && cashierUrls[accountLoginId]?.[urlKey]) ||
    (selectedAcc ? `https://app.deriv.com/cashier/${mode === 'WITHDRAWAL' ? 'withdrawal' : mode === 'TRANSFER' ? 'account-transfer' : 'deposit'}?account=${encodeURIComponent(selectedAcc.accountLoginId)}` : '');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setCreatedTx(null);
    const idempotencyKey = `op_${mode}_${accountLoginId}_${amount}_${Date.now()}`;
    try {
      const res = await apiFetch<{ transaction: FinancialTransactionRecord }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({
          accountLoginId,
          method,
          currency: selectedAcc?.currency || 'USD',
          amount: Number(amount),
          idempotencyKey,
          note,
        }),
      });
      setCreatedTx(res.transaction);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to record reference.');
    }
  };

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold">{title}</h1>
        <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF]">
          Launch the official Deriv Cashier directly for your connected account, then sync your updated balance back into QUANTIS.
        </p>
      </div>

      {accounts.length === 0 ? (
        <Surface className="p-6">
          <p className="text-sm text-[#6B7280]">
            Connect your Deriv account first in <Link to="/app/connections" className="text-[#00B894] underline">Deriv Connections</Link>.
          </p>
        </Surface>
      ) : (
        <>
          <Surface className="p-6 space-y-4 border-[#00B894]/40">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold">Official Deriv Cashier</h2>
              {selectedAcc && (
                <span className="text-xs font-mono font-semibold text-[#00B894]">
                  {selectedAcc.accountType.toUpperCase()} · {selectedAcc.accountLoginId} · {selectedAcc.tradingAccountBalance.toFixed(2)} {selectedAcc.currency}
                </span>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium mb-1">Target Deriv Account</label>
              <FieldSelect value={accountLoginId} onChange={(e) => setAccountLoginId(e.target.value)}>
                {accounts.map((acc) => (
                  <option key={acc.accountLoginId} value={acc.accountLoginId}>
                    {acc.accountType.toUpperCase()} · {acc.accountLoginId} (Avail: {acc.availableBalance.toFixed(2)} {acc.currency})
                  </option>
                ))}
              </FieldSelect>
            </div>

            {selectedAcc?.accountType === 'demo' && mode !== 'TRANSFER' && (
              <div className="rounded-lg border border-[#F59E0B]/35 bg-[#F59E0B]/10 p-3 text-xs text-[#D97706] dark:text-[#F59E0B]">
                This is a DEMO account ({selectedAcc.accountLoginId}). Switch to your REAL account above for real-money {mode.toLowerCase()}s, or manage virtual funds in Deriv Cashier.
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <a
                href={directCashierUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#00B894] hover:bg-[#00A383] px-4 py-2.5 text-sm font-semibold text-white dark:text-[#0B0E11] transition-colors"
              >
                {actionLabel} <ExternalLink className="w-4 h-4" />
              </a>
              <SecondaryButton type="button" onClick={handleSyncBalance} disabled={syncing}>
                <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
                {syncing ? 'Syncing Balance...' : 'Sync Updated Balance'}
              </SecondaryButton>
            </div>
          </Surface>

          <Surface className="p-6 space-y-4">
            <div>
              <h2 className="text-sm font-semibold">Optional Ledger Reconciliation Reference</h2>
              <p className="text-xs text-[#6B7280] dark:text-[#9CA3AF] mt-0.5">
                Log a planned {mode.toLowerCase()} entry in your QUANTIS transaction history for tracking and CSV statement export.
              </p>
            </div>
            <form onSubmit={submit} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium mb-1">Payment Rail</label>
                  <FieldSelect value={method} onChange={(e) => setMethod(e.target.value)}>
                    {methods.map((m) => (
                      <option key={m.id} value={m.id}>{m.label}</option>
                    ))}
                  </FieldSelect>
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Amount ({selectedAcc?.currency || 'USD'})</label>
                  <FieldInput type="number" min={1} step="0.01" value={amount} onChange={(e) => setAmount(Number(e.target.value))} />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Reference Note (optional)</label>
                <FieldInput value={note} onChange={(e) => setNote(e.target.value)} placeholder="Destination wallet or cashier note" />
              </div>
              {error && <div className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 p-3 text-xs text-[#EF4444]">{error}</div>}
              <SecondaryButton type="submit">Log {mode} Reference in Ledger</SecondaryButton>
            </form>

            {createdTx && (
              <div className="mt-4 rounded-lg border border-[#00B894]/35 bg-[#00B894]/10 p-4 space-y-2 text-xs">
                <div className="font-semibold text-[#008A6E] dark:text-[#16C784]">
                  Reference Logged ({createdTx.status}) · Ref: {createdTx.providerReference}
                </div>
                {createdTx.cashierUrl && (
                  <a
                    href={createdTx.cashierUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 font-semibold text-[#00B894] underline"
                  >
                    Open Official Deriv Cashier <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>
            )}
          </Surface>
        </>
      )}
    </div>
  );
}

export function TransactionsPage() {
  const [items, setItems] = useState<FinancialTransactionRecord[]>([]);
  const [txType, setTxType] = useState('ALL');

  const load = useCallback(async () => {
    const res = await apiFetch<{ transactions: FinancialTransactionRecord[] }>(`/api/transactions?txType=${txType}`);
    setItems(res.transactions);
  }, [txType]);

  useEffect(() => {
    load().catch(() => {});
  }, [load]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-bold">Financial Transactions</h1>
        <FieldSelect value={txType} onChange={(e) => setTxType(e.target.value)} className="w-44">
          <option value="ALL">All Types</option>
          <option value="DEPOSIT">Deposits</option>
          <option value="WITHDRAWAL">Withdrawals</option>
          <option value="TRANSFER">Transfers</option>
        </FieldSelect>
      </div>

      <Surface className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-[#E5E7EB] dark:border-[#222834] text-xs uppercase text-[#6B7280]">
            <tr>
              <th className="px-4 py-3">Date</th>
              <th className="px-4 py-3">Type</th>
              <th className="px-4 py-3">Rail</th>
              <th className="px-4 py-3">Account</th>
              <th className="px-4 py-3 text-right">Amount</th>
              <th className="px-4 py-3">Reference</th>
              <th className="px-4 py-3">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E5E7EB] dark:divide-[#222834]">
            {items.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-[#6B7280]">No financial transactions recorded.</td>
              </tr>
            ) : (
              items.map((tx) => (
                <tr key={tx.id}>
                  <td className="px-4 py-3 text-xs font-mono text-[#6B7280]">{new Date(tx.createdAt).toLocaleString()}</td>
                  <td className="px-4 py-3 font-semibold text-xs">{tx.txType}</td>
                  <td className="px-4 py-3 text-xs">{tx.method}</td>
                  <td className="px-4 py-3 font-mono text-xs">{tx.accountLoginId}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold">
                    {tx.amount.toFixed(2)} {tx.currency}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-[#6B7280]">{tx.providerReference}</td>
                  <td className="px-4 py-3"><StatusText status={tx.status} /></td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </Surface>
    </div>
  );
}

export function StatementsPage() {
  const [downloading, setDownloading] = useState(false);

  const downloadCsv = async () => {
    setDownloading(true);
    try {
      const resp = await fetch('/api/statements/export', { credentials: 'include' });
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `quantis-statement-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="max-w-2xl space-y-6">
      <h1 className="text-2xl font-bold">Account Statements</h1>
      <Surface className="p-6 space-y-4">
        <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF]">
          Export an audited CSV ledger statement covering deposits, withdrawals, transfers, and provider references.
        </p>
        <PrimaryButton type="button" onClick={downloadCsv} disabled={downloading}>
          <Download className="w-4 h-4" /> {downloading ? 'Generating CSV...' : 'Download CSV Statement'}
        </PrimaryButton>
      </Surface>
    </div>
  );
}
