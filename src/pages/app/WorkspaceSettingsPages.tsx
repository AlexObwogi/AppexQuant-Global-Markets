import React, { useEffect, useState } from 'react';
import { Bell, Check, ChevronDown, ExternalLink, Link2, RefreshCw, Shield, Unplug } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { useMarket } from '../../context/MarketContext.tsx';
import { apiFetch } from '../../lib/api.ts';
import type { NotificationRecord, PlanEntitlements, SupportTicketRecord } from '../../shared/types.ts';
import {
  DangerButton,
  FieldInput,
  PrimaryButton,
  SecondaryButton,
  StatusText,
  Surface,
  ThemeSelector,
} from '../../components/ui/Primitives.tsx';

export function ConnectionsPage() {
  const { deriv, startDerivOAuth, switchDerivAccount, syncDeriv, reauthorizeDeriv, disconnectDeriv } = useAuth();
  const { gateway: marketGateway } = useMarket();
  const [oauthConfigured, setOauthConfigured] = useState(true);
  const [oauthMeta, setOauthMeta] = useState<{
    activeRedirectUri?: string;
    registeredCallbacks?: string[];
    scopes?: string;
    droppedLegacyScopes?: string[];
    tokenEndpointAuthMethod?: string;
    affiliateConfigured?: boolean;
  }>({});
  const [showCallbacks, setShowCallbacks] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    apiFetch<{
      oauthConfigured: boolean;
      oauthConfig?: {
        activeRedirectUri?: string;
        registeredCallbacks?: string[];
        scopes?: string;
        droppedLegacyScopes?: string[];
        tokenEndpointAuthMethod?: string;
        affiliateConfigured?: boolean;
      };
    }>('/api/deriv/connection')
      .then((res) => {
        setOauthConfigured(res.oauthConfigured);
        if (res.oauthConfig) setOauthMeta(res.oauthConfig);
      })
      .catch(() => {});
  }, []);

  const connect = async (action: 'connect' | 'signup') => {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await startDerivOAuth('/app/connections', action);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to start Deriv OAuth.');
    } finally {
      setBusy(false);
    }
  };

  const handleReauthorize = async () => {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await reauthorizeDeriv('/app/connections');
      setNotice('Deriv OAuth PKCE authorization renewed cleanly.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to reauthorize Deriv.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Deriv Connection Health Centre</h1>
          <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF]">
            Connect your existing Deriv Real & Demo accounts or register a new Deriv account via partner referral.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {deriv.connected ? (
            <>
              <SecondaryButton type="button" onClick={() => syncDeriv().catch((e) => setError(e.message))}>
                <RefreshCw className="w-4 h-4" /> Sync Accounts
              </SecondaryButton>
              <SecondaryButton type="button" onClick={handleReauthorize} disabled={busy}>
                Reauthorize
              </SecondaryButton>
              <DangerButton type="button" onClick={() => disconnectDeriv()}>
                <Unplug className="w-4 h-4" /> Disconnect
              </DangerButton>
            </>
          ) : (
            <>
              <PrimaryButton type="button" onClick={() => connect('connect')} disabled={busy || !oauthConfigured}>
                <Link2 className="w-4 h-4" /> {busy ? 'Authorizing...' : 'Connect Existing Deriv Account'}
              </PrimaryButton>
              <SecondaryButton type="button" onClick={() => connect('signup')} disabled={busy || !oauthConfigured}>
                <ExternalLink className="w-4 h-4" /> Create New Deriv Account
              </SecondaryButton>
            </>
          )}
        </div>
      </div>

      {!oauthConfigured && (
        <div className="rounded-lg border border-[#F59E0B]/35 bg-[#F59E0B]/10 p-4 text-xs text-[#D97706] dark:text-[#F59E0B]">
          `DERIV_CLIENT_ID` is not currently configured in server environment variables. Live market ticks remain active; account linking requires setting `DERIV_CLIENT_ID`.
        </div>
      )}

      {!deriv.connected &&
        (deriv.status === 'EXPIRED' ||
          deriv.status === 'REQUIRES_REAUTHORIZATION' ||
          deriv.status === 'RECONNECT_REQUIRED') && (
          <div className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 p-4 text-xs text-[#EF4444] flex flex-wrap items-center justify-between gap-3">
            <span>
              Your Deriv authorization requires renewal ({deriv.status}). Automated bots and live order execution are paused until you reauthorize.
            </span>
            <SecondaryButton type="button" onClick={handleReauthorize} disabled={busy} className="text-xs px-3 py-1.5">
              Reauthorize Deriv
            </SecondaryButton>
          </div>
        )}

      {error && (
        <div className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 p-3 text-xs text-[#EF4444]">
          {error}
        </div>
      )}

      {notice && (
        <div className="rounded-lg border border-[#00B894]/35 bg-[#00B894]/10 p-3 text-xs text-[#008A6E] dark:text-[#16C784]">
          {notice}
        </div>
      )}

      {/* Subsystem Health Matrix */}
      <Surface className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5E7EB] dark:border-[#222834] pb-3">
          <div>
            <div className="text-sm font-semibold">Subsystem Diagnostics</div>
            {deriv.lastCorrelationId && (
              <div className="text-[11px] font-mono text-[#6B7280]">Last OAuth Ref: {deriv.lastCorrelationId}</div>
            )}
          </div>
          <StatusText status={deriv.status} />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          {[
            { label: 'OAuth 2.0 PKCE', state: deriv.subsystems?.oauth || deriv.status },
            { label: 'Account Discovery', state: deriv.subsystems?.accountDiscovery || 'DISCONNECTED' },
            { label: 'Execution OTP Socket', state: deriv.subsystems?.executionSocket || 'DISCONNECTED' },
            {
              label: 'Live Market Feed',
              state:
                marketGateway.state === 'CONNECTED'
                  ? 'CONNECTED'
                  : marketGateway.state || deriv.subsystems?.marketFeed || 'DISCONNECTED',
            },
          ].map((sub) => (
            <div
              key={sub.label}
              className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] px-3 py-2.5 flex items-center justify-between"
            >
              <span className="font-medium">{sub.label}</span>
              <StatusText status={sub.state} />
            </div>
          ))}
        </div>

        {deriv.lastError && (
          <div className="rounded-lg border border-[#EF4444]/30 bg-[#EF4444]/5 p-3 text-xs text-[#EF4444]">
            Last OAuth Diagnostic: {deriv.lastError}
          </div>
        )}

        <div className="pt-1 text-xs space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[#6B7280]">
              Active Callback: <span className="font-mono text-[#111827] dark:text-[#F5F7FA]">{deriv.redirectUri || oauthMeta.activeRedirectUri || '—'}</span>
            </span>
            <button
              type="button"
              onClick={() => setShowCallbacks((s) => !s)}
              className="inline-flex items-center gap-1 text-[#00B894] font-semibold hover:underline cursor-pointer"
            >
              Canonical Callback Guidance <ChevronDown className="w-3.5 h-3.5" />
            </button>
          </div>
          {oauthMeta.scopes && (
            <div className="text-[#6B7280]">
              OAuth 2.0 Scopes: <span className="font-mono text-[#111827] dark:text-[#F5F7FA]">{oauthMeta.scopes}</span>
              {oauthMeta.tokenEndpointAuthMethod && (
                <span className="ml-3">
                  Client Auth: <span className="font-mono text-[#111827] dark:text-[#F5F7FA]">{oauthMeta.tokenEndpointAuthMethod} (PKCE)</span>
                </span>
              )}
              {oauthMeta.droppedLegacyScopes && oauthMeta.droppedLegacyScopes.length > 0 && (
                <span className="ml-2 text-[#D97706] dark:text-[#F59E0B]">
                  (Filtered unsupported env scopes: {oauthMeta.droppedLegacyScopes.join(', ')})
                </span>
              )}
            </div>
          )}
          {showCallbacks && (
            <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] p-3 text-[11px] space-y-1.5">
              <div className="text-[#6B7280]">
                Register your single canonical production callback URL in Deriv App Settings (exact match, no trailing slash):
              </div>
              <div className="font-mono font-semibold text-[#111827] dark:text-[#F5F7FA]">
                {deriv.redirectUri || oauthMeta.activeRedirectUri || `${typeof window !== 'undefined' ? window.location.origin : ''}/api/auth/deriv/callback`}
              </div>
            </div>
          )}
        </div>
      </Surface>

      {/* Authorized Deriv Accounts */}
      <Surface className="p-5 space-y-4">
        <div className="flex items-center justify-between border-b border-[#E5E7EB] dark:border-[#222834] pb-3">
          <div className="text-sm font-semibold">Authorized Trading Accounts</div>
          {deriv.expiresAt && (
            <span className="text-xs font-mono text-[#6B7280]">
              Token Expires: {new Date(deriv.expiresAt).toLocaleString()}
            </span>
          )}
        </div>

        {deriv.accounts.length === 0 ? (
          <p className="text-sm text-[#6B7280]">No Deriv trading accounts authorized yet.</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {deriv.accounts.map((acc) => (
              <div
                key={acc.loginId}
                className={`rounded-lg border p-4 flex items-center justify-between gap-4 ${
                  acc.isActive
                    ? 'border-[#00B894] bg-[#00B894]/5'
                    : 'border-[#E5E7EB] dark:border-[#222834]'
                }`}
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-bold">{acc.loginId}</span>
                    <span className="text-[11px] font-bold uppercase px-1.5 py-0.5 rounded bg-[#F7F8FA] dark:bg-[#171C24]">
                      {acc.accountType}
                    </span>
                  </div>
                  <div className="mt-1 text-sm font-mono tabular-nums">
                    {acc.balance.toFixed(2)} {acc.currency}
                  </div>
                </div>
                {acc.isActive ? (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#00B894]">
                    <Check className="w-4 h-4" /> Active
                  </span>
                ) : (
                  <SecondaryButton type="button" onClick={() => switchDerivAccount(acc.loginId)} className="px-3 py-1.5 text-xs">
                    Switch Active
                  </SecondaryButton>
                )}
              </div>
            ))}
          </div>
        )}
      </Surface>
    </div>
  );
}

