import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Bot,
  FileCode2,
  Pause,
  Play,
  Plus,
  ShieldAlert,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { useMarket } from '../../context/MarketContext.tsx';
import { ApiError, apiFetch } from '../../lib/api.ts';
import { executeOtpBrowserBotTrade } from '../../lib/derivSockets.ts';
import {
  computeDigitAnalytics,
  computeMartingaleProgression,
  isDigitBarrierRequired,
  type DigitSampleWindow,
} from '../../shared/digitAnalytics.ts';
import { parseDerivXmlBot, type ParsedXmlBotSummary } from '../../shared/xmlBotParser.ts';
import type {
  BotRecord,
  DigitTriggerConfig,
  QuantisContractType,
  StrategyDSL,
  StrategyRecord,
  StrategyTemplateKey,
} from '../../shared/types.ts';
import {
  DangerButton,
  EmptyState,
  FieldInput,
  FieldSelect,
  PrimaryButton,
  SecondaryButton,
  StatusText,
  Surface,
} from '../../components/ui/Primitives.tsx';

interface TemplateItem {
  key: StrategyTemplateKey;
  name: string;
  category: string;
  description: string;
  dsl: StrategyDSL;
}

interface DbTradersPreset {
  id: string;
  title: string;
  subtitle: string;
  symbol: string;
  contractType: QuantisContractType;
  barrier?: string;
  stake: number;
  duration: number;
  durationUnit: 't' | 's' | 'm';
  cooldownSeconds: number;
  maxTradesPerSession: number;
  takeProfitUsd: number;
  stopLossUsd: number;
  suggestedMultiplier: number;
  suggestedSteps: number;
  digitTrigger: DigitTriggerConfig;
}

const DBTRADERS_PRESETS: DbTradersPreset[] = [
  {
    id: 'under-8-recovery',
    title: 'Under 8 Recovery',
    subtitle: 'Trades DIGITUNDER 8 when digits 8–9 cluster excessively in last 100 ticks.',
    symbol: 'R_100',
    contractType: 'DIGITUNDER',
    barrier: '8',
    stake: 2,
    duration: 1,
    durationUnit: 't',
    cooldownSeconds: 8,
    maxTradesPerSession: 25,
    takeProfitUsd: 15,
    stopLossUsd: 25,
    suggestedMultiplier: 2.0,
    suggestedSteps: 3,
    digitTrigger: { kind: 'DIGIT_FREQ_ABOVE', digit: 8, thresholdPct: 12, sampleWindow: 100 },
  },
  {
    id: 'even-odd-breaker',
    title: 'Even/Odd Streak Breaker',
    subtitle: 'Targets DIGITEVEN after 4+ consecutive ODD digits appear on Volatility indices.',
    symbol: '1HZ100V',
    contractType: 'DIGITEVEN',
    stake: 2,
    duration: 1,
    durationUnit: 't',
    cooldownSeconds: 6,
    maxTradesPerSession: 30,
    takeProfitUsd: 20,
    stopLossUsd: 30,
    suggestedMultiplier: 2.0,
    suggestedSteps: 3,
    digitTrigger: { kind: 'ODD_STREAK_GTE', minStreak: 4, sampleWindow: 100 },
  },
  {
    id: 'differs-sniper',
    title: 'Differs Sniper',
    subtitle: 'Buys DIGITDIFF when the target cold digit drops below 7% across 200 ticks.',
    symbol: 'R_75',
    contractType: 'DIGITDIFF',
    barrier: '5',
    stake: 5,
    duration: 1,
    durationUnit: 't',
    cooldownSeconds: 10,
    maxTradesPerSession: 20,
    takeProfitUsd: 10,
    stopLossUsd: 25,
    suggestedMultiplier: 1.5,
    suggestedSteps: 2,
    digitTrigger: { kind: 'DIGIT_FREQ_BELOW', digit: 5, thresholdPct: 7, sampleWindow: 200 },
  },
];

function evaluateDigitTrigger(
  trigger: DigitTriggerConfig | undefined,
  symbol: string,
  pip: number,
  ticks: Array<{ quote: number; epoch: number }>
): { matched: boolean; summary: string } {
  if (!trigger) {
    return { matched: ticks.length > 0, summary: 'Interval trigger ready' };
  }
  const win = (trigger.sampleWindow || 100) as DigitSampleWindow;
  if (ticks.length < Math.min(20, win)) {
    return { matched: false, summary: `Warming up (${ticks.length} ticks)` };
  }
  const analytics = computeDigitAnalytics({ symbol, pip, ticks, sampleWindow: win });
  const targetDigit = trigger.digit ?? 5;
  const bin = analytics.bins[targetDigit];
  if (trigger.kind === 'DIGIT_FREQ_BELOW') {
    const thresh = trigger.thresholdPct ?? 8;
    return {
      matched: Boolean(bin && bin.pct < thresh),
      summary: `Digit ${targetDigit} at ${bin?.pct.toFixed(1)}% (< ${thresh}%)`,
    };
  }
  if (trigger.kind === 'DIGIT_FREQ_ABOVE') {
    const thresh = trigger.thresholdPct ?? 14;
    return {
      matched: Boolean(bin && bin.pct > thresh),
      summary: `Digit ${targetDigit} at ${bin?.pct.toFixed(1)}% (> ${thresh}%)`,
    };
  }
  if (trigger.kind === 'EVEN_STREAK_GTE') {
    const minS = trigger.minStreak ?? 4;
    const matched = analytics.parityStreak.current === 'EVEN' && analytics.parityStreak.length >= minS;
    return {
      matched,
      summary: `EVEN streak ${analytics.parityStreak.current === 'EVEN' ? analytics.parityStreak.length : 0}/${minS}`,
    };
  }
  if (trigger.kind === 'ODD_STREAK_GTE') {
    const minS = trigger.minStreak ?? 4;
    const matched = analytics.parityStreak.current === 'ODD' && analytics.parityStreak.length >= minS;
    return {
      matched,
      summary: `ODD streak ${analytics.parityStreak.current === 'ODD' ? analytics.parityStreak.length : 0}/${minS}`,
    };
  }
  if (trigger.kind === 'LAST_DIGIT_EQUALS') {
    const matched = analytics.latestDigit === targetDigit;
    return {
      matched,
      summary: `Latest digit=${analytics.latestDigit ?? '—'} (target ${targetDigit})`,
    };
  }
  return { matched: true, summary: 'Ready' };
}

