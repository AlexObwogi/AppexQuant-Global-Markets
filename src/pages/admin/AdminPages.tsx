import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api.ts';
import type {
  AuditLogRecord,
  BotRecord,
  FinancialTransactionRecord,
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
        <StatMetric label="Open Support Tickets" value={String(data.stats.openSupportTickets)} />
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
    fullName: string;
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
                  <div className="font-semibold">{u.fullName}</div>
                  <div className="text-xs font-mono text-[#6B7280]">{u.email || u.id}</div>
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
    accounts: Array<{ loginId: string; accountType: string; currency: string; balance: number }>;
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

export function AdminTransactionsPage() {
  const [txs, setTxs] = useState<FinancialTransactionRecord[]>([]);

  const load = async () => {
    const res = await apiFetch<{ transactions: FinancialTransactionRecord[] }>('/api/admin/transactions');
    setTxs(res.transactions);
  };

  useEffect(() => {
    load().catch(() => {});
  }, []);

  const updateStatus = async (id: string, status: 'COMPLETED' | 'REJECTED') => {
    await apiFetch(`/api/admin/transactions/${id}/status`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    });
    await load();
  };

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Financial Transactions Queue</h1>
      <Surface className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-[#E5E7EB] dark:border-[#222834] text-xs uppercase text-[#6B7280]">
            <tr>
              <th className="px-4 py-3">User / Account</th>
              <th className="px-4 py-3">Type</th>
              <th className="px-4 py-3 text-right">Amount</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3 text-right">Settlement Review</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E5E7EB] dark:divide-[#222834]">
            {txs.map((tx) => (
              <tr key={tx.id}>
                <td className="px-4 py-3 text-xs font-mono">{tx.userId} · {tx.accountLoginId}</td>
                <td className="px-4 py-3 text-xs font-semibold">{tx.txType} ({tx.method})</td>
                <td className="px-4 py-3 text-right font-mono">{tx.amount.toFixed(2)} {tx.currency}</td>
                <td className="px-4 py-3"><StatusText status={tx.status} /></td>
                <td className="px-4 py-3 text-right space-x-2">
                  {(tx.status === 'PENDING' || tx.status === 'INITIATED') && (
                    <>
                      <SecondaryButton type="button" onClick={() => updateStatus(tx.id, 'COMPLETED')} className="px-2 py-1 text-xs">
                        Confirm
                      </SecondaryButton>
                      <DangerButton type="button" onClick={() => updateStatus(tx.id, 'REJECTED')} className="px-2 py-1 text-xs">
                        Reject
                      </DangerButton>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Surface>
    </div>
  );
}

export function AdminFinancialMonitoringPage() {
  const [txs, setTxs] = useState<FinancialTransactionRecord[]>([]);

  useEffect(() => {
    apiFetch<{ transactions: FinancialTransactionRecord[] }>('/api/admin/transactions')
      .then((res) => setTxs(res.transactions))
      .catch(() => {});
  }, []);

  const pending = txs.filter((t) => t.status === 'PENDING' || t.status === 'INITIATED');
  const flaggedLarge = txs.filter((t) => t.amount >= 5000);

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Financial Anomaly Monitoring</h1>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatMetric label="Total Ledger Items" value={String(txs.length)} />
        <StatMetric label="Pending Confirmations" value={String(pending.length)} tone={pending.length > 0 ? 'warning' : 'neutral'} />
        <StatMetric label="High-Value Reviews (>= $5,000)" value={String(flaggedLarge.length)} />
      </div>
      <Surface className="p-5 text-sm">
        <h2 className="font-semibold mb-3">Pending & High-Value Items</h2>
        {pending.length === 0 && flaggedLarge.length === 0 ? (
          <p className="text-[#6B7280]">No pending or high-value alerts detected.</p>
        ) : (
          <div className="space-y-2 text-xs font-mono">
            {[...pending, ...flaggedLarge].map((tx) => (
              <div key={tx.id} className="flex justify-between border-b border-[#E5E7EB] dark:border-[#222834] pb-2">
                <span>{tx.id} · {tx.txType} · {tx.accountLoginId}</span>
                <span>{tx.amount.toFixed(2)} {tx.currency} ({tx.status})</span>
              </div>
            ))}
          </div>
        )}
      </Surface>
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
                  <span className="font-semibold">{m.senderRole}:</span> {m.body}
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
    integrations: Record<string, boolean>;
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
            <StatusText status={v ? 'OK' : 'PENDING'} />
          </div>
        ))}
      </Surface>

      {diag && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <StatMetric label="Attributed Users" value={String(diag.attributionsSummary.totalAttributedUsers)} />
            <StatMetric label="Partner Referrals Connected" value={String(diag.attributionsSummary.partnerSignupsConnected)} subValue={`${diag.attributionsSummary.partnerSignupsInitiated} initiated`} />
            <StatMetric label="Paper / Reauth Bots" value={`${diag.botHealth.paperModeBots} / ${diag.botHealth.requiresReauth}`} subValue={`${diag.botHealth.running} live running`} />
            <StatMetric label="AI Queries Today" value={String(diag.aiUsageToday)} />
          </div>

          <Surface className="p-5 space-y-3">
            <h2 className="text-base font-semibold">Recent Deriv OAuth Correlation Log</h2>
            {diag.oauthAttempts.length === 0 ? (
              <p className="text-xs text-[#6B7280]">No OAuth handshakes logged yet.</p>
            ) : (
              <div className="space-y-2 text-xs font-mono">
                {diag.oauthAttempts.slice(0, 20).map((att, idx) => (
                  <div key={`${att.correlationId}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5E7EB] dark:border-[#222834] pb-2">
                    <div>
                      <span className="font-bold">{att.correlationId}</span> · {att.action} · {att.stage}
                      {att.errorCode ? ` · ${att.errorCode}` : ''}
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

