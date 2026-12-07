import React, { useEffect, useMemo, useState } from 'react';
import { Bell, Cpu, Grid, Radar, TrendingUp } from 'lucide-react';
import {
  computeAdvancedDigitAnalytics,
  computeBreakevenWinRatePct,
  evaluateDigitSequencePattern,
  type DigitAnalyticsSummary,
  type DigitContractEdgeCandidate,
} from '../../shared/digitAnalytics.ts';
import type { DerivProposalQuote, QuantisContractType } from '../../shared/types.ts';

type AnalysisTab = 'SCANNER_MOMENTUM' | 'MARKOV' | 'PATTERNS' | 'TRIGGERS';
type EdgeFilter = 'ALL' | 'OVER_UNDER' | 'MATCH_DIFF' | 'PARITY';
type TriggerRuleType = 'PARITY_STREAK' | 'DIGIT_DROUGHT' | 'DIGIT_HOT_PCT' | 'DIGIT_COLD_PCT';

interface LocalScannerRule {
  id: string;
  ruleType: TriggerRuleType;
  targetDigit: number;
  threshold: number;
  suggestedContract: QuantisContractType;
  enabled: boolean;
}

interface AdvancedDigitAnalysisToolsProps {
  digitAnalytics: DigitAnalyticsSummary;
  analyticsBarrier: number;
  onChangeBarrier: (barrier: number) => void;
  onSelectContract: (contractType: QuantisContractType, barrier?: string) => void;
  currentProposal?: DerivProposalQuote | null;
  currentStake: number;
}