export function NotificationsPage() {
  const [items, setItems] = useState<NotificationRecord[]>([]);

  const load = async () => {
    const res = await apiFetch<{ notifications: NotificationRecord[] }>('/api/notifications');
    setItems(res.notifications);
  };

  useEffect(() => {
    load().catch(() => {});
  }, []);

  const markAll = async () => {
    await apiFetch('/api/notifications/read-all', { method: 'POST' });
    await load();
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Notifications</h1>
        <SecondaryButton type="button" onClick={markAll} className="text-xs">Mark All Read</SecondaryButton>
      </div>
      <div className="space-y-2">
        {items.length === 0 ? (
          <Surface className="p-6 text-sm text-[#6B7280]">No notifications yet.</Surface>
        ) : (
          items.map((n) => (
            <Surface key={n.id} className={`p-4 ${!n.read ? 'border-[#00B894]/40' : ''}`}>
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-sm">{n.title}</span>
                <span className="text-xs font-mono text-[#6B7280]">{new Date(n.createdAt).toLocaleString()}</span>
              </div>
              <p className="mt-1 text-xs text-[#6B7280] dark:text-[#9CA3AF]">{n.message}</p>
            </Surface>
          ))
        )}
      </div>
    </div>
  );
}

export function BillingPage() {
  const { subscription, refreshMe } = useAuth();
  const [plans, setPlans] = useState<PlanEntitlements[]>([]);
  const [message, setMessage] = useState('');

  useEffect(() => {
    apiFetch<{ plans: PlanEntitlements[] }>('/api/billing/plans')
      .then((res) => setPlans(res.plans))
      .catch(() => {});
  }, []);

  const selectPlan = async (planId: string) => {
    setMessage('');
    try {
      await apiFetch('/api/billing/select-plan', {
        method: 'POST',
        body: JSON.stringify({ planId }),
      });
      await refreshMe();
      setMessage(`Active plan updated to ${planId}.`);
    } catch (err: unknown) {
      setMessage(err instanceof Error ? err.message : 'Unable to switch plan.');
    }
  };

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Billing & Plan Entitlements</h1>
      {message && <div className="rounded-lg border border-[#F59E0B]/35 bg-[#F59E0B]/10 p-3 text-xs">{message}</div>}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {plans.map((p) => {
          const isCurrent = subscription?.planId === p.planId;
          return (
            <Surface key={p.planId} className={`p-5 flex flex-col justify-between ${isCurrent ? 'border-[#00B894]' : ''}`}>
              <div>
                <h2 className="font-bold text-lg">{p.name}</h2>
                <p className="text-xs text-[#6B7280] mt-1">{p.targetAudience}</p>
                <div className="mt-4 space-y-1 text-xs font-mono">
                  <div>Active Bots: {p.maxActiveBots}</div>
                  <div>Backtest Depth: {p.historicalBacktestBars} bars</div>
                  <div>Daily AI Queries: {p.aiDailyQuota}</div>
                </div>
              </div>
              <div className="mt-5">
                {isCurrent ? (
                  <span className="text-xs font-semibold text-[#00B894]">Current Plan</span>
                ) : (
                  <SecondaryButton type="button" onClick={() => selectPlan(p.planId)} className="w-full text-xs">
                    Select {p.name}
                  </SecondaryButton>
                )}
              </div>
            </Surface>
          );
        })}
      </div>
    </div>
  );
}

