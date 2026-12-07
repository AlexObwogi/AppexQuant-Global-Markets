import React, { useEffect, useState } from 'react';
import { BookOpen, Check, Copy, ExternalLink, GraduationCap, Link2, ShieldCheck, Users } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { apiFetch } from '../../lib/api.ts';
import type { UserAttributionRecord } from '../../shared/types.ts';
import {
  FieldInput,
  PrimaryButton,
  SecondaryButton,
  StatMetric,
  StatusText,
  Surface,
} from '../../components/ui/Primitives.tsx';

export function PartnersPage() {
  const { startDerivOAuth } = useAuth();
  const [summary, setSummary] = useState<{
    attribution: UserAttributionRecord;
    affiliateConfigured: boolean;
    referredUsersCount: number;
    derivConnected: boolean;
    referralLink: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    apiFetch<typeof summary>('/api/partners/summary')
      .then(setSummary)
      .catch(() => {});
  }, []);

  const copyLink = async () => {
    if (!summary?.referralLink) return;
    await navigator.clipboard.writeText(summary.referralLink).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const launchDerivRegistration = async () => {
    setError('');
    setBusy(true);
    try {
      await startDerivOAuth('/app/partners', 'signup');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to start partner registration.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Partner & Affiliate Attribution Hub</h1>
          <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF]">
            First-touch referral tracking and official Deriv partner registration flow.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <PrimaryButton type="button" onClick={launchDerivRegistration} disabled={busy}>
            <ExternalLink className="w-4 h-4" />
            {busy ? 'Opening Deriv...' : 'Open New Deriv Account (Partner)'}
          </PrimaryButton>
          <SecondaryButton type="button" onClick={() => startDerivOAuth('/app/partners', 'connect').catch((e) => setError(e.message))}>
            <Link2 className="w-4 h-4" />
            Connect Existing Deriv
          </SecondaryButton>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 p-3 text-xs text-[#EF4444]">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatMetric
          label="Your QUANTIS Partner Code"
          value={summary?.attribution.referralCode || '—'}
          subValue="Immutable per user account"
        />
        <StatMetric
          label="Attributed Local Signups"
          value={String(summary?.referredUsersCount ?? 0)}
          subValue="Recorded first-touch referrals only"
        />
        <StatMetric
          label="Deriv Partner Verification"
          value={summary?.attribution.verificationStatus || (summary?.affiliateConfigured ? 'UNVERIFIED' : 'NOT CONNECTED')}
          subValue="Partner commission payouts remain strictly on Deriv Partner Portal"
        />
      </div>

      <Surface className="p-5 space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Users className="w-4 h-4 text-[#00B894]" />
          Your Attribution Share Link
        </div>
        <div className="flex flex-col sm:flex-row gap-2">
          <FieldInput value={summary?.referralLink || ''} readOnly className="font-mono text-xs" />
          <SecondaryButton type="button" onClick={copyLink} className="shrink-0">
            {copied ? <Check className="w-4 h-4 text-[#00B894]" /> : <Copy className="w-4 h-4" />}
            {copied ? 'Copied' : 'Copy Link'}
          </SecondaryButton>
        </div>
        <p className="text-xs text-[#6B7280] dark:text-[#9CA3AF]">
          First-touch query parameters (`affiliate_token`, `t`, `sidi`, `ca`, `utm_*`) captured on signup are preserved without overwriting existing records and are forwarded only during new Deriv account registration (`prompt=registration`).
        </p>
      </Surface>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Surface className="p-5 space-y-3">
          <h2 className="text-base font-semibold">Recorded First-Touch Attribution</h2>
          {summary?.attribution.firstTouch && Object.keys(summary.attribution.firstTouch).length > 0 ? (
            <div className="space-y-2 text-xs font-mono">
              {Object.entries(summary.attribution.firstTouch).map(([k, v]) =>
                v ? (
                  <div key={k} className="flex justify-between border-b border-[#E5E7EB] dark:border-[#222834] pb-1.5">
                    <span className="text-[#6B7280]">{k}</span>
                    <span>{v}</span>
                  </div>
                ) : null
              )}
            </div>
          ) : (
            <p className="text-xs text-[#6B7280]">Organic registration — no inbound referral query parameters recorded.</p>
          )}
        </Surface>

        <Surface className="p-5 space-y-3">
          <h2 className="text-base font-semibold">Deriv Partner Registration Status</h2>
          {summary?.attribution.derivPartnerReferral ? (
            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-[#6B7280]">Status</span>
                <StatusText status={summary.attribution.derivPartnerReferral.status} />
              </div>
              {summary.attribution.derivPartnerReferral.loginId && (
                <div className="flex items-center justify-between font-mono">
                  <span className="text-[#6B7280]">Linked Login ID</span>
                  <span>{summary.attribution.derivPartnerReferral.loginId}</span>
                </div>
              )}
              <div className="flex items-center justify-between font-mono">
                <span className="text-[#6B7280]">Tag Verification</span>
                <span>{summary.attribution.verificationStatus || 'UNVERIFIED'}</span>
              </div>
              <div className="flex items-center justify-between font-mono">
                <span className="text-[#6B7280]">Initiated</span>
                <span>{new Date(summary.attribution.derivPartnerReferral.initiatedAt).toLocaleString()}</span>
              </div>
            </div>
          ) : (
            <p className="text-xs text-[#6B7280]">
              No partner registration initiated from this account yet.
            </p>
          )}
        </Surface>
      </div>
    </div>
  );
}

const LESSONS = [
  {
    id: 'causal-backtest',
    title: 'Causal Lookback & Avoiding Look-Ahead Bias',
    summary:
      'Every Strategy Lab rule must evaluate indicators strictly on closed bars up to index i before executing on i + 1. Out-of-sample and 3-fold walk-forward splits prevent curve fitting.',
  },
  {
    id: 'no-martingale',
    title: 'Fixed-Stake Discipline vs. Martingale Blowup',
    summary:
      'Doubling stake after consecutive losses increases tail ruin exponentially during trending regimes. QUANTIS enforces fixed-stake position sizing and consecutive-loss halts server-side.',
  },
  {
    id: 'ema-rsi-confluence',
    title: 'Trend (EMA 9/21) + Momentum (RSI / MACD) Filtering',
    summary:
      'Short/medium EMA crossovers identify trend shifts, while RSI(14) avoids chasing exhausted extremes (>75 or <25) and ATR(14) scales realistic invalidation buffers.',
  },
  {
    id: 'real-vs-demo',
    title: 'Real vs. Demo Governance & Fail-Closed Limits',
    summary:
      'Always validate strategy behavior in paper/demo mode first. Real-money automation stays locked inside Risk Controls until daily loss, max stake, and cooldown limits are verified.',
  },
];

export function LearningPage() {
  const [balance, setBalance] = useState(1000);
  const [riskPct, setRiskPct] = useState(1.5);
  const [maxConsecutiveLosses, setMaxConsecutiveLosses] = useState(5);

  const recommendedStake = Number(((balance * riskPct) / 100).toFixed(2));
  const worstCaseStreakLoss = Number((recommendedStake * maxConsecutiveLosses).toFixed(2));
  const worstCaseDrawdownPct = balance > 0 ? Number(((worstCaseStreakLoss / balance) * 100).toFixed(2)) : 0;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <GraduationCap className="w-6 h-6 text-[#00B894]" />
          QUANTIS Quantitative Learning Centre
        </h1>
        <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF]">
          Practical risk mathematics, strategy engineering notes, and interactive position-sizing calibration.
        </p>
      </div>

      <Surface className="p-5 space-y-4">
        <div className="flex items-center gap-2 text-base font-semibold">
          <ShieldCheck className="w-4 h-4 text-[#00B894]" />
          Interactive Fixed-Stake & Losing-Streak Calculator
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium mb-1">Account Capital ($)</label>
            <FieldInput type="number" min={10} value={balance} onChange={(e) => setBalance(Math.max(0, Number(e.target.value)))} />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Risk Per Trade (%)</label>
            <FieldInput type="number" min={0.1} max={10} step="0.1" value={riskPct} onChange={(e) => setRiskPct(Math.max(0.1, Number(e.target.value)))} />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Consecutive Loss Cap</label>
            <FieldInput type="number" min={1} max={20} value={maxConsecutiveLosses} onChange={(e) => setMaxConsecutiveLosses(Math.max(1, Number(e.target.value)))} />
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
          <StatMetric label="Recommended Fixed Stake" value={`$${recommendedStake.toFixed(2)}`} />
          <StatMetric label="Streak Loss Cap Impact" value={`-$${worstCaseStreakLoss.toFixed(2)}`} tone="warning" />
          <StatMetric label="Bounded Streak Drawdown" value={`${worstCaseDrawdownPct.toFixed(2)}%`} />
        </div>
      </Surface>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {LESSONS.map((lesson) => (
          <Surface key={lesson.id} className="p-5 space-y-2">
            <div className="flex items-center gap-2 font-semibold text-sm">
              <BookOpen className="w-4 h-4 text-[#00B894]" />
              {lesson.title}
            </div>
            <p className="text-xs text-[#6B7280] dark:text-[#9CA3AF] leading-relaxed">{lesson.summary}</p>
          </Surface>
        ))}
      </div>
    </div>
  );
}