export function AdvancedDigitAnalysisTools({
  digitAnalytics,
  analyticsBarrier,
  onChangeBarrier,
  onSelectContract,
  currentProposal,
  currentStake,
}: AdvancedDigitAnalysisToolsProps) {
  const [activeTab, setActiveTab] = useState<AnalysisTab>('SCANNER_MOMENTUM');
  const [edgeFilter, setEdgeFilter] = useState<EdgeFilter>('ALL');
  const [patternQuery, setPatternQuery] = useState<string>('EEO');
  const [selectedFromDigit, setSelectedFromDigit] = useState<number | null>(null);
  const [alertRules, setAlertRules] = useState<LocalScannerRule[]>([
    {
      id: 'rule_parity_5',
      ruleType: 'PARITY_STREAK',
      targetDigit: 0,
      threshold: 5,
      suggestedContract: 'DIGITEVEN',
      enabled: true,
    },
    {
      id: 'rule_drought_20',
      ruleType: 'DIGIT_DROUGHT',
      targetDigit: 9,
      threshold: 20,
      suggestedContract: 'DIGITDIFF',
      enabled: true,
    },
  ]);

  const [newRuleType, setNewRuleType] = useState<TriggerRuleType>('PARITY_STREAK');
  const [newRuleDigit, setNewRuleDigit] = useState<number>(8);
  const [newRuleThreshold, setNewRuleThreshold] = useState<number>(4);

  const advanced = useMemo(
    () => computeAdvancedDigitAnalytics(digitAnalytics, analyticsBarrier),
    [digitAnalytics, analyticsBarrier]
  );

  // Sync pattern default on first load if user hasn't typed yet? Keep user control predictable.
  const patternResult = useMemo(
    () => evaluateDigitSequencePattern(digitAnalytics.points, patternQuery, analyticsBarrier),
    [digitAnalytics.points, patternQuery, analyticsBarrier]
  );

  const activeFromDigit =
    selectedFromDigit !== null
      ? selectedFromDigit
      : digitAnalytics.latestDigit !== null
        ? digitAnalytics.latestDigit
        : 0;

  const activeTransitionRow =
    advanced.transitionMatrix.find((r) => r.fromDigit === activeFromDigit) ||
    advanced.transitionMatrix[0];

  const quoteBreakevenPct = useMemo(() => {
    if (!currentProposal) return null;
    return computeBreakevenWinRatePct(currentProposal.askPrice || currentStake, currentProposal.payout);
  }, [currentProposal, currentStake]);

  const filteredEdges = useMemo(() => {
    return advanced.contractEdges.filter((item) => {
      if (edgeFilter === 'OVER_UNDER') {
        return item.contractType === 'DIGITOVER' || item.contractType === 'DIGITUNDER';
      }
      if (edgeFilter === 'MATCH_DIFF') {
        return item.contractType === 'DIGITMATCH' || item.contractType === 'DIGITDIFF';
      }
      if (edgeFilter === 'PARITY') {
        return item.contractType === 'DIGITEVEN' || item.contractType === 'DIGITODD';
      }
      return true;
    });
  }, [advanced.contractEdges, edgeFilter]);

  // Evaluate local browser scanner rules strictly against live tick analytics
  const evaluatedRules = useMemo(() => {
    return alertRules.map((rule) => {
      let triggered = false;
      let detail = 'Waiting for condition...';
      let autoContract: QuantisContractType = rule.suggestedContract;
      let autoBarrier: string | undefined = String(rule.targetDigit);

      if (!rule.enabled || digitAnalytics.sampleSizeActual === 0) {
        return { ...rule, triggered: false, detail: rule.enabled ? 'Awaiting ticks...' : 'Paused', autoContract, autoBarrier };
      }

      if (rule.ruleType === 'PARITY_STREAK') {
        const len = digitAnalytics.parityStreak.length;
        const cur = digitAnalytics.parityStreak.current;
        triggered = cur !== 'NONE' && len >= rule.threshold;
        autoContract = cur === 'EVEN' ? 'DIGITODD' : 'DIGITEVEN';
        autoBarrier = undefined;
        detail =
          cur === 'NONE'
            ? 'No parity ticks yet'
            : `Current streak: ${cur} × ${len} (threshold ${rule.threshold})`;
      } else if (rule.ruleType === 'DIGIT_DROUGHT') {
        const deep = advanced.deepStats.find((d) => d.digit === rule.targetDigit);
        const gap = deep?.ticksSinceLastSeen ?? digitAnalytics.sampleSizeActual;
        triggered = gap >= rule.threshold;
        autoContract = 'DIGITMATCH';
        autoBarrier = String(rule.targetDigit);
        detail = `Digit ${rule.targetDigit} unseen for ${gap} ticks (threshold ${rule.threshold})`;
      } else if (rule.ruleType === 'DIGIT_HOT_PCT') {
        const deep = advanced.deepStats.find((d) => d.digit === rule.targetDigit);
        const pct = deep?.pct ?? 0;
        triggered = pct >= rule.threshold;
        autoContract = 'DIGITDIFF';
        autoBarrier = String(rule.targetDigit);
        detail = `Digit ${rule.targetDigit} at ${pct.toFixed(1)}% (threshold ≥ ${rule.threshold}%)`;
      } else if (rule.ruleType === 'DIGIT_COLD_PCT') {
        const deep = advanced.deepStats.find((d) => d.digit === rule.targetDigit);
        const pct = deep?.pct ?? 0;
        triggered = pct <= rule.threshold;
        autoContract = 'DIGITDIFF';
        autoBarrier = String(rule.targetDigit);
        detail = `Digit ${rule.targetDigit} at ${pct.toFixed(1)}% (threshold ≤ ${rule.threshold}%)`;
      }

      return { ...rule, triggered, detail, autoContract, autoBarrier };
    });
  }, [alertRules, digitAnalytics, advanced.deepStats]);

  const triggeredCount = evaluatedRules.filter((r) => r.triggered).length;

  // Keep selectedFromDigit aligned when latestDigit initializes on symbol change
  useEffect(() => {
    setSelectedFromDigit(null);
  }, [digitAnalytics.symbol]);

  const addScannerRule = () => {
    const suggested: QuantisContractType =
      newRuleType === 'PARITY_STREAK'
        ? 'DIGITEVEN'
        : newRuleType === 'DIGIT_DROUGHT'
          ? 'DIGITMATCH'
          : 'DIGITDIFF';
    setAlertRules((prev) => [
      ...prev,
      {
        id: `rule_${Date.now()}`,
        ruleType: newRuleType,
        targetDigit: newRuleDigit,
        threshold: Math.max(1, newRuleThreshold),
        suggestedContract: suggested,
        enabled: true,
      },
    ]);
  };

  if (digitAnalytics.sampleSizeActual === 0) {
    return null;
  }

  return (
    <div className="pt-3 border-t border-[#E5E7EB] dark:border-[#222834] space-y-4">
      {/* Statistical Diagnostics Header Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs font-mono">
        <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] p-2.5">
          <div className="text-[10px] font-sans text-[#6B7280] dark:text-[#9CA3AF]">
            Chi-Square Uniformity (df=9)
          </div>
          <div className="mt-0.5 flex items-baseline justify-between gap-1">
            <span className="font-bold">χ² = {advanced.uniformity.chiSquare.toFixed(2)}</span>
            <span
              className={`text-[10px] font-semibold ${
                advanced.uniformity.uniformityState === 'SIGNIFICANT_SKEW'
                  ? 'text-[#00B894]'
                  : advanced.uniformity.uniformityState === 'MILD_SKEW'
                    ? 'text-[#D97706] dark:text-[#F59E0B]'
                    : 'text-[#6B7280]'
              }`}
            >
              {advanced.uniformity.uniformityState.replace('_', ' ')}
            </span>
          </div>
        </div>

        <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] p-2.5">
          <div className="text-[10px] font-sans text-[#6B7280] dark:text-[#9CA3AF]">
            Shannon Entropy (max 3.322)
          </div>
          <div className="mt-0.5 font-bold">
            {advanced.uniformity.shannonEntropyBits.toFixed(3)} bits
          </div>
        </div>

        <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] p-2.5">
          <div className="text-[10px] font-sans text-[#6B7280] dark:text-[#9CA3AF]">
            Consecutive Digit Repeats
          </div>
          <div className="mt-0.5 flex items-baseline justify-between gap-1">
            <span className="font-bold">{advanced.uniformity.repeatRatePct.toFixed(1)}%</span>
            <span className="text-[10px] text-[#6B7280]">
              Max {advanced.uniformity.longestRepeatRun}× (vs 10%)
            </span>
          </div>
        </div>

        <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] p-2.5">
          <div className="text-[10px] font-sans text-[#6B7280] dark:text-[#9CA3AF]">
            Longest Parity Runs (Sample)
          </div>
          <div className="mt-0.5 font-bold">
            E × {digitAnalytics.parityStreak.longestEven} · O × {digitAnalytics.parityStreak.longestOdd}
          </div>
        </div>
      </div>

      {quoteBreakevenPct !== null && currentProposal && (
        <div className="rounded-lg border border-[#00B894]/30 bg-[#00B894]/8 px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
          <span>
            Active Order Proposal Breakeven Win Rate:{' '}
            <strong className="font-mono text-[#008A6E] dark:text-[#16C784]">
              {quoteBreakevenPct.toFixed(2)}%
            </strong>{' '}
            <span className="text-[#6B7280] dark:text-[#9CA3AF]">
              (Ask {currentProposal.askPrice.toFixed(2)} / Payout {currentProposal.payout.toFixed(2)} {currentProposal.currency})
            </span>
          </span>
          <span className="text-[11px] text-[#6B7280] dark:text-[#9CA3AF]">
            Sample stats reflect past ticks only — compare empirically before buying.
          </span>
        </div>
      )}

      {/* Analysis Tool Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[#E5E7EB] dark:border-[#222834] pb-2.5">
        {(
          [
            { key: 'SCANNER_MOMENTUM', label: 'Edge Scanner & Gaps', Icon: TrendingUp },
            { key: 'MARKOV', label: 'Markov Matrix (10×10)', Icon: Grid },
            { key: 'PATTERNS', label: 'Pattern & Streak Matcher', Icon: Cpu },
            {
              key: 'TRIGGERS',
              label: triggeredCount > 0 ? `Scanner Triggers (${triggeredCount})` : 'Scanner Triggers',
              Icon: Bell,
            },
          ] as Array<{ key: AnalysisTab; label: string; Icon: React.ComponentType<{ className?: string }> }>
        ).map(({ key, label, Icon }) => {
          const active = activeTab === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => setActiveTab(key)}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium cursor-pointer border transition-colors ${
                active
                  ? 'border-[#00B894] bg-[#00B894] text-white dark:text-[#0B0E11] font-semibold'
                  : 'border-[#E5E7EB] dark:border-[#222834] text-[#6B7280] dark:text-[#9CA3AF] hover:border-[#00B894]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: Edge Scanner & Per-Digit Deep Gaps / Momentum */}
      {activeTab === 'SCANNER_MOMENTUM' && (
        <div className="space-y-4">
          {/* Empirical Contract Edge Scanner */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold flex items-center gap-1.5">
                  <Radar className="w-3.5 h-3.5 text-[#00B894]" />
                  Empirical Digit Contract Scanner ({digitAnalytics.sampleSizeActual}t window)
                </h3>
                <p className="text-[11px] text-[#6B7280] dark:text-[#9CA3AF]">
                  Ranks contracts by observed sample hit rate minus uniform theoretical probability. Click any row to load into Order Ticket.
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5 text-[11px]">
                {(
                  [
                    { key: 'ALL', label: 'All' },
                    { key: 'OVER_UNDER', label: 'Over / Under' },
                    { key: 'MATCH_DIFF', label: 'Matches / Differs' },
                    { key: 'PARITY', label: 'Even / Odd' },
                  ] as Array<{ key: EdgeFilter; label: string }>
                ).map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setEdgeFilter(f.key)}
                    className={`rounded px-2 py-0.5 font-medium cursor-pointer border ${
                      edgeFilter === f.key
                        ? 'border-[#00B894] bg-[#00B894]/12 text-[#008A6E] dark:text-[#16C784]'
                        : 'border-[#E5E7EB] dark:border-[#222834] text-[#6B7280]'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto rounded-lg border border-[#E5E7EB] dark:border-[#222834]">
              <table className="w-full text-left text-xs font-mono">
                <thead className="bg-[#F7F8FA] dark:bg-[#0B0E11] border-b border-[#E5E7EB] dark:border-[#222834] text-[10px] uppercase text-[#6B7280]">
                  <tr>
                    <th className="py-2 px-3">Contract</th>
                    <th className="py-2 px-3 text-right">Observed %</th>
                    <th className="py-2 px-3 text-right">Uniform %</th>
                    <th className="py-2 px-3 text-right">Delta</th>
                    <th className="py-2 px-3 hidden sm:table-cell font-sans">Sample Observation</th>
                    <th className="py-2 px-3 text-right">Ticket</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E7EB] dark:divide-[#222834]">
                  {filteredEdges.slice(0, 8).map((c: DigitContractEdgeCandidate) => (
                    <tr
                      key={c.id}
                      className="hover:bg-[#F7F8FA]/70 dark:hover:bg-[#161B23]/70 transition-colors"
                    >
                      <td className="py-2 px-3 font-semibold">{c.label}</td>
                      <td className="py-2 px-3 text-right tabular-nums font-bold">
                        {c.empiricalWinPct.toFixed(1)}%
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums text-[#6B7280]">
                        {c.theoreticalWinPct.toFixed(1)}%
                      </td>
                      <td
                        className={`py-2 px-3 text-right tabular-nums font-semibold ${
                          c.edgeDeltaPct > 0
                            ? 'text-[#00B894]'
                            : c.edgeDeltaPct < 0
                              ? 'text-[#EF4444]'
                              : 'text-[#6B7280]'
                        }`}
                      >
                        {c.edgeDeltaPct >= 0 ? '+' : ''}
                        {c.edgeDeltaPct.toFixed(2)}%
                      </td>
                      <td className="py-2 px-3 hidden sm:table-cell font-sans text-[11px] text-[#6B7280] dark:text-[#9CA3AF]">
                        {c.rationale}
                      </td>
                      <td className="py-2 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            if (c.barrier !== undefined) onChangeBarrier(Number(c.barrier));
                            onSelectContract(c.contractType, c.barrier);
                          }}
                          className="rounded border border-[#00B894]/40 px-2 py-0.5 text-[11px] font-sans font-semibold text-[#008A6E] dark:text-[#16C784] hover:bg-[#00B894]/10 cursor-pointer"
                        >
                          Load
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Per-Digit Gaps, Droughts, Z-Score & Momentum Table */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between text-xs">
              <span className="font-semibold">Per-Digit Droughts, Z-Score &amp; 25-Tick Momentum</span>
              <span className="text-[11px] text-[#6B7280]">
                Δ25 = Recent 25t % − Full Window % · Click digit to set barrier
              </span>
            </div>
            <div className="overflow-x-auto rounded-lg border border-[#E5E7EB] dark:border-[#222834]">
              <table className="w-full text-left text-xs font-mono">
                <thead className="bg-[#F7F8FA] dark:bg-[#0B0E11] border-b border-[#E5E7EB] dark:border-[#222834] text-[10px] uppercase text-[#6B7280]">
                  <tr>
                    <th className="py-2 px-2.5">Digit</th>
                    <th className="py-2 px-2.5 text-right">Full %</th>
                    <th className="py-2 px-2.5 text-right">25t %</th>
                    <th className="py-2 px-2.5 text-right">Δ25</th>
                    <th className="py-2 px-2.5 text-right">Z-Score</th>
                    <th className="py-2 px-2.5 text-right">Last Seen</th>
                    <th className="py-2 px-2.5 text-right">Avg Gap</th>
                    <th className="py-2 px-2.5 text-right">Max Gap</th>
                    <th className="py-2 px-2.5 text-right">Regime</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E7EB] dark:divide-[#222834]">
                  {advanced.deepStats.map((row) => {
                    const isCurrent = row.digit === digitAnalytics.latestDigit;
                    return (
                      <tr
                        key={row.digit}
                        onClick={() => {
                          onChangeBarrier(row.digit);
                          onSelectContract(
                            row.status === 'HOT' ? 'DIGITOVER' : 'DIGITDIFF',
                            String(row.digit)
                          );
                        }}
                        className={`cursor-pointer hover:bg-[#F7F8FA] dark:hover:bg-[#161B23] ${
                          isCurrent ? 'bg-[#00B894]/8' : ''
                        }`}
                      >
                        <td className="py-1.5 px-2.5 font-bold">
                          {row.digit}
                          {isCurrent && (
                            <span className="ml-1.5 text-[10px] text-[#00B894]">NOW</span>
                          )}
                        </td>
                        <td className="py-1.5 px-2.5 text-right tabular-nums">{row.pct.toFixed(1)}%</td>
                        <td className="py-1.5 px-2.5 text-right tabular-nums">{row.recent25Pct.toFixed(1)}%</td>
                        <td
                          className={`py-1.5 px-2.5 text-right tabular-nums font-semibold ${
                            row.momentumDeltaPct > 0
                              ? 'text-[#00B894]'
                              : row.momentumDeltaPct < 0
                                ? 'text-[#EF4444]'
                                : 'text-[#6B7280]'
                          }`}
                        >
                          {row.momentumDeltaPct >= 0 ? '+' : ''}
                          {row.momentumDeltaPct.toFixed(1)}%
                        </td>
                        <td
                          className={`py-1.5 px-2.5 text-right tabular-nums ${
                            row.zScore >= 1.25
                              ? 'text-[#00B894] font-semibold'
                              : row.zScore <= -1.25
                                ? 'text-[#EF4444] font-semibold'
                                : 'text-[#6B7280]'
                          }`}
                        >
                          {row.zScore >= 0 ? '+' : ''}
                          {row.zScore.toFixed(2)}
                        </td>
                        <td className="py-1.5 px-2.5 text-right tabular-nums">
                          {row.ticksSinceLastSeen === null
                            ? `>${digitAnalytics.sampleSizeActual}t`
                            : row.ticksSinceLastSeen === 0
                              ? '0t (Now)'
                              : `${row.ticksSinceLastSeen}t ago`}
                        </td>
                        <td className="py-1.5 px-2.5 text-right tabular-nums text-[#6B7280]">
                          {row.avgGap !== null ? `${row.avgGap.toFixed(1)}t` : '—'}
                        </td>
                        <td className="py-1.5 px-2.5 text-right tabular-nums">{row.maxGap}t</td>
                        <td className="py-1.5 px-2.5 text-right">
                          <span
                            className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              row.status === 'HOT'
                                ? 'bg-[#00B894]/15 text-[#008A6E] dark:text-[#16C784]'
                                : row.status === 'COLD'
                                  ? 'bg-[#EF4444]/15 text-[#EF4444]'
                                  : 'bg-[#6B7280]/15 text-[#6B7280]'
                            }`}
                          >
                            {row.status}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Markov 10x10 Digit Transition Matrix */}
      {activeTab === 'MARKOV' && (
        <div className="space-y-3">
          {/* Selected / Current Digit Conditional Follow-Up Banner */}
          <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <span className="font-semibold">
                  Conditional Follow-Up After Digit{' '}
                  <span className="font-mono text-[#00B894]">{activeFromDigit}</span>
                </span>
                <span className="ml-2 text-[11px] font-mono text-[#6B7280]">
                  ({activeTransitionRow.totalFrom} observed transitions in window
                  {digitAnalytics.latestDigit === activeFromDigit ? ' · ACTIVE CURRENT DIGIT' : ''})
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSelectedFromDigit(null)}
                className="text-[11px] text-[#00B894] hover:underline cursor-pointer"
              >
                Follow Live Digit ({digitAnalytics.latestDigit ?? '—'})
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center font-mono text-xs">
              <div className="rounded border border-[#E5E7EB] dark:border-[#222834] p-2">
                <div className="text-[10px] text-[#6B7280]">NEXT OVER &gt;{analyticsBarrier}</div>
                <div className="font-bold text-[#00B894]">{activeTransitionRow.nextOverPct.toFixed(1)}%</div>
              </div>
              <div className="rounded border border-[#E5E7EB] dark:border-[#222834] p-2">
                <div className="text-[10px] text-[#6B7280]">NEXT UNDER &lt;{analyticsBarrier}</div>
                <div className="font-bold text-[#EF4444]">{activeTransitionRow.nextUnderPct.toFixed(1)}%</div>
              </div>
              <div className="rounded border border-[#E5E7EB] dark:border-[#222834] p-2">
                <div className="text-[10px] text-[#6B7280]">NEXT EVEN</div>
                <div className="font-bold text-[#00B894]">{activeTransitionRow.nextEvenPct.toFixed(1)}%</div>
              </div>
              <div className="rounded border border-[#E5E7EB] dark:border-[#222834] p-2">
                <div className="text-[10px] text-[#6B7280]">NEXT ODD</div>
                <div className="font-bold text-[#D97706] dark:text-[#F59E0B]">
                  {activeTransitionRow.nextOddPct.toFixed(1)}%
                </div>
              </div>
              <div className="rounded border border-[#E5E7EB] dark:border-[#222834] p-2">
                <div className="text-[10px] text-[#6B7280]">TOP NEXT DIGIT</div>
                <div className="font-bold">
                  {activeTransitionRow.topNextDigits.length > 0
                    ? activeTransitionRow.topNextDigits.join(', ')
                    : '—'}
                </div>
              </div>
            </div>
          </div>

          {/* 10x10 Transition Heatmap */}
          <div className="overflow-x-auto rounded-lg border border-[#E5E7EB] dark:border-[#222834]">
            <table className="w-full text-center text-[11px] font-mono">
              <thead className="bg-[#F7F8FA] dark:bg-[#0B0E11] border-b border-[#E5E7EB] dark:border-[#222834] text-[#6B7280]">
                <tr>
                  <th className="py-1.5 px-2 text-left">From ↓ / Next →</th>
                  {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => (
                    <th key={d} className="py-1.5 px-1.5">
                      {d}
                    </th>
                  ))}
                  <th className="py-1.5 px-2 text-right">n</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E7EB] dark:divide-[#222834]">
                {advanced.transitionMatrix.map((row) => {
                  const isActiveRow = row.fromDigit === activeFromDigit;
                  return (
                    <tr
                      key={row.fromDigit}
                      onClick={() => setSelectedFromDigit(row.fromDigit)}
                      className={`cursor-pointer ${
                        isActiveRow
                          ? 'bg-[#00B894]/12 ring-1 ring-inset ring-[#00B894]/50'
                          : 'hover:bg-[#F7F8FA] dark:hover:bg-[#161B23]'
                      }`}
                    >
                      <td className="py-1.5 px-2 text-left font-bold whitespace-nowrap">
                        {row.fromDigit}
                        {digitAnalytics.latestDigit === row.fromDigit && (
                          <span className="ml-1 text-[9px] text-[#00B894]">LIVE</span>
                        )}
                      </td>
                      {row.cells.map((cell) => {
                        const intensity =
                          row.totalFrom > 0 ? Math.min(0.45, (cell.pct / 30) * 0.35) : 0;
                        const isTop = row.topNextDigits.includes(cell.toDigit);
                        return (
                          <td
                            key={cell.toDigit}
                            title={`P(${cell.toDigit} | ${row.fromDigit}) = ${cell.pct}% (${cell.count}/${row.totalFrom})`}
                            className={`py-1.5 px-1.5 tabular-nums ${
                              isTop ? 'font-bold text-[#008A6E] dark:text-[#16C784]' : ''
                            }`}
                            style={{
                              backgroundColor:
                                cell.count > 0
                                  ? `rgba(0, 184, 148, ${intensity.toFixed(2)})`
                                  : undefined,
                            }}
                          >
                            {row.totalFrom > 0 ? `${cell.pct.toFixed(0)}%` : '—'}
                          </td>
                        );
                      })}
                      <td className="py-1.5 px-2 text-right text-[#6B7280]">{row.totalFrom}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: Custom Sequence Pattern Matcher & Parity Streak Reversal Table */}
      {activeTab === 'PATTERNS' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Sequence Matcher */}
          <div className="lg:col-span-6 rounded-lg border border-[#E5E7EB] dark:border-[#222834] p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold">Custom Sequence Follow-Up Analyzer</div>
              <div className="flex flex-wrap gap-1 text-[10px]">
                <button
                  type="button"
                  onClick={() => {
                    const last2 = digitAnalytics.last20Digits.slice(-2).map((d) => d.digit).join('');
                    if (last2) setPatternQuery(last2);
                  }}
                  className="rounded border border-[#E5E7EB] dark:border-[#222834] px-2 py-0.5 hover:border-[#00B894] cursor-pointer"
                >
                  Use Last 2 Digits
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const last3P = digitAnalytics.last20Digits
                      .slice(-3)
                      .map((d) => (d.parity === 'EVEN' ? 'E' : 'O'))
                      .join('');
                    if (last3P) setPatternQuery(last3P);
                  }}
                  className="rounded border border-[#E5E7EB] dark:border-[#222834] px-2 py-0.5 hover:border-[#00B894] cursor-pointer"
                >
                  Use Last 3 Parity
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                aria-label="Sequence Pattern Query"
                value={patternQuery}
                onChange={(e) => setPatternQuery(e.target.value)}
                placeholder="e.g. 73, 8,9, EEO, RRF"
                className="flex-1 rounded-md border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] px-2.5 py-1.5 text-xs font-mono"
              />
              <span className="text-[11px] font-mono text-[#6B7280]">
                {patternResult.valid ? `${patternResult.occurrences} matches` : 'Invalid'}
              </span>
            </div>

            {!patternResult.valid ? (
              <div className="text-xs text-[#EF4444]">{patternResult.error}</div>
            ) : patternResult.occurrences === 0 ? (
              <div className="text-xs text-[#6B7280]">
                Pattern <span className="font-mono font-semibold">{patternResult.normalizedTokens.join(' → ')}</span> did not occur in the current {digitAnalytics.sampleSizeActual}-tick window.
              </div>
            ) : (
              <div className="space-y-3">
                <div className="text-[11px] text-[#6B7280]">
                  After <span className="font-mono font-semibold">{patternResult.normalizedTokens.join(' → ')}</span> ({patternResult.occurrences}×):
                </div>
                <div className="grid grid-cols-3 gap-2 text-center font-mono text-xs">
                  <div className="rounded bg-[#00B894]/10 p-1.5">
                    <div className="text-[10px] text-[#6B7280]">NEXT OVER &gt;{analyticsBarrier}</div>
                    <div className="font-bold text-[#00B894]">{patternResult.nextOverPct.toFixed(1)}%</div>
                  </div>
                  <div className="rounded bg-[#EF4444]/10 p-1.5">
                    <div className="text-[10px] text-[#6B7280]">NEXT UNDER &lt;{analyticsBarrier}</div>
                    <div className="font-bold text-[#EF4444]">{patternResult.nextUnderPct.toFixed(1)}%</div>
                  </div>
                  <div className="rounded bg-[#F59E0B]/10 p-1.5">
                    <div className="text-[10px] text-[#6B7280]">EVEN / ODD</div>
                    <div className="font-bold">
                      {patternResult.nextEvenPct.toFixed(0)}% / {patternResult.nextOddPct.toFixed(0)}%
                    </div>
                  </div>
                </div>
                <div className="grid grid-cols-5 gap-1.5 font-mono text-[11px] text-center">
                  {patternResult.nextDigitBins.map((b) => (
                    <div
                      key={b.digit}
                      className="rounded border border-[#E5E7EB] dark:border-[#222834] p-1"
                    >
                      <div className="font-bold">{b.digit}</div>
                      <div className="text-[#6B7280]">{b.pct.toFixed(0)}%</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Parity Streak Reversal Empirical Table */}
          <div className="lg:col-span-6 rounded-lg border border-[#E5E7EB] dark:border-[#222834] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold">Parity Streak Reversal History</span>
              <span className="font-mono text-[11px] text-[#00B894]">
                Active: {digitAnalytics.parityStreak.current} × {digitAnalytics.parityStreak.length}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono">
                <thead className="border-b border-[#E5E7EB] dark:border-[#222834] text-[10px] uppercase text-[#6B7280]">
                  <tr>
                    <th className="py-1.5 pr-2">Run</th>
                    <th className="py-1.5 pr-2 text-right">Reached</th>
                    <th className="py-1.5 pr-2 text-right">Flipped</th>
                    <th className="py-1.5 pr-2 text-right">Continued</th>
                    <th className="py-1.5 text-right">Flip Rate</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E7EB] dark:divide-[#222834]">
                  {advanced.parityFlipTable.map((row) => {
                    const isActiveStreak =
                      digitAnalytics.parityStreak.current === row.parity &&
                      digitAnalytics.parityStreak.length === row.streakLength;
                    return (
                      <tr
                        key={`${row.parity}-${row.streakLength}`}
                        className={isActiveStreak ? 'bg-[#00B894]/12 font-semibold' : ''}
                      >
                        <td className="py-1.5 pr-2">
                          {row.parity} × {row.streakLength}
                        </td>
                        <td className="py-1.5 pr-2 text-right">{row.reachedCount}</td>
                        <td className="py-1.5 pr-2 text-right text-[#00B894]">{row.flippedCount}</td>
                        <td className="py-1.5 pr-2 text-right text-[#6B7280]">{row.continuedCount}</td>
                        <td className="py-1.5 text-right font-bold">{row.flipPct.toFixed(1)}%</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: Live Non-Executing Digit Scanner Triggers */}
      {activeTab === 'TRIGGERS' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold">Local Digit Condition Watchlist (Non-Executing Alerts)</span>
            <span className="text-[11px] text-[#6B7280]">
              Evaluated locally against live ticks — alerts pre-fill Order Ticket on click; never auto-trades.
            </span>
          </div>

          <div className="flex flex-wrap items-end gap-2 rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] p-3 text-xs">
            <div>
              <label className="block text-[10px] text-[#6B7280] mb-1">Condition</label>
              <select
                value={newRuleType}
                onChange={(e) => setNewRuleType(e.target.value as TriggerRuleType)}
                className="rounded border border-[#E5E7EB] dark:border-[#222834] bg-[#FFFFFF] dark:bg-[#12161C] px-2 py-1 text-xs"
              >
                <option value="PARITY_STREAK">Even / Odd Streak &ge; N</option>
                <option value="DIGIT_DROUGHT">Digit Unseen Drought &ge; N ticks</option>
                <option value="DIGIT_HOT_PCT">Digit Frequency &ge; N%</option>
                <option value="DIGIT_COLD_PCT">Digit Frequency &le; N%</option>
              </select>
            </div>

            {newRuleType !== 'PARITY_STREAK' && (
              <div>
                <label className="block text-[10px] text-[#6B7280] mb-1">Digit</label>
                <select
                  value={newRuleDigit}
                  onChange={(e) => setNewRuleDigit(Number(e.target.value))}
                  className="rounded border border-[#E5E7EB] dark:border-[#222834] bg-[#FFFFFF] dark:bg-[#12161C] px-2 py-1 text-xs font-mono"
                >
                  {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => (
                    <option key={d} value={d}>{d}</option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="block text-[10px] text-[#6B7280] mb-1">Threshold</label>
              <input
                type="number"
                min={1}
                value={newRuleThreshold}
                onChange={(e) => setNewRuleThreshold(Number(e.target.value))}
                className="w-20 rounded border border-[#E5E7EB] dark:border-[#222834] bg-[#FFFFFF] dark:bg-[#12161C] px-2 py-1 text-xs font-mono"
              />
            </div>

            <button
              type="button"
              onClick={addScannerRule}
              className="rounded-md bg-[#00B894] px-3 py-1.5 text-xs font-semibold text-white dark:text-[#0B0E11] cursor-pointer"
            >
              Add Watch Rule
            </button>
          </div>

          <div className="space-y-2">
            {evaluatedRules.map((rule) => (
              <div
                key={rule.id}
                className={`rounded-lg border p-2.5 text-xs flex flex-wrap items-center justify-between gap-2 ${
                  rule.triggered
                    ? 'border-[#00B894] bg-[#00B894]/10'
                    : 'border-[#E5E7EB] dark:border-[#222834]'
                }`}
              >
                <div className="space-y-0.5">
                  <div className="font-semibold flex items-center gap-2">
                    <span>{rule.ruleType.replace(/_/g, ' ')}</span>
                    {rule.triggered && (
                      <span className="rounded bg-[#00B894] px-1.5 py-0.5 text-[10px] font-mono font-bold text-white dark:text-[#0B0E11]">
                        TRIGGERED
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] font-mono text-[#6B7280] dark:text-[#9CA3AF]">
                    {rule.detail}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (rule.autoBarrier !== undefined) {
                        onChangeBarrier(Number(rule.autoBarrier));
                      }
                      onSelectContract(rule.autoContract, rule.autoBarrier);
                    }}
                    className="rounded border border-[#00B894]/40 px-2.5 py-1 text-[11px] font-semibold text-[#008A6E] dark:text-[#16C784] hover:bg-[#00B894]/10 cursor-pointer"
                  >
                    Load {rule.autoContract}
                    {rule.autoBarrier !== undefined ? ` (${rule.autoBarrier})` : ''}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setAlertRules((prev) =>
                        prev.map((r) => (r.id === rule.id ? { ...r, enabled: !r.enabled } : r))
                      )
                    }
                    className="rounded border border-[#E5E7EB] dark:border-[#222834] px-2 py-1 text-[11px] text-[#6B7280] cursor-pointer"
                  >
                    {rule.enabled ? 'Pause' : 'Resume'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setAlertRules((prev) => prev.filter((r) => r.id !== rule.id))}
                    className="text-[11px] text-[#EF4444] hover:underline cursor-pointer"
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