export function SettingsPage() {
  const { user, preferences, refreshMe, logout } = useAuth();
  const [fullName, setFullName] = useState(user?.fullName || '');
  const [country, setCountry] = useState(user?.country || 'KE');
  const [quietHoursEnabled, setQuietHoursEnabled] = useState(Boolean(preferences?.quietHoursEnabled));
  const [quietStartUtc, setQuietStartUtc] = useState(preferences?.quietStartUtc ?? 22);
  const [quietEndUtc, setQuietEndUtc] = useState(preferences?.quietEndUtc ?? 6);
  const [digestFrequency, setDigestFrequency] = useState<'IMMEDIATE' | 'HOURLY' | 'DAILY'>(
    preferences?.digestFrequency || 'IMMEDIATE'
  );
  const [notifySignals, setNotifySignals] = useState(preferences?.notifySignals ?? true);

  const [mfaSecret, setMfaSecret] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [deletePass, setDeletePass] = useState('');
  const [status, setStatus] = useState('');

  useEffect(() => {
    if (user) {
      setFullName(user.fullName || '');
      setCountry(user.country || 'KE');
    }
  }, [user]);

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch('/api/auth/profile', { method: 'PATCH', body: JSON.stringify({ fullName, country }) });
    await refreshMe();
    setStatus('Profile updated.');
  };

  const saveAlertPrefs = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch('/api/auth/preferences', {
      method: 'PATCH',
      body: JSON.stringify({
        quietHoursEnabled,
        quietStartUtc: Number(quietStartUtc),
        quietEndUtc: Number(quietEndUtc),
        digestFrequency,
        notifySignals,
      }),
    });
    await refreshMe();
    setStatus('Notification & quiet hours preferences saved.');
  };

  const restoreOnboarding = async () => {
    await apiFetch('/api/auth/preferences', {
      method: 'PATCH',
      body: JSON.stringify({ onboardingDismissed: false }),
    });
    await refreshMe();
    setStatus('Guided Onboarding checklist restored on Workspace Overview.');
  };

  const initMfa = async () => {
    const res = await apiFetch<{ secret: string }>('/api/auth/mfa/setup', { method: 'POST' });
    setMfaSecret(res.secret);
  };

  const confirmMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/auth/mfa/enable', { method: 'POST', body: JSON.stringify({ code: mfaCode }) });
      setMfaSecret('');
      setMfaCode('');
      await refreshMe();
      setStatus('Two-Factor Authentication enabled.');
    } catch (err: unknown) {
      setStatus(err instanceof Error ? err.message : 'Invalid TOTP code.');
    }
  };

  const deleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch('/api/auth/account', { method: 'DELETE', body: JSON.stringify({ password: deletePass }) });
    await logout();
  };

  return (
    <div className="max-w-3xl space-y-6">
      <h1 className="text-2xl font-bold">Account Settings & Security</h1>
      {status && <div className="rounded-lg border border-[#00B894]/35 bg-[#00B894]/10 p-3 text-xs text-[#00B894]">{status}</div>}

      <Surface className="p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold">Profile & Appearance</h2>
          {preferences?.onboardingDismissed && (
            <SecondaryButton type="button" onClick={restoreOnboarding} className="text-xs px-3 py-1">
              Show Onboarding Guide
            </SecondaryButton>
          )}
        </div>
        <div className="flex items-center justify-between">
          <span className="text-sm">Theme Mode</span>
          <ThemeSelector syncBackend />
        </div>
        <form onSubmit={saveProfile} className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
          <div>
            <label className="block text-xs font-medium mb-1">Full Name</label>
            <FieldInput value={fullName} onChange={(e) => setFullName(e.target.value)} />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Country Code</label>
            <FieldInput value={country} onChange={(e) => setCountry(e.target.value)} />
          </div>
          <div className="sm:col-span-2">
            <PrimaryButton type="submit">Save Profile</PrimaryButton>
          </div>
        </form>
      </Surface>

      <Surface className="p-6 space-y-4">
        <h2 className="text-base font-semibold flex items-center gap-2">
          <Bell className="w-4 h-4 text-[#00B894]" />
          Alert Delivery & Quiet Hours (UTC)
        </h2>
        <form onSubmit={saveAlertPrefs} className="space-y-4">
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={notifySignals}
                onChange={(e) => setNotifySignals(e.target.checked)}
                className="accent-[#00B894]"
              />
              <span>Deliver Market Signal Lifecycle Notifications</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={quietHoursEnabled}
                onChange={(e) => setQuietHoursEnabled(e.target.checked)}
                className="accent-[#00B894]"
              />
              <span>Enable Alert Quiet Hours</span>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium mb-1">Quiet Start (UTC Hour)</label>
              <FieldInput type="number" min={0} max={23} value={quietStartUtc} onChange={(e) => setQuietStartUtc(Number(e.target.value))} />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Quiet End (UTC Hour)</label>
              <FieldInput type="number" min={0} max={23} value={quietEndUtc} onChange={(e) => setQuietEndUtc(Number(e.target.value))} />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Digest Cadence</label>
              <select
                value={digestFrequency}
                onChange={(e) => setDigestFrequency(e.target.value as 'IMMEDIATE' | 'HOURLY' | 'DAILY')}
                className="w-full rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-white dark:bg-[#0B0E11] px-3 py-2 text-sm"
              >
                <option value="IMMEDIATE">Immediate</option>
                <option value="HOURLY">Hourly Digest</option>
                <option value="DAILY">Daily Digest</option>
              </select>
            </div>
          </div>
          <PrimaryButton type="submit">Save Alert Preferences</PrimaryButton>
        </form>
      </Surface>

      <Surface className="p-6 space-y-4">
        <h2 className="text-base font-semibold flex items-center gap-2">
          <Shield className="w-4 h-4 text-[#00B894]" /> Two-Factor Authentication (TOTP)
        </h2>
        <p className="text-xs text-[#6B7280]">Status: {user?.mfaEnabled ? 'Enabled' : 'Disabled'}</p>
        {!user?.mfaEnabled && !mfaSecret && (
          <SecondaryButton type="button" onClick={initMfa}>Set Up Authenticator App</SecondaryButton>
        )}
        {mfaSecret && (
          <form onSubmit={confirmMfa} className="space-y-3">
            <div className="rounded bg-[#F7F8FA] dark:bg-[#0B0E11] p-3 font-mono text-xs">
              Secret Key: {mfaSecret}
            </div>
            <FieldInput value={mfaCode} onChange={(e) => setMfaCode(e.target.value)} placeholder="Enter 6-digit authenticator code" required />
            <PrimaryButton type="submit">Verify & Enable MFA</PrimaryButton>
          </form>
        )}
      </Surface>

      <Surface className="p-6 space-y-3 border-[#EF4444]/30">
        <h2 className="text-base font-semibold text-[#EF4444]">Delete Account</h2>
        <p className="text-xs text-[#6B7280]">Permanently remove your QUANTIS profile, strategies, and credentials.</p>
        <form onSubmit={deleteAccount} className="flex flex-wrap gap-3">
          <FieldInput
            type="password"
            value={deletePass}
            onChange={(e) => setDeletePass(e.target.value)}
            placeholder="Confirm password"
            className="max-w-xs"
            required
          />
          <DangerButton type="submit">Delete Account</DangerButton>
        </form>
      </Surface>
    </div>
  );
}

