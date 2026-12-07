import React, { useCallback, useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Download, RefreshCw } from 'lucide-react';
import { apiFetch } from '../../lib/api.ts';
import type {
  AuditLogRecord,
  BotRecord,
  DerivAccountInfo,
  SupportTicketRecord,
  UserRole,
  UserStatus,
} from '../../shared/types.ts';
import {
  DangerButton,
  FieldInput,
  PrimaryButton,
  SecondaryButton,
  StatMetric,
  StatusText,
  Surface,
} from '../../components/ui/Primitives.tsx';

export function AdminOverviewPage() {
  const [data, setData] = useState<{
    stats: Record<string, number>;
    database: { mode: string; connected: boolean; detail: string };
    feed: { state: string; activeSymbolsCount: number };
  } | null>(null);

  useEffect(() => {
    apiFetch<typeof data>('/api/admin/overview').then(setData).catch(() => {});
  }, []);

  if (!data) return <div className="text-sm text-[#6B7280]">Loading overview...</div>;

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Platform Operations Overview</h1>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatMetric label="Registered Users" value={String(data.stats.totalUsers)} subValue={`${data.stats.activeUsers} active`} />
        <StatMetric label="Deriv Connections" value={String(data.stats.connectedDerivAccounts)} />
        <StatMetric label="Running Bots" value={String(data.stats.runningBots)} subValue={`${data.stats.riskLockedBots} risk locked`} />
        <StatMetric
          label="Real Trades / Markup"
          value={String(data.stats.realTradesCount ?? 0)}
          subValue={`Configured rate: ${data.stats.configuredMarkupPct ?? 0}%`}
        />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <StatMetric label="Open Support Tickets" value={String(data.stats.openSupportTickets)} />
        <StatMetric
          label="Deriv Schema Mismatches"
          value={String(data.stats.schemaMismatchesCount ?? 0)}
          tone={(data.stats.schemaMismatchesCount ?? 0) > 0 ? 'warning' : 'neutral'}
        />
      </div>
      <Surface className="p-5 space-y-2 text-sm">
        <div className="font-semibold">Infrastructure Readiness</div>
        <div className="text-xs font-mono text-[#6B7280]">
          Persistence: {data.database.mode} · {data.database.detail}
        </div>
        <div className="text-xs font-mono text-[#6B7280]">
          Deriv Feed: {data.feed.state} ({data.feed.activeSymbolsCount} symbols)
        </div>
      </Surface>
    </div>
  );
}

