import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ChevronLeft, ChevronRight, Download, ExternalLink, RefreshCw } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { ApiError, apiFetch } from '../../lib/api.ts';
import type {
  DerivWalletRecord,
  DerivWalletTransactionRecord,
  WalletAccountSummary,
} from '../../shared/types.ts';
import {
  FieldInput,
  FieldSelect,
  PrimaryButton,
  SecondaryButton,
  StatMetric,
  StatusText,
  Surface,
} from '../../components/ui/Primitives.tsx';

interface CashierLinks {
  depositUrl: string;
  withdrawUrl: string;
  homeUrl: string;
}

interface WalletSummaryResponse {
  accounts: WalletAccountSummary[];
  cashierLinks: CashierLinks;
  wallets: DerivWalletRecord[];
  walletsCached: boolean;
  walletsError: string | null;
  paymentScopeGranted: boolean;
  transfersEnabled: boolean;
}

function fmtAmount(val: number | null | undefined, currency: string | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'Unavailable';
  return `${val.toFixed(2)}${currency ? ` ${currency}` : ''}`;
}

export function WalletOverviewPage() {
  const { deriv, syncDeriv, reauthorizeDeriv } = useAuth();
  const [summary, setSummary] = useState<WalletSummaryResponse | null>(null);
  const [recentTxs, setRecentTxs] = useState<DerivWalletTransactionRecord[]>([]);
  const [txError, setTxError] = useState('');
  const [syncing, setSyncing] = useState(false);

  const loadSummary = useCallback(async (forceRefresh = false) => {
    const query = forceRefresh ? '?refresh=1' : '';
    const res = await apiFetch<WalletSummaryResponse>(`/api/wallet/summary${query}`);
    setSummary(res);

    if (res.paymentScopeGranted) {
      try {
        const txRes = await apiFetch<{ transactions: DerivWalletTransactionRecord[] }>(
          `/api/wallet/transactions?walletType=main${forceRefresh ? '&refresh=1' : ''}`
        );
        setRecentTxs(txRes.transactions.slice(0, 8));
        setTxError('');
      } catch (err: unknown) {
        setRecentTxs([]);
        setTxError(err instanceof Error ? err.message : 'Unable to load wallet transactions.');
      }
    }
  }, []);

  useEffect(() => {
    loadSummary(false).catch(() => {});
  }, [loadSummary, deriv.activeLoginId]);

  const handleRefresh = async () => {
    setSyncing(true);
    try {
      await syncDeriv().catch(() => {});
      await loadSummary(true);
    } finally {
      setSyncing(false);
    }
  };

  const accounts = summary?.accounts || [];
  const wallets = summary?.wallets || [];
  const cashierLinks = summary?.cashierLinks || {
    depositUrl: 'https://home.deriv.com',
    withdrawUrl: 'https://home.deriv.com',
    homeUrl: 'https://home.deriv.com',
  };

  const activeAccount =
    accounts.find((a) => a.accountLoginId === deriv.activeLoginId) || accounts[0] || null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Deriv Wallets & Accounts</h1>
          <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF]">
            Live balances from Deriv Wallet REST v1 and Options Trading Accounts. Deposits and withdrawals settle directly on Deriv Cashier.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <SecondaryButton type="button" onClick={handleRefresh} disabled={syncing} className="text-xs px-3 py-2">
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            {syncing ? 'Refreshing...' : 'Refresh Balances'}
          </SecondaryButton>
          <a
            href={cashierLinks.depositUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#00B894] hover:bg-[#00A383] px-4 py-2 text-sm font-semibold text-white dark:text-[#0B0E11]"
          >
            Deposit on Deriv <ExternalLink className="w-3.5 h-3.5" />
          </a>
          <a
            href={cashierLinks.withdrawUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5E7EB] dark:border-[#222834] px-4 py-2 text-sm font-medium hover:border-[#00B894]"
          >
            Withdraw on Deriv <ExternalLink className="w-3.5 h-3.5" />
          </a>
          {summary?.transfersEnabled && (
            <Link
              to="/app/wallet/transfer"
              className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] px-4 py-2 text-sm font-medium hover:border-[#00B894]"
            >
              Transfer
            </Link>
          )}
        </div>
      </div>

      {summary?.walletsError === 'REQUIRES_REAUTHORIZATION' && (
        <div className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 p-4 text-xs text-[#EF4444] flex flex-wrap items-center justify-between gap-3">
          <span className="flex items-center gap-2 font-medium">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            Deriv authorization expired for wallet endpoints. Reconnect Deriv to refresh live balances.
          </span>
          <button
            type="button"
            onClick={() => reauthorizeDeriv('/app/wallet').catch(() => {})}
            className="rounded-md bg-[#EF4444] text-white px-3 py-1 font-semibold cursor-pointer"
          >
            Reconnect Deriv
          </button>
        </div>
      )}

      {summary && !summary.paymentScopeGranted && deriv.connected && (
        <div className="rounded-lg border border-[#F59E0B]/35 bg-[#F59E0B]/10 p-4 text-xs text-[#D97706] dark:text-[#F59E0B] flex flex-wrap items-center justify-between gap-3">
          <span>
            Your Deriv connection does not include the `payment` scope required to inspect Deriv Wallets and transaction history.
          </span>
          <button
            type="button"
            onClick={() => reauthorizeDeriv('/app/wallet').catch(() => {})}
            className="font-semibold underline cursor-pointer"
          >
            Reauthorize with payment scope
          </button>
        </div>
      )}

      {summary?.walletsError && summary.walletsError !== 'REQUIRES_REAUTHORIZATION' && (
        <div className="rounded-lg border border-[#F59E0B]/35 bg-[#F59E0B]/10 p-3 text-xs text-[#D97706] dark:text-[#F59E0B]">
          Wallet API status: {summary.walletsError}
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatMetric
          label="Active Account Balance"
          value={
            activeAccount
              ? fmtAmount(activeAccount.tradingAccountBalance, activeAccount.currency)
              : 'Not connected'
          }
          subValue={activeAccount ? `${activeAccount.accountLoginId} (${activeAccount.accountType?.toUpperCase() || 'UNKNOWN'})` : undefined}
        />
        <StatMetric
          label="Available (Excl. Open Trades)"
          value={
            activeAccount
              ? fmtAmount(activeAccount.availableBalance, activeAccount.currency)
              : '—'
          }
        />
        <StatMetric
          label="Reserved in Open Trades"
          value={
            activeAccount
              ? fmtAmount(activeAccount.reservedBalance, activeAccount.currency)
              : '—'
          }
        />
        <StatMetric
          label="Discovered Deriv Wallets"
          value={String(wallets.length)}
          subValue={`${accounts.length} trading account(s)`}
        />
      </div>

      {/* Real Deriv Wallets */}
      <Surface className="p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold">Deriv Wallets (`/wallet/v1/wallets`)</h2>
          <span className="text-xs font-mono text-[#6B7280]">
            {summary?.walletsCached ? 'Cached (30s TTL)' : 'Live Deriv Snapshot'}
          </span>
        </div>
        {wallets.length === 0 ? (
          <p className="text-sm text-[#6B7280]">
            {deriv.connected
              ? 'No Deriv wallet balances returned for this connection yet.'
              : 'Connect your Deriv account to view your Deriv Wallets.'}
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {wallets.map((w) => (
              <div key={w.walletId} className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-mono font-bold text-sm">{w.walletId}</span>
                  <span className="text-xs uppercase font-semibold text-[#00B894]">{w.type}</span>
                </div>
                <div className="space-y-1 text-xs font-mono">
                  {Object.entries(w.balances).map(([curr, entry]) => (
                    <div key={curr} className="flex justify-between border-t border-[#E5E7EB]/60 dark:border-[#222834]/60 pt-1">
                      <span className="font-semibold">{curr}</span>
                      <span>
                        {entry.balance ?? 'Unavailable'}
                        {(entry.input || entry.output) && (
                          <span className="text-[#6B7280] ml-2">
                            (in: {entry.input ?? '0'} / out: {entry.output ?? '0'})
                          </span>
                        )}
                      </span>
                    </div>
                  ))}
                  {Object.keys(w.balances).length === 0 && (
                    <div className="text-[#6B7280]">Total: {w.totalBalance ?? 'Unavailable'}</div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </Surface>

      {/* Linked Options Accounts */}
      <Surface className="p-5">
        <h2 className="text-base font-semibold mb-3">Connected Deriv Trading Accounts</h2>
        {accounts.length === 0 ? (
          <p className="text-sm text-[#6B7280]">
            No Deriv accounts connected. <Link to="/app/connections" className="text-[#00B894] underline">Connect Deriv</Link>.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {accounts.map((acc) => (
              <div key={acc.accountLoginId} className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] p-4 flex items-center justify-between">
                <div>
                  <div className="font-mono font-semibold">{acc.accountLoginId}</div>
                  <div className="text-xs uppercase text-[#6B7280]">
                    {acc.accountType || 'Unavailable'} · {acc.currency || 'Unavailable'}
                  </div>
                </div>
                <div className="text-right font-mono tabular-nums">
                  <div className="font-bold text-lg">{fmtAmount(acc.tradingAccountBalance, acc.currency)}</div>
                  <div className="text-xs text-[#6B7280]">
                    Available: {fmtAmount(acc.availableBalance, acc.currency)}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </Surface>

      {/* Recent Real Wallet Transactions Preview */}
      <Surface className="p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold">Recent Deriv Wallet Activity (Main)</h2>
          <Link to="/app/transactions" className="text-xs font-semibold text-[#00B894] hover:underline">
            View Full Paginated History
          </Link>
        </div>
        {txError && <p className="text-xs text-[#EF4444]">{txError}</p>}
        {recentTxs.length === 0 ? (
          <p className="text-xs text-[#6B7280]">No recent main wallet transactions returned by Deriv.</p>
        ) : (
          <div className="divide-y divide-[#E5E7EB] dark:divide-[#222834] text-xs font-mono">
            {recentTxs.map((tx) => (
              <div key={tx.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-bold">{tx.txType}</span>
                  {tx.description && <span className="font-sans text-[#6B7280] ml-2">{tx.description}</span>}
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-semibold">
                    {tx.amount ?? '—'} {tx.currency ?? ''}
                  </span>
                  <StatusText status={tx.status || 'UNKNOWN'} />
                </div>
              </div>
            ))}
          </div>
        )}
      </Surface>
    </div>
  );
}

export function WalletOperationPage({ mode }: { mode: 'DEPOSIT' | 'WITHDRAWAL' | 'TRANSFER' }) {
  const { deriv, syncDeriv, reauthorizeDeriv } = useAuth();
  const [summary, setSummary] = useState<WalletSummaryResponse | null>(null);
  const [fromAccount, setFromAccount] = useState('');
  const [toAccount, setToAccount] = useState('');
  const [currency, setCurrency] = useState('');
  const [destinationCurrency, setDestinationCurrency] = useState('');
  const [amount, setAmount] = useState('10');
  const [platformTransfer, setPlatformTransfer] = useState(false);
  const [rateInfo, setRateInfo] = useState<{ exchangeRate: string; rateToken: string } | null>(null);
  const [validationMsg, setValidationMsg] = useState('');
  const [execResult, setExecResult] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const loadSummary = useCallback(async () => {
    const res = await apiFetch<WalletSummaryResponse>('/api/wallet/summary');
    setSummary(res);
    if (res.accounts.length > 0) {
      setFromAccount((prev) => prev || deriv.activeLoginId || res.accounts[0].accountLoginId);
      setToAccount((prev) => prev || (res.accounts[1]?.accountLoginId || res.accounts[0].accountLoginId));
      const firstCurr = res.accounts[0].currency || '';
      setCurrency((prev) => prev || firstCurr);
      setDestinationCurrency((prev) => prev || firstCurr);
    }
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

  const cashierLinks = summary?.cashierLinks || {
    depositUrl: 'https://home.deriv.com',
    withdrawUrl: 'https://home.deriv.com',
    homeUrl: 'https://home.deriv.com',
  };

  if (mode !== 'TRANSFER') {
    const isDeposit = mode === 'DEPOSIT';
    const cashierHref = isDeposit ? cashierLinks.depositUrl : cashierLinks.withdrawUrl;
    return (
      <div className="max-w-2xl space-y-6">
        <div>
          <h1 className="text-2xl font-bold">{isDeposit ? 'Deposit on Deriv' : 'Withdraw on Deriv'}</h1>
          <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF]">
            All deposits and withdrawals execute exclusively inside official Deriv Cashier. QUANTIS never holds user funds or mutates balances locally.
          </p>
        </div>

        <Surface className="p-6 space-y-4 border-[#00B894]/40">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold">Official Deriv Cashier Handoff</h2>
            {deriv.connected && (
              <span className="text-xs font-mono font-semibold text-[#00B894]">
                {deriv.activeLoginId} · {fmtAmount(deriv.balance, deriv.currency)}
              </span>
            )}
          </div>
          <p className="text-xs text-[#6B7280] dark:text-[#9CA3AF]">
            Open Deriv Cashier in a new tab to complete your {isDeposit ? 'deposit' : 'withdrawal'}, then refresh your synced balance below.
          </p>
          {error && (
            <div className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 p-3 text-xs text-[#EF4444]">
              {error}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <a
              href={cashierHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 rounded-lg bg-[#00B894] hover:bg-[#00A383] px-4 py-2.5 text-sm font-semibold text-white dark:text-[#0B0E11]"
            >
              {isDeposit ? 'Open Deriv Deposit Cashier' : 'Open Deriv Withdrawal Cashier'}
              <ExternalLink className="w-4 h-4" />
            </a>
            <SecondaryButton type="button" onClick={handleSyncBalance} disabled={syncing}>
              <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Refreshing...' : 'Refresh Synced Balance'}
            </SecondaryButton>
          </div>
        </Surface>
      </div>
    );
  }

  const endpointIds = Array.from(
    new Set([
      ...(summary?.accounts || []).map((a) => ({ id: a.accountLoginId, label: `${a.accountLoginId} (${a.accountType?.toUpperCase() || 'ACCOUNT'} · ${a.currency || '?'})` })),
      ...(summary?.wallets || []).map((w) => ({ id: w.walletId, label: `Wallet ${w.walletId} (${w.type})` })),
    ].map((x) => [x.id, x] as const))
  ).map(([, v]) => v);

  const fetchRate = async () => {
    setError('');
    setRateInfo(null);
    try {
      const res = await apiFetch<{ exchangeRate: string; rateToken: string }>(
        `/api/wallet/exchange-rate?sourceCurrency=${encodeURIComponent(currency)}&destinationCurrency=${encodeURIComponent(destinationCurrency)}`
      );
      setRateInfo(res);
    } catch (err: unknown) {
      if (err instanceof ApiError && err.code === 'REQUIRES_REAUTHORIZATION') {
        reauthorizeDeriv('/app/wallet/transfer').catch(() => {});
      }
      setError(err instanceof Error ? err.message : 'Unable to fetch Deriv exchange rate.');
    }
  };

  const validateTransfer = async () => {
    setError('');
    setValidationMsg('');
    setBusy(true);
    try {
      await apiFetch('/api/wallet/transfers/validate', {
        method: 'POST',
        body: JSON.stringify({
          fromAccount,
          toAccount,
          amount,
          currency,
          destinationCurrency: destinationCurrency || undefined,
          rateToken: rateInfo?.rateToken,
          platformTransfer,
        }),
      });
      setValidationMsg('Deriv validated transfer eligibility for your selected own accounts.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Transfer validation failed.');
    } finally {
      setBusy(false);
    }
  };

  const submitTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setExecResult('');
    setBusy(true);
    try {
      const res = await apiFetch<{ requestId: string }>('/api/wallet/transfers', {
        method: 'POST',
        body: JSON.stringify({
          fromAccount,
          toAccount,
          amount,
          currency,
          destinationCurrency: destinationCurrency || undefined,
          rateToken: rateInfo?.rateToken,
          platformTransfer,
        }),
      });
      setExecResult(`Transfer submitted to Deriv (Request ID: ${res.requestId}).`);
      await handleSyncBalance();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Transfer failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Own-Account Transfers</h1>
        <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF]">
          Move funds strictly between your own authorized Deriv wallets and trading accounts, or open Deriv Cashier directly.
        </p>
      </div>

      <Surface className="p-5 flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-[#6B7280] dark:text-[#9CA3AF]">
          Prefer managing transfers inside Deriv directly?
        </div>
        <a
          href={cashierLinks.homeUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#00B894] hover:underline"
        >
          Open Deriv Hub <ExternalLink className="w-3.5 h-3.5" />
        </a>
      </Surface>

      {!summary?.transfersEnabled ? (
        <Surface className="p-6 space-y-2">
          <div className="font-semibold text-sm">API Transfers Disabled</div>
          <p className="text-xs text-[#6B7280] dark:text-[#9CA3AF]">
            Direct wallet transfer endpoints are disabled (`ENABLE_WALLET_TRANSFERS=false`). Use official Deriv Cashier to transfer between your accounts.
          </p>
        </Surface>
      ) : endpointIds.length === 0 ? (
        <Surface className="p-6 text-sm text-[#6B7280]">
          Connect your Deriv account first in <Link to="/app/connections" className="text-[#00B894] underline">Deriv Connections</Link>.
        </Surface>
      ) : (
        <Surface className="p-6 space-y-4">
          <form onSubmit={submitTransfer} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium mb-1">From Own Account / Wallet</label>
                <FieldSelect value={fromAccount} onChange={(e) => setFromAccount(e.target.value)}>
                  {endpointIds.map((ep) => (
                    <option key={ep.id} value={ep.id}>{ep.label}</option>
                  ))}
                </FieldSelect>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">To Own Account / Wallet</label>
                <FieldSelect value={toAccount} onChange={(e) => setToAccount(e.target.value)}>
                  {endpointIds.map((ep) => (
                    <option key={ep.id} value={ep.id}>{ep.label}</option>
                  ))}
                </FieldSelect>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium mb-1">Amount</label>
                <FieldInput value={amount} onChange={(e) => setAmount(e.target.value)} required />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Source Currency</label>
                <FieldInput value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} placeholder="USD" required />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Destination Currency</label>
                <FieldInput value={destinationCurrency} onChange={(e) => setDestinationCurrency(e.target.value.toUpperCase())} placeholder="USD" />
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={platformTransfer}
                onChange={(e) => setPlatformTransfer(e.target.checked)}
                className="accent-[#00B894]"
              />
              <span>Transfer to/from linked trading platform (`/wallet/v1/transfers/platforms`)</span>
            </label>

            {currency && destinationCurrency && currency !== destinationCurrency && (
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <SecondaryButton type="button" onClick={fetchRate}>
                  Fetch Live Exchange Rate
                </SecondaryButton>
                {rateInfo && (
                  <span className="font-mono text-[#00B894]">
                    Rate: 1 {currency} = {rateInfo.exchangeRate} {destinationCurrency}
                  </span>
                )}
              </div>
            )}

            {error && <div className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 p-3 text-xs text-[#EF4444]">{error}</div>}
            {validationMsg && <div className="rounded-lg border border-[#00B894]/35 bg-[#00B894]/10 p-3 text-xs text-[#008A6E] dark:text-[#16C784]">{validationMsg}</div>}
            {execResult && <div className="rounded-lg border border-[#00B894]/35 bg-[#00B894]/10 p-3 text-xs text-[#008A6E] dark:text-[#16C784]">{execResult}</div>}

            <div className="flex flex-wrap gap-3">
              <SecondaryButton type="button" onClick={validateTransfer} disabled={busy}>
                Validate Transfer
              </SecondaryButton>
              <PrimaryButton type="submit" disabled={busy}>
                {busy ? 'Submitting...' : 'Execute Own-Account Transfer'}
              </PrimaryButton>
            </div>
          </form>
        </Surface>
      )}
    </div>
  );
}

export function TransactionsPage() {
  const { reauthorizeDeriv } = useAuth();
  const [items, setItems] = useState<DerivWalletTransactionRecord[]>([]);
  const [walletType, setWalletType] = useState<'main' | 'p2p' | 'partner' | 'payment_agent'>('main');
  const [currency, setCurrency] = useState('');
  const [cursorStack, setCursorStack] = useState<string[]>([]);
  const [currentCursor, setCurrentCursor] = useState<string | undefined>(undefined);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(
    async (cursor?: string, forceRefresh = false) => {
      setLoading(true);
      setError('');
      try {
        const params = new URLSearchParams({ walletType });
        if (currency.trim()) params.set('currency', currency.trim().toUpperCase());
        if (cursor) params.set('pageCursor', cursor);
        if (forceRefresh) params.set('refresh', '1');

        const res = await apiFetch<{
          transactions: DerivWalletTransactionRecord[];
          nextCursor: string | null;
        }>(`/api/wallet/transactions?${params.toString()}`);

        setItems(res.transactions);
        setNextCursor(res.nextCursor);
      } catch (err: unknown) {
        if (err instanceof ApiError && err.code === 'REQUIRES_REAUTHORIZATION') {
          setError('Deriv authorization expired. Reconnect Deriv to inspect wallet transactions.');
        } else {
          setError(err instanceof Error ? err.message : 'Unable to fetch wallet transactions.');
        }
        setItems([]);
      } finally {
        setLoading(false);
      }
    },
    [walletType, currency]
  );

  useEffect(() => {
    setCursorStack([]);
    setCurrentCursor(undefined);
    load(undefined, false).catch(() => {});
  }, [load]);

  const handleNext = () => {
    if (!nextCursor) return;
    setCursorStack((prev) => [...prev, currentCursor || '']);
    setCurrentCursor(nextCursor);
    load(nextCursor, false).catch(() => {});
  };

  const handlePrev = () => {
    if (cursorStack.length === 0) return;
    const copy = [...cursorStack];
    const prevCursor = copy.pop();
    setCursorStack(copy);
    const resolved = prevCursor || undefined;
    setCurrentCursor(resolved);
    load(resolved, false).catch(() => {});
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Deriv Wallet Transactions</h1>
          <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF]">
            Live statement history fetched from Deriv `/wallet/v1/transactions/{walletType}`.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <FieldSelect
            value={walletType}
            onChange={(e) => setWalletType(e.target.value as typeof walletType)}
            className="w-40"
          >
            <option value="main">Main Wallet</option>
            <option value="p2p">P2P Wallet</option>
            <option value="partner">Partner Wallet</option>
            <option value="payment_agent">Payment Agent</option>
          </FieldSelect>
          <FieldInput
            value={currency}
            onChange={(e) => setCurrency(e.target.value.toUpperCase())}
            placeholder="Currency (e.g. USD)"
            className="w-36"
          />
          <SecondaryButton type="button" onClick={() => load(currentCursor, true)} className="text-xs px-3 py-2">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </SecondaryButton>
          <a
            href={`/api/wallet/export?walletType=${encodeURIComponent(walletType)}`}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5E7EB] dark:border-[#222834] px-3 py-2 text-xs font-medium hover:border-[#00B894]"
          >
            <Download className="w-3.5 h-3.5" /> CSV
          </a>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 p-3 text-xs text-[#EF4444] flex items-center justify-between gap-2">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => reauthorizeDeriv('/app/transactions').catch(() => {})}
            className="underline font-semibold cursor-pointer"
          >
            Reconnect Deriv
          </button>
        </div>
      )}

      <Surface className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-[#E5E7EB] dark:border-[#222834] text-xs uppercase text-[#6B7280]">
            <tr>
              <th className="px-4 py-3">Date</th>
              <th className="px-4 py-3">Type</th>
              <th className="px-4 py-3">Description</th>
              <th className="px-4 py-3 text-right">Amount</th>
              <th className="px-4 py-3">Reference</th>
              <th className="px-4 py-3">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E5E7EB] dark:divide-[#222834]">
            {loading ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-[#6B7280]">Loading Deriv wallet transactions...</td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-[#6B7280]">No wallet transactions returned for this filter.</td>
              </tr>
            ) : (
              items.map((tx) => (
                <tr key={tx.id}>
                  <td className="px-4 py-3 text-xs font-mono text-[#6B7280]">
                    {tx.createdAt ? new Date(tx.createdAt).toLocaleString() : '—'}
                  </td>
                  <td className="px-4 py-3 font-semibold text-xs">{tx.txType}</td>
                  <td className="px-4 py-3 text-xs text-[#6B7280]">{tx.description || '—'}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold">
                    {tx.amount ?? '—'} {tx.currency ?? ''}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-[#6B7280]">{tx.referenceId || tx.id}</td>
                  <td className="px-4 py-3"><StatusText status={tx.status || 'UNKNOWN'} /></td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </Surface>

      {(cursorStack.length > 0 || nextCursor) && (
        <div className="flex items-center justify-end gap-2">
          <SecondaryButton
            type="button"
            disabled={cursorStack.length === 0 || loading}
            onClick={handlePrev}
            className="text-xs px-3 py-1.5"
          >
            <ChevronLeft className="w-3.5 h-3.5" /> Previous
          </SecondaryButton>
          <SecondaryButton
            type="button"
            disabled={!nextCursor || loading}
            onClick={handleNext}
            className="text-xs px-3 py-1.5"
          >
            Next <ChevronRight className="w-3.5 h-3.5" />
          </SecondaryButton>
        </div>
      )}
    </div>
  );
}

export function StatementsPage() {
  const [walletType, setWalletType] = useState<'main' | 'p2p' | 'partner' | 'payment_agent'>('main');
  const [downloading, setDownloading] = useState(false);

  const downloadCsv = async () => {
    setDownloading(true);
    try {
      const resp = await fetch(`/api/wallet/export?walletType=${encodeURIComponent(walletType)}`, {
        credentials: 'include',
      });
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `quantis-wallet-${walletType}-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="max-w-2xl space-y-6">
      <h1 className="text-2xl font-bold">Wallet Statements Export</h1>
      <Surface className="p-6 space-y-4">
        <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF]">
          Export live Deriv Wallet transactions as an audited CSV statement directly from `/wallet/v1/transactions`.
        </p>
        <div>
          <label className="block text-xs font-medium mb-1">Deriv Wallet Scope</label>
          <FieldSelect
            value={walletType}
            onChange={(e) => setWalletType(e.target.value as typeof walletType)}
            className="max-w-xs"
          >
            <option value="main">Main Wallet</option>
            <option value="p2p">P2P Wallet</option>
            <option value="partner">Partner Wallet</option>
            <option value="payment_agent">Payment Agent Wallet</option>
          </FieldSelect>
        </div>
        <PrimaryButton type="button" onClick={downloadCsv} disabled={downloading}>
          <Download className="w-4 h-4" /> {downloading ? 'Generating CSV...' : 'Download Wallet CSV'}
        </PrimaryButton>
      </Surface>
    </div>
  );
}