export function SupportPage() {
  const [tickets, setTickets] = useState<SupportTicketRecord[]>([]);
  const [subject, setSubject] = useState('');
  const [category, setCategory] = useState('Trading & Execution');
  const [message, setMessage] = useState('');

  const load = async () => {
    const res = await apiFetch<{ tickets: SupportTicketRecord[] }>('/api/support/tickets');
    setTickets(res.tickets);
  };

  useEffect(() => {
    load().catch(() => {});
  }, []);

  const submitTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch('/api/support/tickets', {
      method: 'POST',
      body: JSON.stringify({ subject, category, message }),
    });
    setSubject('');
    setMessage('');
    await load();
  };

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Support Center</h1>
      <Surface className="p-6">
        <form onSubmit={submitTicket} className="space-y-3">
          <FieldInput value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Ticket subject" required />
          <FieldInput value={category} onChange={(e) => setCategory(e.target.value)} placeholder="Category" required />
          <textarea
            rows={3}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Describe your issue..."
            required
            className="w-full rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-white dark:bg-[#0B0E11] px-3 py-2 text-sm"
          />
          <PrimaryButton type="submit">Submit Ticket</PrimaryButton>
        </form>
      </Surface>

      <div className="space-y-3">
        {tickets.map((t) => (
          <Surface key={t.id} className="p-4">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-sm">{t.subject}</span>
              <StatusText status={t.status} />
            </div>
            <div className="mt-2 space-y-1 text-xs text-[#6B7280]">
              {t.messages.map((m) => (
                <div key={m.id}>
                  <span className="font-semibold">{m.senderRole}:</span> {m.body}
                </div>
              ))}
            </div>
          </Surface>
        ))}
      </div>
    </div>
  );
}