export function AdminUsersPage() {
  const [users, setUsers] = useState<Array<{
    id: string;
    email: string | null;
    fullName: string | null;
    role: UserRole;
    status: UserStatus;
    planId: string;
    derivStatus: string;
  }>>([]);
  const [err, setErr] = useState('');

  const load = async () => {
    const res = await apiFetch<{ users: typeof users }>('/api/admin/users');
    setUsers(res.users);
  };

  useEffect(() => {
    load().catch(() => {});
  }, []);

  const toggleStatus = async (id: string, current: UserStatus) => {
    setErr('');
    try {
      await apiFetch(`/api/admin/users/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: current === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE' }),
      });
      await load();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Unable to update user status.');
    }
  };

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">User & RBAC Governance</h1>
      {err && <div className="text-xs text-[#EF4444]">{err}</div>}
      <Surface className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-[#E5E7EB] dark:border-[#222834] text-xs uppercase text-[#6B7280]">
            <tr>
              <th className="px-4 py-3">User</th>
              <th className="px-4 py-3">Role</th>
              <th className="px-4 py-3">Plan</th>
              <th className="px-4 py-3">Deriv</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E5E7EB] dark:divide-[#222834]">
            {users.map((u) => (
              <tr key={u.id}>
                <td className="px-4 py-3">
                  <div className="font-semibold">{u.fullName || u.id}</div>
                  <div className="text-xs font-mono text-[#6B7280]">{u.email || 'Account-ID Auth'}</div>
                </td>
                <td className="px-4 py-3 font-mono text-xs">{u.role}</td>
                <td className="px-4 py-3 uppercase text-xs">{u.planId}</td>
                <td className="px-4 py-3"><StatusText status={u.derivStatus} /></td>
                <td className="px-4 py-3"><StatusText status={u.status} /></td>
                <td className="px-4 py-3 text-right">
                  <SecondaryButton type="button" onClick={() => toggleStatus(u.id, u.status)} className="px-2.5 py-1 text-xs">
                    {u.status === 'ACTIVE' ? 'Suspend' : 'Activate'}
                  </SecondaryButton>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Surface>
    </div>
  );
}

export function AdminConnectionsPage() {
  const [connections, setConnections] = useState<Array<{
    userId: string;
    primaryLoginId: string;
    activeLoginId: string;
    status: string;
    accounts: DerivAccountInfo[];
  }>>([]);

  useEffect(() => {
    apiFetch<{ connections: typeof connections }>('/api/admin/connections')
      .then((res) => setConnections(res.connections))
      .catch(() => {});
  }, []);

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Deriv Connections Monitor</h1>
      <Surface className="p-5">
        {connections.length === 0 ? (
          <p className="text-sm text-[#6B7280]">No Deriv connections registered.</p>
        ) : (
          <div className="space-y-3">
            {connections.map((c) => (
              <div key={c.userId} className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] p-3 flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
                <span>User: {c.userId} · Active: {c.activeLoginId} ({c.accounts.length} accounts)</span>
                <StatusText status={c.status} />
              </div>
            ))}
          </div>
        )}
      </Surface>
    </div>
  );
}

export function AdminBotsPage() {
  const [bots, setBots] = useState<BotRecord[]>([]);

  const load = async () => {
    const res = await apiFetch<{ bots: BotRecord[] }>('/api/admin/bots');
    setBots(res.bots);
  };

  useEffect(() => {
    load().catch(() => {});
  }, []);

  const haltBot = async (id: string) => {
    await apiFetch(`/api/admin/bots/${id}/halt`, {
      method: 'POST',
      body: JSON.stringify({ reason: 'Manual risk halt by administrator.' }),
    });
    await load();
  };

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Platform Bots Oversight</h1>
      <Surface className="p-5 space-y-3">
        {bots.length === 0 ? (
          <p className="text-sm text-[#6B7280]">No bots registered.</p>
        ) : (
          bots.map((b) => (
            <div key={b.id} className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] p-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="font-semibold text-sm">{b.config.name}</div>
                <div className="text-xs font-mono text-[#6B7280]">
                  User {b.userId} · {b.config.symbol} · {b.config.accountMode.toUpperCase()}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <StatusText status={b.state} />
                {b.state === 'RUNNING' && (
                  <DangerButton type="button" onClick={() => haltBot(b.id)} className="px-2.5 py-1 text-xs">Halt</DangerButton>
                )}
              </div>
            </div>
          ))
        )}
      </Surface>
    </div>
  );
}

export function AdminSubscriptionsPage() {
  const [subs, setSubs] = useState<Array<{ userId: string; planId: string; status: string; updatedAt: string }>>([]);

  useEffect(() => {
    apiFetch<{ subscriptions: typeof subs }>('/api/admin/subscriptions')
      .then((res) => setSubs(res.subscriptions))
      .catch(() => {});
  }, []);

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Subscriptions & Entitlements</h1>
      <Surface className="p-5 space-y-2 text-xs font-mono">
        {subs.map((s) => (
          <div key={s.userId} className="flex items-center justify-between border-b border-[#E5E7EB] dark:border-[#222834] pb-2">
            <span>{s.userId}</span>
            <span className="uppercase font-semibold">{s.planId}</span>
            <StatusText status={s.status} />
          </div>
        ))}
      </Surface>
    </div>
  );
}

interface CommissionsReportPayload {
  configuredMarkupPct: number;
  ownerPatConfigured: boolean;
  currencies: Array<{
    currency: string;
    todayEstimated: number;
    last7dEstimated: number;
    last30dEstimated: number;
    allTimeEstimated: number;
    manualEstimated: number;
    botEstimated: number;
    reportedByDerivTotal: number;
    varianceTotal: number;
    realTradesCount: number;
    untrackedLegacyTradesCount: number;
  }>;
  daily: Array<{
    date: string;
    currency: string;
    tradesCount: number;
    estimatedFromTrades: number;
    manualEstimated: number;
    botEstimated: number;
    reportedByDeriv: number;
    variance: number;
    varianceFlagged: boolean;
    fetchedAt?: string;
  }>;
  byUserLoginId: Array<{
    accountLoginId: string;
    userId: string;
    currency: string;
    tradesCount: number;
    totalStake: number;
    estimatedMarkup: number;
  }>;
  bySymbol: Array<{
    symbol: string;
    currency: string;
    tradesCount: number;
    totalStake: number;
    estimatedMarkup: number;
    manualCount: number;
    botCount: number;
  }>;
  generatedAt: string;
}

interface PartnerOverviewPayload {
  connected: boolean;
  status: string;
  reason?: string;
  overview: Record<string, unknown> | null;
  localSummary: {
    signupsInitiated: number;
    verifiedTagged: number;
    notTagged: number;
    unverified: number;
  };
}

export function AdminCommissionsPage() {
  const [report, setReport] = useState<CommissionsReportPayload | null>(null);
  const [partnerOverview, setPartnerOverview] = useState<PartnerOverviewPayload | null>(null);
  const [checkingTags, setCheckingTags] = useState(false);
  const [tagCheckMessage, setTagCheckMessage] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [reconciling, setReconciling] = useState(false);
  const [reconcileNotice, setReconcileNotice] = useState('');
  const [reconcileError, setReconcileError] = useState('');

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (fromDate) params.set('from', fromDate);
    if (toDate) params.set('to', toDate);
    const qs = params.toString();
    const [commRes, partnerRes] = await Promise.all([
      apiFetch<CommissionsReportPayload>(`/api/admin/commissions${qs ? `?${qs}` : ''}`),
      apiFetch<PartnerOverviewPayload>('/api/admin/partner-overview').catch(() => null),
    ]);
    setReport(commRes);
    if (partnerRes) setPartnerOverview(partnerRes);
  }, [fromDate, toDate]);

  useEffect(() => {
    load().catch(() => {});
  }, [load]);

  const handleCheckClientTags = async () => {
    setCheckingTags(true);
    setTagCheckMessage('');
    try {
      const res = await apiFetch<{
        connected: boolean;
        status: string;
        reason?: string;
        checkedCount?: number;
      }>('/api/admin/partner-tags/check', { method: 'POST', body: JSON.stringify({}) });
      if (!res.connected) {
        setTagCheckMessage(`${res.status}: ${res.reason || 'Partner API not connected.'}`);
      } else {
        setTagCheckMessage(`Verified ${res.checkedCount ?? 0} client account tag(s) against Deriv Partner API.`);
        await load();
      }
    } catch (err: unknown) {
      setTagCheckMessage(err instanceof Error ? err.message : 'Unable to verify client tags.');
    } finally {
      setCheckingTags(false);
    }
  };

  const handleReconcile = async () => {
    setReconciling(true);
    setReconcileNotice('');
    setReconcileError('');
    try {
      const res = await apiFetch<{
        reconciled: boolean;
        rowsUpserted?: number;
        partnerOverviewAvailable?: boolean;
        reason?: string;
      }>('/api/admin/commissions/reconcile', {
        method: 'POST',
        body: JSON.stringify({
          ...(fromDate ? { from: fromDate } : {}),
          ...(toDate ? { to: toDate } : {}),
        }),
      });
      if (!res.reconciled) {
        setReconcileError(res.reason || 'Markup reconciliation unavailable.');
      } else {
        setReconcileNotice(
          `Reconciled ${res.rowsUpserted ?? 0} daily currency row(s) from Deriv${res.partnerOverviewAvailable ? ' (with Partner overview)' : ''}.`
        );
        await load();
      }
    } catch (err: unknown) {
      setReconcileError(err instanceof Error ? err.message : 'Failed to reconcile Deriv markup statistics.');
    } finally {
      setReconciling(false);
    }
  };

  const exportQuery = new URLSearchParams();
  if (fromDate) exportQuery.set('from', fromDate);
  if (toDate) exportQuery.set('to', toDate);

  const chartData = (report?.daily || [])
    .slice()
    .reverse()
    .map((d) => ({
      label: `${d.date} (${d.currency})`,
      estimated: d.estimatedFromTrades,
      reported: d.reportedByDeriv,
    }));

  const totalLegacyUntracked = (report?.currencies || []).reduce(
    (sum, c) => sum + c.untrackedLegacyTradesCount,
    0
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">App Markup & Commissions Reconciliation</h1>
          <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF]">
            Per-currency markup accounting for REAL executions (`DERIV_MARKUP_PCT={report?.configuredMarkupPct ?? 0}%`), reconciled against `/applications/v1/markup-statistics`.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <FieldInput
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            aria-label="From date"
            className="w-36 text-xs"
          />
          <FieldInput
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            aria-label="To date"
            className="w-36 text-xs"
          />
          <SecondaryButton type="button" onClick={handleReconcile} disabled={reconciling} className="text-xs px-3 py-2">
            <RefreshCw className={`w-3.5 h-3.5 ${reconciling ? 'animate-spin' : ''}`} />
            {reconciling ? 'Reconciling...' : 'Reconcile Deriv'}
          </SecondaryButton>
          <a
            href={`/api/admin/commissions/export${exportQuery.toString() ? `?${exportQuery.toString()}` : ''}`}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5E7EB] dark:border-[#222834] px-3 py-2 text-xs font-medium hover:border-[#00B894]"
          >
            <Download className="w-3.5 h-3.5" /> CSV
          </a>
        </div>
      </div>

      {reconcileNotice && (
        <div className="rounded-lg border border-[#00B894]/35 bg-[#00B894]/10 p-3 text-xs text-[#008A6E] dark:text-[#16C784]">
          {reconcileNotice}
        </div>
      )}
      {reconcileError && (
        <div className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 p-3 text-xs text-[#EF4444]">
          {reconcileError}
        </div>
      )}
      {!report?.ownerPatConfigured && (
        <div className="rounded-lg border border-[#F59E0B]/35 bg-[#F59E0B]/10 p-3 text-xs text-[#D97706] dark:text-[#F59E0B]">
          `DERIV_OWNER_PAT` is not configured — automated hourly reconciliation requires an owner Personal Access Token (`Deriv-App-ID` + Bearer).
        </div>
      )}
      {totalLegacyUntracked > 0 && (
        <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#12161C] p-3 text-xs text-[#6B7280]">
          {totalLegacyUntracked} pre-migration REAL trade(s) have `markupEstimate = null` and are excluded from local estimates rather than backfilled.
        </div>
      )}

      {/* Section 1: Owner Affiliate & Partner Referral Reporting (Strict Separation from Markup & Subscriptions) */}
      <Surface className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5E7EB] dark:border-[#222834] pb-3">
          <div>
            <h2 className="text-base font-semibold">1. Affiliate Referrals & Partner Tag Verification</h2>
            <p className="text-xs text-[#6B7280] dark:text-[#9CA3AF]">
              Tracked via `/partners/analytics/v1/overview` & `/partners/client-tags/check` (strictly separated from App Markup and Plan Subscriptions).
            </p>
          </div>
          <div className="flex items-center gap-2">
            <StatusText status={partnerOverview?.connected ? 'CONNECTED' : 'NOT_CONNECTED'} />
            <SecondaryButton type="button" onClick={handleCheckClientTags} disabled={checkingTags} className="text-xs px-3 py-1.5">
              {checkingTags ? 'Checking...' : 'Verify Client Tags'}
            </SecondaryButton>
          </div>
        </div>

        {partnerOverview && !partnerOverview.connected && (
          <div className="rounded-lg border border-[#F59E0B]/35 bg-[#F59E0B]/10 p-3 text-xs text-[#D97706] dark:text-[#F59E0B]">
            <strong>{partnerOverview.status}</strong> — {partnerOverview.reason || 'Configure DERIV_OWNER_PAT and DERIV_CLIENT_ID to pull live Deriv affiliate metrics.'}
          </div>
        )}

        {tagCheckMessage && (
          <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] p-3 text-xs font-mono">
            {tagCheckMessage}
          </div>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <StatMetric label="Quantis Signups Initiated" value={String(partnerOverview?.localSummary.signupsInitiated ?? 0)} />
          <StatMetric label="Deriv Verified Tagged" value={String(partnerOverview?.localSummary.verifiedTagged ?? 0)} tone="positive" />
          <StatMetric label="Deriv Not Tagged" value={String(partnerOverview?.localSummary.notTagged ?? 0)} tone="warning" />
          <StatMetric label="Unverified Signups" value={String(partnerOverview?.localSummary.unverified ?? 0)} />
        </div>

        {partnerOverview?.connected && partnerOverview.overview && (
          <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] p-3 text-xs font-mono grid grid-cols-2 sm:grid-cols-4 gap-3">
            {Object.entries(partnerOverview.overview).map(([k, v]) => (
              <div key={k}>
                <div className="text-[10px] text-[#6B7280] uppercase">{k}</div>
                <div className="font-bold">{typeof v === 'object' ? JSON.stringify(v) : String(v ?? '—')}</div>
              </div>
            ))}
          </div>
        )}
      </Surface>

      {/* Section 2: App Markup Revenue Ledger */}
      {!report || report.currencies.length === 0 ? (
        <Surface className="p-6 text-sm text-[#6B7280]">
          No REAL-account trades or Deriv markup statistics recorded in this range yet.
        </Surface>
      ) : (
        <div className="space-y-4">
          {report.currencies.map((c) => (
            <Surface key={c.currency} className="p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-bold font-mono">{c.currency} Commission Ledger</h2>
                <span className="text-xs font-mono text-[#6B7280]">
                  {c.realTradesCount} REAL trade(s) · Manual: {c.manualEstimated.toFixed(4)} {c.currency} · Bot: {c.botEstimated.toFixed(4)} {c.currency}
                </span>
              </div>
              <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
                <StatMetric label="Today (Est.)" value={`${c.todayEstimated.toFixed(4)} ${c.currency}`} />
                <StatMetric label="7d (Est.)" value={`${c.last7dEstimated.toFixed(4)} ${c.currency}`} />
                <StatMetric label="30d (Est.)" value={`${c.last30dEstimated.toFixed(4)} ${c.currency}`} />
                <StatMetric label="Deriv Reported" value={`${c.reportedByDerivTotal.toFixed(4)} ${c.currency}`} />
                <StatMetric
                  label="Variance"
                  value={`${c.varianceTotal >= 0 ? '+' : ''}${c.varianceTotal.toFixed(4)} ${c.currency}`}
                  tone={Math.abs(c.varianceTotal) > 0.05 ? 'warning' : 'neutral'}
                />
              </div>
            </Surface>
          ))}
        </div>
      )}

      {chartData.length > 0 && (
        <Surface className="p-5 space-y-3">
          <h2 className="text-base font-semibold">Daily Estimated vs Deriv-Reported Markup</h2>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#222834" opacity={0.25} />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Legend />
                <Bar dataKey="estimated" name="Estimated from Trades" fill="#00B894" />
                <Bar dataKey="reported" name="Reported by Deriv" fill="#3B82F6" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Surface>
      )}

      {/* Daily Reconciliation Table */}
      <Surface className="overflow-x-auto">
        <div className="p-4 border-b border-[#E5E7EB] dark:border-[#222834] font-semibold text-sm">
          Daily Reconciliation Ledger
        </div>
        <table className="w-full text-left text-xs font-mono">
          <thead className="border-b border-[#E5E7EB] dark:border-[#222834] uppercase text-[#6B7280]">
            <tr>
              <th className="px-4 py-3">Date</th>
              <th className="px-4 py-3">Currency</th>
              <th className="px-4 py-3 text-right">Trades</th>
              <th className="px-4 py-3 text-right">Manual / Bot</th>
              <th className="px-4 py-3 text-right">Estimated</th>
              <th className="px-4 py-3 text-right">Deriv Reported</th>
              <th className="px-4 py-3 text-right">Variance</th>
              <th className="px-4 py-3">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E5E7EB] dark:divide-[#222834]">
            {(report?.daily || []).map((row) => (
              <tr key={`${row.date}-${row.currency}`}>
                <td className="px-4 py-2.5">{row.date}</td>
                <td className="px-4 py-2.5 font-bold">{row.currency}</td>
                <td className="px-4 py-2.5 text-right">{row.tradesCount}</td>
                <td className="px-4 py-2.5 text-right">
                  {row.manualEstimated.toFixed(4)} / {row.botEstimated.toFixed(4)}
                </td>
                <td className="px-4 py-2.5 text-right">{row.estimatedFromTrades.toFixed(4)}</td>
                <td className="px-4 py-2.5 text-right">{row.reportedByDeriv.toFixed(4)}</td>
                <td className="px-4 py-2.5 text-right">{row.variance.toFixed(4)}</td>
                <td className="px-4 py-2.5">
                  <StatusText status={row.varianceFlagged ? 'VARIANCE_FLAGGED' : 'OK'} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Surface>

      {/* Per-User & Per-Symbol Breakdowns */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Surface className="p-5 space-y-3">
          <h2 className="text-sm font-semibold">By User Account Login ID</h2>
          <div className="space-y-2 text-xs font-mono">
            {(report?.byUserLoginId || []).slice(0, 20).map((u) => (
              <div key={`${u.accountLoginId}-${u.currency}`} className="flex justify-between border-b border-[#E5E7EB] dark:border-[#222834] pb-1.5">
                <span>{u.accountLoginId} ({u.tradesCount} trades)</span>
                <span className="font-semibold text-[#00B894]">
                  {u.estimatedMarkup.toFixed(4)} {u.currency}
                </span>
              </div>
            ))}
          </div>
        </Surface>

        <Surface className="p-5 space-y-3">
          <h2 className="text-sm font-semibold">By Instrument Symbol</h2>
          <div className="space-y-2 text-xs font-mono">
            {(report?.bySymbol || []).slice(0, 20).map((s) => (
              <div key={`${s.symbol}-${s.currency}`} className="flex justify-between border-b border-[#E5E7EB] dark:border-[#222834] pb-1.5">
                <span>{s.symbol} (M:{s.manualCount} / B:{s.botCount})</span>
                <span className="font-semibold text-[#00B894]">
                  {s.estimatedMarkup.toFixed(4)} {s.currency}
                </span>
              </div>
            ))}
          </div>
        </Surface>
      </div>
    </div>
  );
}

export function AdminAuditPage() {
  const [logs, setLogs] = useState<AuditLogRecord[]>([]);

  useEffect(() => {
    apiFetch<{ logs: AuditLogRecord[] }>('/api/admin/audit')
      .then((res) => setLogs(res.logs))
      .catch(() => {});
  }, []);

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Security & Compliance Audit Logs</h1>
      <Surface className="p-5 space-y-2 text-xs font-mono">
        {logs.slice(0, 60).map((log) => (
          <div key={log.id} className="flex flex-wrap justify-between gap-2 border-b border-[#E5E7EB] dark:border-[#222834] pb-2">
            <span className="font-semibold">{log.action}</span>
            <span className="text-[#6B7280]">Actor: {log.actorId} · Resource: {log.resourceType}</span>
            <span className="text-[#6B7280]">{new Date(log.createdAt).toLocaleString()}</span>
          </div>
        ))}
      </Surface>
    </div>
  );
}

export function AdminSupportPage() {
  const [tickets, setTickets] = useState<SupportTicketRecord[]>([]);
  const [replyMap, setReplyMap] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const res = await apiFetch<{ tickets: SupportTicketRecord[] }>('/api/admin/support');
    setTickets(res.tickets);
  }, []);

  useEffect(() => {
    load().catch(() => {});
  }, [load]);

  const sendReply = async (id: string) => {
    const msg = replyMap[id]?.trim();
    if (!msg) return;
    await apiFetch(`/api/admin/support/${id}/reply`, {
      method: 'POST',
      body: JSON.stringify({ message: msg, status: 'RESOLVED' }),
    });
    setReplyMap((m) => ({ ...m, [id]: '' }));
    await load();
  };

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Support Operations Queue</h1>
      <div className="space-y-4">
        {tickets.map((t) => (
          <Surface key={t.id} className="p-5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-sm">{t.subject}</span>
              <StatusText status={t.status} />
            </div>
            <div className="space-y-1 text-xs text-[#6B7280]">
              {t.messages.map((m) => (
                <div key={m.id}>
                  <span className="font-semibold">{m.senderLabel} ({m.senderRole}):</span> {m.body}
                </div>
              ))}
            </div>
            <div className="flex gap-2">
              <FieldInput
                value={replyMap[t.id] || ''}
                onChange={(e) => setReplyMap((m) => ({ ...m, [t.id]: e.target.value }))}
                placeholder="Write support response..."
              />
              <PrimaryButton type="button" onClick={() => sendReply(t.id)} className="text-xs">Reply & Resolve</PrimaryButton>
            </div>
          </Surface>
        ))}
      </div>
    </div>
  );
}

export function AdminSystemPage() {
  const [sys, setSys] = useState<{
    runtime: { nodeVersion: string; uptimeSeconds: number; env: string };
    database: { mode: string; connected: boolean; detail: string };
    integrations: Record<string, boolean | number>;
    feed: { state: string; latencyMs: number };
  } | null>(null);
  const [diag, setDiag] = useState<{
    oauthAttempts: Array<{
      correlationId: string;
      action: string;
      stage: string;
      success: boolean;
      errorCode?: string;
      errorMessage?: string;
      createdAt: string;
    }>;
    schemaMismatches?: {
      totalMismatches: number;
      byEndpoint: Record<string, number>;
      recent: Array<{ endpoint: string; detail: string; at: string }>;
    };
    attributionsSummary: {
      totalAttributedUsers: number;
      partnerSignupsInitiated: number;
      partnerSignupsConnected: number;
    };
    botHealth: {
      total: number;
      running: number;
      riskLocked: number;
      requiresReauth: number;
      paperModeBots: number;
    };
    aiUsageToday: number;
  } | null>(null);

  useEffect(() => {
    Promise.all([
      apiFetch<typeof sys>('/api/admin/system'),
      apiFetch<typeof diag>('/api/admin/diagnostics'),
    ])
      .then(([s, d]) => {
        setSys(s);
        setDiag(d);
      })
      .catch(() => {});
  }, []);

  if (!sys) return <div className="text-sm text-[#6B7280]">Loading system health...</div>;

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">System Health & Platform Diagnostics</h1>
      <Surface className="p-5 space-y-2 text-xs font-mono">
        <div>Node: {sys.runtime.nodeVersion} · Uptime: {sys.runtime.uptimeSeconds}s · Env: {sys.runtime.env}</div>
        <div>Database: {sys.database.mode} · {sys.database.detail}</div>
        <div>Deriv WS Feed: {sys.feed.state} ({sys.feed.latencyMs}ms latency)</div>
      </Surface>

      <Surface className="p-5 grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs font-mono">
        {Object.entries(sys.integrations).map(([k, v]) => (
          <div key={k} className="rounded border border-[#E5E7EB] dark:border-[#222834] p-3 flex items-center justify-between">
            <span>{k}</span>
            {typeof v === 'boolean' ? <StatusText status={v ? 'OK' : 'PENDING'} /> : <span className="font-bold">{v}%</span>}
          </div>
        ))}
      </Surface>

      {diag && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <StatMetric label="Attributed Users" value={String(diag.attributionsSummary.totalAttributedUsers)} />
            <StatMetric label="Partner Referrals Connected" value={String(diag.attributionsSummary.partnerSignupsConnected)} subValue={`${diag.attributionsSummary.partnerSignupsInitiated} initiated`} />
            <StatMetric label="Paper / Reauth Bots" value={`${diag.botHealth.paperModeBots} / ${diag.botHealth.requiresReauth}`} subValue={`${diag.botHealth.running} live running`} />
            <StatMetric
              label="Schema Mismatches / AI"
              value={`${diag.schemaMismatches?.totalMismatches ?? 0} / ${diag.aiUsageToday}`}
            />
          </div>

          {diag.schemaMismatches && diag.schemaMismatches.totalMismatches > 0 && (
            <Surface className="p-5 space-y-2">
              <h2 className="text-base font-semibold text-[#F59E0B]">Deriv API Schema Mismatches</h2>
              <div className="space-y-1.5 text-xs font-mono">
                {diag.schemaMismatches.recent.slice(0, 20).map((m, idx) => (
                  <div key={idx} className="flex justify-between border-b border-[#E5E7EB] dark:border-[#222834] pb-1">
                    <span>{m.endpoint}: {m.detail}</span>
                    <span className="text-[#6B7280]">{new Date(m.at).toLocaleString()}</span>
                  </div>
                ))}
              </div>
            </Surface>
          )}

          <Surface className="p-5 space-y-3">
            <h2 className="text-base font-semibold">Recent Deriv OAuth Attempts (Last 50)</h2>
            {diag.oauthAttempts.length === 0 ? (
              <p className="text-xs text-[#6B7280]">No OAuth handshakes logged yet.</p>
            ) : (
              <div className="space-y-2 text-xs font-mono">
                {diag.oauthAttempts.slice(0, 50).map((att, idx) => (
                  <div key={`${att.correlationId}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5E7EB] dark:border-[#222834] pb-2">
                    <div>
                      <span className="font-bold">{att.correlationId}</span> · {att.action} · {att.stage}
                      {att.errorCode ? ` · ${att.errorCode}` : ''}
                      <span className="text-[#6B7280] ml-2">{new Date(att.createdAt).toLocaleString()}</span>
                    </div>
                    <StatusText status={att.success ? 'OK' : 'FAILED'} />
                  </div>
                ))}
              </div>
            )}
          </Surface>
        </>
      )}
    </div>
  );
}