export function BotsPage() {
  const { deriv, eligibility, syncDeriv } = useAuth();
  const { symbols, ticks, tickHistories, gateway, subscribeTickHistory, isSymbolStale } = useMarket();
  const [bots, setBots] = useState<BotRecord[]>([]);
  const [templates, setTemplates] = useState<TemplateItem[]>([]);
  const [showForm, setShowForm] = useState(false);

  // Bot configurator form state
  const [name, setName] = useState('Under 8 Recovery');
  const [symbol, setSymbol] = useState('R_100');
  const [templateKey, setTemplateKey] = useState<StrategyTemplateKey>('MA_CROSSOVER');
  const [accountLoginId, setAccountLoginId] = useState('');
  const [contractType, setContractType] = useState<QuantisContractType>('DIGITUNDER');
  const [barrier, setBarrier] = useState('8');
  const [stake, setStake] = useState(2);
  const [duration, setDuration] = useState(1);
  const [durationUnit, setDurationUnit] = useState<'t' | 's' | 'm'>('t');
  const [maxTradesPerSession, setMaxTradesPerSession] = useState(20);
  const [cooldownSeconds, setCooldownSeconds] = useState(10);
  const [takeProfitUsd, setTakeProfitUsd] = useState<number>(20);
  const [stopLossUsd, setStopLossUsd] = useState<number>(30);
  const [paperMode, setPaperMode] = useState(true);
  const [runnerMode, setRunnerMode] = useState<'BROWSER_OTP' | 'SERVER'>('BROWSER_OTP');

  // Historical-stat trigger builder
  const [useDigitTrigger, setUseDigitTrigger] = useState(true);
  const [triggerKind, setTriggerKind] = useState<DigitTriggerConfig['kind']>('DIGIT_FREQ_ABOVE');
  const [triggerDigit, setTriggerDigit] = useState<number>(8);
  const [triggerThresholdPct, setTriggerThresholdPct] = useState<number>(12);
  const [triggerMinStreak, setTriggerMinStreak] = useState<number>(4);
  const [triggerSampleWindow, setTriggerSampleWindow] = useState<DigitSampleWindow>(100);

  // Bounded Martingale (OFF by default)
  const [useMartingale, setUseMartingale] = useState(false);
  const [martingaleMultiplier, setMartingaleMultiplier] = useState(2.0);
  const [maxMartingaleSteps, setMaxMartingaleSteps] = useState(3);
  const [martingaleAcknowledged, setMartingaleAcknowledged] = useState(false);

  // XML uploader
  const [xmlResult, setXmlResult] = useState<ParsedXmlBotSummary | null>(null);
  const [xmlError, setXmlError] = useState('');

  // Runtime state for Browser-OTP execution
  const [runnerLog, setRunnerLog] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const inFlightBotsRef = useRef<Set<string>>(new Set());
  const lastAttemptRef = useRef<Record<string, number>>({});

  const loadAll = useCallback(async () => {
    const [bRes, tRes] = await Promise.all([
      apiFetch<{ bots: BotRecord[] }>('/api/bots'),
      apiFetch<{ templates: TemplateItem[] }>('/api/strategies/templates'),
    ]);
    setBots(bRes.bots);
    setTemplates(tRes.templates);
  }, []);

  useEffect(() => {
    loadAll().catch(() => {});
  }, [loadAll]);

  useEffect(() => {
    if (!accountLoginId && deriv.activeLoginId) {
      setAccountLoginId(deriv.activeLoginId);
    }
  }, [deriv.activeLoginId, accountLoginId]);

  const runningBrowserBots = useMemo(
    () => bots.filter((b) => b.state === 'RUNNING' && !b.config.paperMode && (b.config.runnerMode || 'BROWSER_OTP') === 'BROWSER_OTP'),
    [bots]
  );

  // Subscribe live tick histories for all active browser bots
  const activeSymbolsKey = useMemo(
    () => Array.from(new Set(runningBrowserBots.map((b) => b.config.symbol))).sort().join(','),
    [runningBrowserBots]
  );

  useEffect(() => {
    if (!activeSymbolsKey) return;
    const unsubs = activeSymbolsKey.split(',').map((sym) => subscribeTickHistory(sym, 1000));
    return () => {
      for (const fn of unsubs) fn();
    };
  }, [activeSymbolsKey, subscribeTickHistory]);

  // Tab-close protection while live Browser-OTP bots are RUNNING
  useEffect(() => {
    if (runningBrowserBots.length === 0) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [runningBrowserBots.length]);

  const haltBotSafely = useCallback(
    async (botId: string, reason: string) => {
      setRunnerLog((prev) => ({ ...prev, [botId]: reason }));
      try {
        await apiFetch(`/api/bots/${botId}/transition`, {
          method: 'POST',
          body: JSON.stringify({ state: 'STOPPED', reason }),
        });
        await loadAll();
      } catch {
        // ignore secondary errors
      }
    },
    [loadAll]
  );

  // Browser-Session OTP Execution Loop driven by live tick updates
  useEffect(() => {
    if (runningBrowserBots.length === 0) return;

    const timer = setInterval(() => {
      for (const bot of runningBrowserBots) {
        if (inFlightBotsRef.current.has(bot.id)) continue;

        if (!deriv.connected || !deriv.activeLoginId) {
          void haltBotSafely(bot.id, 'Halted: Deriv session disconnected.');
          continue;
        }
        if (eligibility && !eligibility.botExecutionAllowed) {
          void haltBotSafely(
            bot.id,
            eligibility.botBlockedReason || 'Halted: Automated trading blocked for referred/unverified accounts.'
          );
          continue;
        }
        if (gateway.stale || isSymbolStale(bot.config.symbol)) {
          void haltBotSafely(bot.id, `Halted: ${bot.config.symbol} market feed became stale or disconnected.`);
          continue;
        }
        if (bot.tradesCount >= bot.config.maxTradesPerSession) {
          void haltBotSafely(bot.id, `Halted: Max session trade cap (${bot.config.maxTradesPerSession}) reached.`);
          continue;
        }
        if (bot.config.takeProfitUsd && bot.realizedPnl >= bot.config.takeProfitUsd) {
          void haltBotSafely(bot.id, `Take-Profit target ($${bot.config.takeProfitUsd.toFixed(2)}) reached.`);
          continue;
        }
        if (bot.config.stopLossUsd && bot.realizedPnl <= -Math.abs(bot.config.stopLossUsd)) {
          void haltBotSafely(bot.id, `Stop-Loss threshold (-$${Math.abs(bot.config.stopLossUsd).toFixed(2)}) reached.`);
          continue;
        }

        const nowMs = Date.now();
        const cooldownMs = Math.max(1000, (bot.config.cooldownSeconds || 5) * 1000);
        const lastAttempt = lastAttemptRef.current[bot.id] || 0;
        if (nowMs - lastAttempt < cooldownMs) continue;

        const symMeta = symbols.find((s) => s.symbol === bot.config.symbol);
        if (symMeta?.isTradingSuspended) {
          void haltBotSafely(bot.id, `Halted: Trading suspended on ${bot.config.symbol}.`);
          continue;
        }

        const pip = symMeta?.pip ?? 0.01;
        const history = tickHistories[bot.config.symbol] || [];
        const triggerCheck = evaluateDigitTrigger(bot.config.digitTrigger, bot.config.symbol, pip, history);
        if (!triggerCheck.matched) {
          setRunnerLog((prev) => ({ ...prev, [bot.id]: `Scanning: ${triggerCheck.summary}` }));
          continue;
        }

        // Compute fixed or bounded Martingale stake
        let tradeStake = bot.config.stake;
        if (bot.config.useMartingale && bot.consecutiveLosses > 0) {
          const prog = computeMartingaleProgression(
            bot.config.stake,
            bot.config.martingaleMultiplier || 2.0,
            bot.config.maxMartingaleSteps || 3
          );
          const idx = Math.min(bot.consecutiveLosses, prog.length - 1);
          tradeStake = prog[idx]?.stake ?? bot.config.stake;
        }

        const targetAcc =
          deriv.accounts.find((a) => a.loginId === bot.config.accountLoginId) ||
          deriv.accounts.find((a) => a.loginId === deriv.activeLoginId);
        if (!targetAcc || !targetAcc.currency || !targetAcc.accountType) {
          void haltBotSafely(bot.id, 'Halted: Target Deriv account metadata unavailable.');
          continue;
        }

        inFlightBotsRef.current.add(bot.id);
        lastAttemptRef.current[bot.id] = nowMs;
        setRunnerLog((prev) => ({
          ...prev,
          [bot.id]: `Preflighting ${bot.config.contractType} ($${tradeStake.toFixed(2)})...`,
        }));

        (async () => {
          try {
            const preflight = await apiFetch<{ allowed: boolean; error?: string }>(
              `/api/bots/${bot.id}/preflight`,
              { method: 'POST', body: JSON.stringify({ stake: tradeStake }) }
            );
            if (!preflight.allowed) {
              await haltBotSafely(bot.id, preflight.error || 'Preflight risk check rejected trade.');
              return;
            }

            setRunnerLog((prev) => ({
              ...prev,
              [bot.id]: `Executing via OTP WebSocket (${triggerCheck.summary})...`,
            }));

            const tradeRes = await executeOtpBrowserBotTrade({
              accountId: targetAcc.loginId,
              symbol: bot.config.symbol,
              contractType: bot.config.contractType,
              stake: tradeStake,
              duration: bot.config.dsl?.duration || 1,
              durationUnit: bot.config.dsl?.durationUnit || 't',
              currency: targetAcc.currency!,
              barrier: bot.config.barrier,
              waitForSettlementMs: 12_000,
            });

            await apiFetch(`/api/bots/${bot.id}/browser-trade`, {
              method: 'POST',
              body: JSON.stringify({
                contractId: tradeRes.contractId,
                transactionRef: tradeRes.transactionRef,
                accountLoginId: targetAcc.loginId,
                accountMode: targetAcc.accountType,
                symbol: bot.config.symbol,
                contractType: bot.config.contractType,
                barrier: bot.config.barrier,
                stake: tradeStake,
                buyPrice: tradeRes.buyPrice,
                payout: tradeRes.payout,
                profit: tradeRes.profit ?? 0,
                entrySpot: tradeRes.entrySpot,
                exitSpot: tradeRes.exitSpot,
                currency: targetAcc.currency,
                status: tradeRes.settledStatus,
              }),
            });

            setRunnerLog((prev) => ({
              ...prev,
              [bot.id]: `Last trade ${tradeRes.contractId}: ${tradeRes.settledStatus} (${(tradeRes.profit ?? 0) >= 0 ? '+' : ''}${(tradeRes.profit ?? 0).toFixed(2)})`,
            }));
            await Promise.all([loadAll(), syncDeriv().catch(() => {})]);
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : 'Browser OTP bot execution failed.';
            if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
              await haltBotSafely(bot.id, msg);
            } else if (/uncertain|timed out/i.test(msg)) {
              await haltBotSafely(bot.id, `Halted: ${msg}`);
            } else {
              await haltBotSafely(bot.id, `Halted on error: ${msg}`);
            }
          } finally {
            inFlightBotsRef.current.delete(bot.id);
          }
        })();
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [
    runningBrowserBots,
    deriv.connected,
    deriv.activeLoginId,
    deriv.accounts,
    eligibility,
    gateway.stale,
    isSymbolStale,
    symbols,
    tickHistories,
    ticks,
    haltBotSafely,
    loadAll,
    syncDeriv,
  ]);

  const applyPreset = (preset: DbTradersPreset) => {
    setName(preset.title);
    setSymbol(preset.symbol);
    setContractType(preset.contractType);
    setBarrier(preset.barrier ?? '5');
    setStake(preset.stake);
    setDuration(preset.duration);
    setDurationUnit(preset.durationUnit);
    setCooldownSeconds(preset.cooldownSeconds);
    setMaxTradesPerSession(preset.maxTradesPerSession);
    setTakeProfitUsd(preset.takeProfitUsd);
    setStopLossUsd(preset.stopLossUsd);
    setUseDigitTrigger(true);
    setTriggerKind(preset.digitTrigger.kind);
    if (preset.digitTrigger.digit !== undefined) setTriggerDigit(preset.digitTrigger.digit);
    if (preset.digitTrigger.thresholdPct !== undefined) setTriggerThresholdPct(preset.digitTrigger.thresholdPct);
    if (preset.digitTrigger.minStreak !== undefined) setTriggerMinStreak(preset.digitTrigger.minStreak);
    if (preset.digitTrigger.sampleWindow) setTriggerSampleWindow(preset.digitTrigger.sampleWindow);
    setMartingaleMultiplier(preset.suggestedMultiplier);
    setMaxMartingaleSteps(preset.suggestedSteps);
    setUseMartingale(false);
    setMartingaleAcknowledged(false);
    setRunnerMode('BROWSER_OTP');
    setShowForm(true);
  };

  const handleXmlUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    setXmlError('');
    setXmlResult(null);
    if (!file) return;
    if (file.size > 256 * 1024) {
      setXmlError('XML file exceeds 256 KB security limit.');
      return;
    }
    const text = await file.text();
    const clientParsed = parseDerivXmlBot(text, file.name);
    if (!clientParsed.valid) {
      setXmlError(clientParsed.error || 'XML validation failed.');
      return;
    }
    try {
      const serverParsed = await apiFetch<ParsedXmlBotSummary>('/api/bots/validate-xml', {
        method: 'POST',
        body: JSON.stringify({ xml: text, fileName: file.name }),
      });
      setXmlResult(serverParsed);
      if (serverParsed.botName) setName(serverParsed.botName);
      if (serverParsed.symbol) setSymbol(serverParsed.symbol);
      if (serverParsed.contractType) setContractType(serverParsed.contractType);
      if (serverParsed.barrier) setBarrier(serverParsed.barrier);
      if (serverParsed.stake) setStake(serverParsed.stake);
      if (serverParsed.duration) setDuration(serverParsed.duration);
      if (serverParsed.durationUnit) setDurationUnit(serverParsed.durationUnit);
      setShowForm(true);
    } catch (err: unknown) {
      setXmlError(err instanceof Error ? err.message : 'Server XML validation rejected.');
    }
  };

  const martingaleProgression = useMemo(
    () =>
      useMartingale
        ? computeMartingaleProgression(Number(stake) || 1, Number(martingaleMultiplier) || 2, Number(maxMartingaleSteps) || 1)
        : [],
    [useMartingale, stake, martingaleMultiplier, maxMartingaleSteps]
  );

  const createBot = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const tpl = templates.find((t) => t.key === templateKey) || templates[0];
    if (!tpl) {
      setError('Strategy templates are still loading.');
      return;
    }

    if (useMartingale && !martingaleAcknowledged) {
      setError('Check the Martingale risk acknowledgement box before saving a Martingale-enabled bot.');
      return;
    }

    const selectedAccount =
      deriv.accounts.find((a) => a.loginId === accountLoginId) || deriv.accounts[0];

    const digitTriggerPayload: DigitTriggerConfig | undefined = useDigitTrigger
      ? {
          kind: triggerKind,
          digit: triggerDigit,
          thresholdPct: triggerThresholdPct,
          minStreak: triggerMinStreak,
          sampleWindow: triggerSampleWindow,
        }
      : undefined;

    const dslOverride: StrategyDSL = {
      ...tpl.dsl,
      duration: Number(duration) || 1,
      durationUnit,
      contractDirection: contractType === 'PUT' ? 'PUT' : 'CALL',
    };

    try {
      await apiFetch('/api/bots', {
        method: 'POST',
        body: JSON.stringify({
          name,
          description: xmlResult
            ? `Imported XML (${xmlResult.fileName}) · ${contractType}`
            : tpl.description,
          symbol,
          accountLoginId: selectedAccount?.loginId || deriv.activeLoginId || 'UNASSIGNED',
          accountMode: selectedAccount?.accountType || deriv.accountType || 'demo',
          contractType,
          templateKey: tpl.key,
          dsl: dslOverride,
          stake: Number(stake),
          maxTradesPerSession: Number(maxTradesPerSession),
          cooldownSeconds: Number(cooldownSeconds),
          paperMode,
          runnerMode,
          ...(isDigitBarrierRequired(contractType)
            ? { barrier, targetDigit: Number(barrier) }
            : {}),
          ...(digitTriggerPayload ? { digitTrigger: digitTriggerPayload } : {}),
          useMartingale,
          ...(useMartingale
            ? {
                martingaleMultiplier: Number(martingaleMultiplier),
                maxMartingaleSteps: Number(maxMartingaleSteps),
                martingaleAcknowledged,
              }
            : { martingaleAcknowledged: false }),
          takeProfitUsd: takeProfitUsd > 0 ? Number(takeProfitUsd) : undefined,
          stopLossUsd: stopLossUsd > 0 ? Number(stopLossUsd) : undefined,
          ...(xmlResult ? { xmlSourceName: xmlResult.fileName } : {}),
        }),
      });
      setShowForm(false);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to save bot.');
    }
  };

  const transition = async (botId: string, state: string) => {
    setError('');
    try {
      await apiFetch(`/api/bots/${botId}/transition`, {
        method: 'POST',
        body: JSON.stringify({ state }),
      });
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to transition bot state.');
    }
  };

  const removeBot = async (botId: string) => {
    await apiFetch(`/api/bots/${botId}`, { method: 'DELETE' });
    await loadAll();
  };

  const liveBotBlocked = Boolean(eligibility && !eligibility.botExecutionAllowed);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Automated & DBTraders OTP Bots</h1>
          <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF]">
            Browser-session OTP digit bots and Risk Control workers with XXE-safe XML import and bounded sizing.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#FFFFFF] dark:bg-[#12161C] hover:border-[#00B894] px-3 py-2 text-xs font-semibold cursor-pointer">
            <Upload className="w-4 h-4 text-[#00B894]" />
            <span>Import Deriv Bot .xml</span>
            <input type="file" accept=".xml" onChange={handleXmlUpload} className="hidden" />
          </label>
          <PrimaryButton type="button" onClick={() => setShowForm((s) => !s)}>
            <Plus className="w-4 h-4" />
            New Bot
          </PrimaryButton>
        </div>
      </div>

      {/* Compliance & Affiliate Policy Banner */}
      {liveBotBlocked && (
        <Surface className="p-4 border-[#F59E0B]/40 bg-[#F59E0B]/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-[#D97706] dark:text-[#F59E0B]">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold">Automated Live Execution Restricted (Partner Compliance Policy)</div>
              <div className="mt-0.5 text-[#111827] dark:text-[#F5F7FA]/85">
                {eligibility?.botBlockedReason ||
                  'Live bot execution is currently disabled by server compliance policy. Live Digit Analytics, Manual Trading, Bot Builder, and Paper Simulation Mode remain unlocked.'}
              </div>
            </div>
          </div>
          <span className="text-[11px] font-mono uppercase px-2 py-1 rounded bg-[#F59E0B]/20 text-[#D97706] dark:text-[#F59E0B] shrink-0">
            Status: {eligibility?.verificationStatus || 'RESTRICTED'}
          </span>
        </Surface>
      )}

      {/* Browser-Session OTP Active Tab Warning */}
      {runningBrowserBots.length > 0 && (
        <Surface className="p-4 border-[#00B894]/40 bg-[#00B894]/8 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 font-semibold text-[#008A6E] dark:text-[#16C784]">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              Browser-Session OTP Runner Active ({runningBrowserBots.length} running) — Keep this browser tab open and awake. Closing or sleeping suspends execution cleanly.
            </span>
          </div>
          <span className="font-mono text-[#6B7280]">Feed: {gateway.state}</span>
        </Surface>
      )}

      {xmlError && (
        <div className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 p-3 text-xs text-[#EF4444]">
          XML Import Rejected: {xmlError}
        </div>
      )}

      {xmlResult && (
        <Surface className="p-4 border-[#00B894]/35 bg-[#00B894]/5 space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-semibold flex items-center gap-1.5 text-[#008A6E] dark:text-[#16C784]">
              <FileCode2 className="w-4 h-4" />
              Parsed Deriv XML: {xmlResult.fileName}
            </span>
            <span className="font-mono text-[#6B7280]">
              {xmlResult.symbol || '—'} · {xmlResult.contractType || 'Manual'} · Stake {xmlResult.stake ?? '—'}
            </span>
          </div>
          {xmlResult.warnings.length > 0 && (
            <ul className="list-disc list-inside text-[#D97706] dark:text-[#F59E0B] space-y-0.5">
              {xmlResult.warnings.map((w, idx) => (
                <li key={idx}>{w}</li>
              ))}
            </ul>
          )}
        </Surface>
      )}

      {error && (
        <div className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 p-3 text-xs text-[#EF4444]">
          {error}
        </div>
      )}

      {/* 3 Editable DBTraders Presets */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {DBTRADERS_PRESETS.map((p) => (
          <Surface key={p.id} className="p-4 flex flex-col justify-between gap-3">
            <div>
              <div className="text-[11px] font-mono font-semibold text-[#00B894]">
                {p.contractType}{p.barrier ? ` (${p.barrier})` : ''} · {p.symbol}
              </div>
              <h3 className="font-semibold text-sm mt-1">{p.title}</h3>
              <p className="text-xs text-[#6B7280] dark:text-[#9CA3AF] mt-1">{p.subtitle}</p>
            </div>
            <SecondaryButton type="button" onClick={() => applyPreset(p)} className="w-full py-1.5 text-xs">
              Configure Preset
            </SecondaryButton>
          </Surface>
        ))}
      </div>

      {showForm && (
        <Surface className="p-6 space-y-5">
          <h2 className="text-base font-semibold">Configure Bot Worker & Risk Bounds</h2>
          <form onSubmit={createBot} className="space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium mb-1.5">Bot Name</label>
                <FieldInput value={name} onChange={(e) => setName(e.target.value)} required />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1.5">Market Symbol</label>
                <FieldSelect value={symbol} onChange={(e) => setSymbol(e.target.value)}>
                  {symbols.length === 0 ? (
                    <option value={symbol}>{symbol}</option>
                  ) : (
                    symbols.map((s) => (
                      <option key={s.symbol} value={s.symbol}>{s.displayName} ({s.symbol})</option>
                    ))
                  )}
                </FieldSelect>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1.5">Contract Type</label>
                <FieldSelect
                  value={contractType}
                  onChange={(e) => setContractType(e.target.value as QuantisContractType)}
                >
                  <option value="DIGITOVER">Digits Over</option>
                  <option value="DIGITUNDER">Digits Under</option>
                  <option value="DIGITMATCH">Digits Matches</option>
                  <option value="DIGITDIFF">Digits Differs</option>
                  <option value="DIGITEVEN">Digits Even</option>
                  <option value="DIGITODD">Digits Odd</option>
                  <option value="CALL">Rise (CALL)</option>
                  <option value="PUT">Fall (PUT)</option>
                </FieldSelect>
              </div>

              {isDigitBarrierRequired(contractType) && (
                <div>
                  <label className="block text-xs font-medium mb-1.5">Barrier Digit (0–9)</label>
                  <FieldSelect value={barrier} onChange={(e) => setBarrier(e.target.value)}>
                    {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => (
                      <option key={d} value={String(d)}>{d}</option>
                    ))}
                  </FieldSelect>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium mb-1.5">Deriv Account</label>
                <FieldSelect value={accountLoginId} onChange={(e) => setAccountLoginId(e.target.value)}>
                  {deriv.accounts.length === 0 ? (
                    <option value="">Connect Deriv account first</option>
                  ) : (
                    deriv.accounts.map((acc) => {
                      const typeTag = acc.accountType ? acc.accountType.toUpperCase() : 'UNKNOWN';
                      const balStr =
                        acc.balance !== null && acc.balance !== undefined
                          ? `${acc.balance.toFixed(2)} ${acc.currency || ''}`
                          : 'Unavailable';
                      return (
                        <option key={acc.loginId} value={acc.loginId}>
                          {typeTag} · {acc.loginId} ({balStr})
                        </option>
                      );
                    })
                  )}
                </FieldSelect>
              </div>

              <div>
                <label className="block text-xs font-medium mb-1.5">Runner Mode</label>
                <FieldSelect
                  value={runnerMode}
                  onChange={(e) => setRunnerMode(e.target.value as 'BROWSER_OTP' | 'SERVER')}
                >
                  <option value="BROWSER_OTP">Browser-Session OTP Runner (Live Ticks)</option>
                  <option value="SERVER">Server Candle Worker (Indicator DSL)</option>
                </FieldSelect>
              </div>

              <div>
                <label className="block text-xs font-medium mb-1.5">Base Stake</label>
                <FieldInput type="number" min={0.35} step="0.5" value={stake} onChange={(e) => setStake(Number(e.target.value))} />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-medium mb-1.5">Duration</label>
                  <FieldInput type="number" min={1} value={duration} onChange={(e) => setDuration(Number(e.target.value))} />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1.5">Unit</label>
                  <FieldSelect value={durationUnit} onChange={(e) => setDurationUnit(e.target.value as 't' | 's' | 'm')}>
                    <option value="t">Ticks</option>
                    <option value="s">Seconds</option>
                    <option value="m">Minutes</option>
                  </FieldSelect>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium mb-1.5">Indicator Fallback Template</label>
                <FieldSelect value={templateKey} onChange={(e) => setTemplateKey(e.target.value as StrategyTemplateKey)}>
                  {templates.map((t) => (
                    <option key={t.key} value={t.key}>{t.name}</option>
                  ))}
                </FieldSelect>
              </div>

              <div>
                <label className="block text-xs font-medium mb-1.5">Max Trades / Session</label>
                <FieldInput type="number" min={1} max={500} value={maxTradesPerSession} onChange={(e) => setMaxTradesPerSession(Number(e.target.value))} />
              </div>

              <div>
                <label className="block text-xs font-medium mb-1.5">Cooldown (Seconds)</label>
                <FieldInput type="number" min={1} value={cooldownSeconds} onChange={(e) => setCooldownSeconds(Number(e.target.value))} />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-medium mb-1.5">Take Profit ($)</label>
                  <FieldInput type="number" min={1} step="1" value={takeProfitUsd} onChange={(e) => setTakeProfitUsd(Number(e.target.value))} />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1.5">Stop Loss ($)</label>
                  <FieldInput type="number" min={1} step="1" value={stopLossUsd} onChange={(e) => setStopLossUsd(Number(e.target.value))} />
                </div>
              </div>
            </div>

            {/* Historical-Stat Digit Trigger Builder */}
            <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={useDigitTrigger}
                    onChange={(e) => setUseDigitTrigger(e.target.checked)}
                    className="accent-[#00B894]"
                  />
                  <span>Enable Historical-Stat Digit Entry Trigger</span>
                </label>
                <span className="text-[11px] font-mono text-[#6B7280]">Evaluated strictly on live tick buffer</span>
              </div>

              {useDigitTrigger && (
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-xs font-medium mb-1">Trigger Condition</label>
                    <FieldSelect
                      value={triggerKind}
                      onChange={(e) => setTriggerKind(e.target.value as DigitTriggerConfig['kind'])}
                    >
                      <option value="DIGIT_FREQ_ABOVE">Digit Frequency Above %</option>
                      <option value="DIGIT_FREQ_BELOW">Digit Frequency Below %</option>
                      <option value="ODD_STREAK_GTE">Odd Streak &gt;= N</option>
                      <option value="EVEN_STREAK_GTE">Even Streak &gt;= N</option>
                      <option value="LAST_DIGIT_EQUALS">Last Digit Equals</option>
                    </FieldSelect>
                  </div>
                  {(triggerKind === 'DIGIT_FREQ_ABOVE' ||
                    triggerKind === 'DIGIT_FREQ_BELOW' ||
                    triggerKind === 'LAST_DIGIT_EQUALS') && (
                    <div>
                      <label className="block text-xs font-medium mb-1">Target Digit</label>
                      <FieldSelect value={String(triggerDigit)} onChange={(e) => setTriggerDigit(Number(e.target.value))}>
                        {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => (
                          <option key={d} value={String(d)}>{d}</option>
                        ))}
                      </FieldSelect>
                    </div>
                  )}
                  {(triggerKind === 'DIGIT_FREQ_ABOVE' || triggerKind === 'DIGIT_FREQ_BELOW') && (
                    <div>
                      <label className="block text-xs font-medium mb-1">Threshold (%)</label>
                      <FieldInput
                        type="number"
                        min={1}
                        max={99}
                        value={triggerThresholdPct}
                        onChange={(e) => setTriggerThresholdPct(Number(e.target.value))}
                      />
                    </div>
                  )}
                  {(triggerKind === 'ODD_STREAK_GTE' || triggerKind === 'EVEN_STREAK_GTE') && (
                    <div>
                      <label className="block text-xs font-medium mb-1">Min Streak Length</label>
                      <FieldInput
                        type="number"
                        min={1}
                        max={20}
                        value={triggerMinStreak}
                        onChange={(e) => setTriggerMinStreak(Number(e.target.value))}
                      />
                    </div>
                  )}
                  <div>
                    <label className="block text-xs font-medium mb-1">Tick Window</label>
                    <FieldSelect
                      value={String(triggerSampleWindow)}
                      onChange={(e) => setTriggerSampleWindow(Number(e.target.value) as DigitSampleWindow)}
                    >
                      <option value="100">100 ticks</option>
                      <option value="200">200 ticks</option>
                      <option value="500">500 ticks</option>
                      <option value="1000">1000 ticks</option>
                    </FieldSelect>
                  </div>
                </div>
              )}
            </div>

            {/* Bounded Opt-In Martingale (OFF by default) */}
            <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={useMartingale}
                    onChange={(e) => {
                      setUseMartingale(e.target.checked);
                      if (!e.target.checked) setMartingaleAcknowledged(false);
                    }}
                    className="accent-[#F59E0B]"
                  />
                  <span>Enable Bounded Loss-Recovery Scaling (Martingale — OFF by default)</span>
                </label>
                <span className="text-[11px] font-mono text-[#6B7280]">Max cap: 5 steps · 1.1x–3.0x</span>
              </div>

              {useMartingale && (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium mb-1">Multiplier (1.1x – 3.0x)</label>
                      <FieldInput
                        type="number"
                        min={1.1}
                        max={3.0}
                        step="0.1"
                        value={martingaleMultiplier}
                        onChange={(e) => setMartingaleMultiplier(Number(e.target.value))}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium mb-1">Max Martingale Steps (1 – 5)</label>
                      <FieldInput
                        type="number"
                        min={1}
                        max={5}
                        value={maxMartingaleSteps}
                        onChange={(e) => setMaxMartingaleSteps(Number(e.target.value))}
                      />
                    </div>
                  </div>

                  <div className="rounded bg-[#F7F8FA] dark:bg-[#0B0E11] border border-[#E5E7EB] dark:border-[#222834] p-3">
                    <div className="text-[11px] font-semibold mb-2">Worst-Case Progression Table (Resets at step {maxMartingaleSteps})</div>
                    <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 text-xs font-mono">
                      {martingaleProgression.map((row) => (
                        <div key={row.step} className="rounded border border-[#E5E7EB] dark:border-[#222834] p-1.5">
                          <div className="text-[10px] text-[#6B7280]">Step {row.step}</div>
                          <div className="font-bold">${row.stake.toFixed(2)}</div>
                          <div className="text-[10px] text-[#D97706] dark:text-[#F59E0B]">Σ ${row.cumulativeExposure.toFixed(2)}</div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <label className="inline-flex items-start gap-2 text-xs text-[#D97706] dark:text-[#F59E0B] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={martingaleAcknowledged}
                      onChange={(e) => setMartingaleAcknowledged(e.target.checked)}
                      className="mt-0.5 accent-[#F59E0B]"
                    />
                    <span>
                      I understand Martingale multiplies stake after consecutive losses up to cumulative exposure $
                      {martingaleProgression[martingaleProgression.length - 1]?.cumulativeExposure.toFixed(2) || '0.00'}, bounded strictly by my Risk Controls.
                    </span>
                  </label>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2">
              <input
                id="paperModeCheck"
                type="checkbox"
                checked={paperMode}
                onChange={(e) => setPaperMode(e.target.checked)}
                className="w-4 h-4 accent-[#00B894]"
              />
              <label htmlFor="paperModeCheck" className="text-xs font-medium">
                Paper Simulation Mode (evaluates live signals without placing live broker orders)
              </label>
            </div>

            <div className="flex items-center gap-3 pt-2">
              <PrimaryButton type="submit">Save Bot Worker</PrimaryButton>
              <SecondaryButton type="button" onClick={() => setShowForm(false)}>Cancel</SecondaryButton>
            </div>
          </form>
        </Surface>
      )}

      {bots.length === 0 ? (
        <EmptyState
          title="No automated bots configured"
          description="Use one of the editable DBTraders presets above, import a Deriv .xml bot, or create a custom bot."
          action={<PrimaryButton type="button" onClick={() => setShowForm(true)}>Create First Bot</PrimaryButton>}
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {bots.map((bot) => {
            const startBlockedByCompliance =
              !bot.config.paperMode && Boolean(eligibility && !eligibility.botExecutionAllowed);
            const isBrowserRunner = !bot.config.paperMode && (bot.config.runnerMode || 'BROWSER_OTP') === 'BROWSER_OTP';
            return (
              <Surface key={bot.id} className="p-5 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <Bot className="w-4 h-4 text-[#00B894]" />
                      <h3 className="font-semibold text-base">{bot.config.name}</h3>
                    </div>
                    <div className="mt-1 text-xs font-mono text-[#6B7280] dark:text-[#9CA3AF]">
                      {bot.config.symbol} · {bot.config.contractType}
                      {bot.config.barrier ? ` (${bot.config.barrier})` : ''} ·{' '}
                      {bot.config.paperMode
                        ? 'PAPER'
                        : `${isBrowserRunner ? 'BROWSER OTP' : 'SERVER'} · ${bot.config.accountMode.toUpperCase()} (${bot.config.accountLoginId})`}
                    </div>
                  </div>
                  <StatusText status={bot.state} />
                </div>

                {(bot.haltReason || runnerLog[bot.id]) && (
                  <div className="rounded-lg bg-[#F7F8FA] dark:bg-[#0B0E11] border border-[#E5E7EB] dark:border-[#222834] p-2.5 text-xs text-[#6B7280] dark:text-[#9CA3AF] font-mono">
                    {runnerLog[bot.id] || bot.haltReason}
                  </div>
                )}

                <div className="grid grid-cols-4 gap-2 text-xs font-mono tabular-nums border-t border-b border-[#E5E7EB] dark:border-[#222834] py-3">
                  <div>
                    <div className="text-[#6B7280]">Base Stake</div>
                    <div className="font-semibold">
                      ${bot.config.stake.toFixed(2)}
                      {bot.config.useMartingale ? ` (×${bot.config.martingaleMultiplier || 2})` : ''}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#6B7280]">{bot.config.paperMode ? 'Paper Signals' : 'Trades'}</div>
                    <div className="font-semibold">{bot.config.paperMode ? bot.paperTradesCount || 0 : `${bot.tradesCount} / ${bot.config.maxTradesPerSession}`}</div>
                  </div>
                  <div>
                    <div className="text-[#6B7280]">W / L</div>
                    <div className="font-semibold">{bot.winsCount} / {bot.lossesCount}</div>
                  </div>
                  <div>
                    <div className="text-[#6B7280]">P&L</div>
                    <div className={`font-semibold ${bot.realizedPnl >= 0 ? 'text-[#00B894]' : 'text-[#EF4444]'}`}>
                      {bot.realizedPnl >= 0 ? '+' : ''}${bot.realizedPnl.toFixed(2)}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {bot.state !== 'RUNNING' && (
                    <PrimaryButton
                      type="button"
                      disabled={startBlockedByCompliance}
                      onClick={() => transition(bot.id, 'RUNNING')}
                      className="px-3 py-1.5 text-xs"
                    >
                      <Play className="w-3.5 h-3.5" /> Start
                    </PrimaryButton>
                  )}
                  {bot.state === 'RUNNING' && (
                    <SecondaryButton type="button" onClick={() => transition(bot.id, 'PAUSED')} className="px-3 py-1.5 text-xs">
                      <Pause className="w-3.5 h-3.5" /> Pause
                    </SecondaryButton>
                  )}
                  {bot.state !== 'STOPPED' && (
                    <DangerButton type="button" onClick={() => transition(bot.id, 'STOPPED')} className="px-3 py-1.5 text-xs">
                      <Square className="w-3.5 h-3.5" /> Stop
                    </DangerButton>
                  )}
                  <button
                    type="button"
                    onClick={() => removeBot(bot.id)}
                    aria-label="Delete bot"
                    className="ml-auto p-1.5 text-[#6B7280] hover:text-[#EF4444] cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </Surface>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function StrategiesPage() {
  const [strategies, setStrategies] = useState<StrategyRecord[]>([]);
  const [templates, setTemplates] = useState<TemplateItem[]>([]);

  const load = async () => {
    const [sRes, tRes] = await Promise.all([
      apiFetch<{ strategies: StrategyRecord[] }>('/api/strategies'),
      apiFetch<{ templates: TemplateItem[] }>('/api/strategies/templates'),
    ]);
    setStrategies(sRes.strategies);
    setTemplates(tRes.templates);
  };

  useEffect(() => {
    load().catch(() => {});
  }, []);

  const cloneTemplate = async (tpl: TemplateItem) => {
    await apiFetch('/api/strategies', {
      method: 'POST',
      body: JSON.stringify({
        name: `${tpl.name} Copy`,
        templateKey: tpl.key,
        description: tpl.description,
        dsl: tpl.dsl,
      }),
    });
    await load();
  };

  const duplicateStrategy = async (id: string) => {
    await apiFetch(`/api/strategies/${id}/duplicate`, { method: 'POST' });
    await load();
  };

  const deleteStrategy = async (id: string) => {
    await apiFetch(`/api/strategies/${id}`, { method: 'DELETE' });
    await load();
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Strategy Library</h1>
          <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF]">
            Save custom declarative rule sets and test them causally in the Strategy Lab.
          </p>
        </div>
        <Link to="/app/lab" className="rounded-lg bg-[#00B894] px-4 py-2 text-sm font-semibold text-white dark:text-[#0B0E11]">
          Open Strategy Lab
        </Link>
      </div>

      <div>
        <h2 className="text-base font-semibold mb-3">Saved Strategies ({strategies.length})</h2>
        {strategies.length === 0 ? (
          <Surface className="p-6 text-sm text-[#6B7280]">
            No saved strategies yet. Save any template below or customize rules inside Strategy Lab.
          </Surface>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {strategies.map((s) => (
              <Surface key={s.id} className="p-4 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-semibold text-sm">{s.name}</h3>
                    <span className="text-[11px] font-mono text-[#00B894]">v{s.version || 1}</span>
                  </div>
                  <div className="flex items-center gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() => duplicateStrategy(s.id)}
                      className="text-[#00B894] hover:underline cursor-pointer"
                    >
                      New Version
                    </button>
                    <button type="button" onClick={() => deleteStrategy(s.id)} className="text-[#EF4444] cursor-pointer">
                      Delete
                    </button>
                  </div>
                </div>
                <p className="text-xs text-[#6B7280]">{s.description}</p>
                <div className="text-[11px] font-mono text-[#6B7280]">
                  {s.dsl.combinator} · {s.dsl.entryConditions.length} rule(s) · {s.dsl.timeframe}s
                </div>
              </Surface>
            ))}
          </div>
        )}
      </div>

      <div>
        <h2 className="text-base font-semibold mb-3">Built-in Quantitative Templates</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {templates.map((tpl) => (
            <Surface key={tpl.key} className="p-4 flex flex-col justify-between gap-3">
              <div>
                <div className="text-[11px] font-semibold uppercase text-[#00B894]">{tpl.category}</div>
                <h3 className="font-semibold text-sm mt-1">{tpl.name}</h3>
                <p className="text-xs text-[#6B7280] mt-1">{tpl.description}</p>
              </div>
              <div className="flex items-center justify-between pt-2">
                <button type="button" onClick={() => cloneTemplate(tpl)} className="text-xs font-semibold text-[#00B894] hover:underline cursor-pointer">
                  Save to Library
                </button>
                <Link to="/app/lab" className="text-xs text-[#6B7280] hover:text-[#111827] dark:hover:text-[#F5F7FA]">
                  Open in Lab
                </Link>
              </div>
            </Surface>
          ))}
        </div>
      </div>
    </div>
  );
}
