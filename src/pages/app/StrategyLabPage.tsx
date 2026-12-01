import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { FlaskConical, Play, Plus, Save, Trash2 } from 'lucide-react';
import { ResponsiveContainer, AreaChart, Area, XAxis, YAxis, Tooltip } from 'recharts';
import { useMarket } from '../../context/MarketContext.tsx';
import { apiFetch } from '../../lib/api.ts';
import type { IndicatorName, RuleOperator, StrategyCondition, StrategyDSL, StrategyTemplateKey } from '../../shared/types.ts';
import {
  FieldInput,
  FieldSelect,
  PrimaryButton,
  SecondaryButton,
  StatMetric,
  Surface,
} from '../../components/ui/Primitives.tsx';

interface BacktestReportView {
  isSimulated: true;
  disclaimer: string;
  barsEvaluated: number;
  metrics: {
    totalTrades: number;
    wins: number;
    losses: number;
    winRatePct: number;
    netProfit: number;
    profitFactor: number;
    maxDrawdownUsd: number;
    maxDrawdownPct: number;
    sharpeRatio: number;
    maxConsecutiveLosses: number;
    finalBalance: number;
  };
  inSampleMetrics: { totalTrades: number; winRatePct: number; netProfit: number };
  outOfSampleMetrics: { totalTrades: number; winRatePct: number; netProfit: number };
  walkForwardFolds: Array<{ fold: number; bars: number; trades: number; netProfit: number; winRatePct: number }>;
  equityCurve: Array<{ time: number; equity: number }>;
}

const DEFAULT_DSL: StrategyDSL = {
  combinator: 'AND',
  timeframe: '60',
  contractDirection: 'CALL',
  duration: 5,
  durationUnit: 't',
  entryConditions: [
    {
      id: 'rule_1',
      leftIndicator: 'RSI',
      leftPeriod: 14,
      operator: 'LT',
      rightType: 'VALUE',
      rightValue: 35,
    },
  ],
  exitConditions: [],
};

export function StrategyLabPage() {
  const [params] = useSearchParams();
  const { symbols } = useMarket();
  const [symbol, setSymbol] = useState(params.get('symbol') || 'R_100');
  const [strategyName, setStrategyName] = useState('Custom Quant Strategy');
  const [templateKey, setTemplateKey] = useState<StrategyTemplateKey>('RSI_REVERSAL');
  const [templates, setTemplates] = useState<Array<{ key: StrategyTemplateKey; name: string; dsl: StrategyDSL }>>([]);
  const [dsl, setDsl] = useState<StrategyDSL>(DEFAULT_DSL);
  const [stake, setStake] = useState(10);
  const [bars, setBars] = useState(300);
  const [report, setReport] = useState<BacktestReportView | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [running, setRunning] = useState(false);

  useEffect(() => {
    apiFetch<{ templates: Array<{ key: StrategyTemplateKey; name: string; dsl: StrategyDSL }> }>('/api/strategies/templates')
      .then((res) => setTemplates(res.templates))
      .catch(() => {});
  }, []);

  const applyTemplate = (key: StrategyTemplateKey) => {
    setTemplateKey(key);
    const found = templates.find((t) => t.key === key);
    if (found) setDsl(found.dsl);
  };

  const addCondition = () => {
    setDsl((prev) => ({
      ...prev,
      entryConditions: [
        ...prev.entryConditions,
        {
          id: `rule_${Date.now()}`,
          leftIndicator: 'EMA',
          leftPeriod: 9,
          operator: 'GT',
          rightType: 'INDICATOR',
          rightIndicator: 'EMA',
          rightPeriod: 21,
        },
      ],
    }));
  };

  const updateCondition = (id: string, patch: Partial<StrategyCondition>) => {
    setDsl((prev) => ({
      ...prev,
      entryConditions: prev.entryConditions.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    }));
  };

  const removeCondition = (id: string) => {
    setDsl((prev) => ({
      ...prev,
      entryConditions: prev.entryConditions.filter((c) => c.id !== id),
    }));
  };

  const runBacktest = async () => {
    setError('');
    setNotice('');
    setRunning(true);
    try {
      const res = await apiFetch<{ report: BacktestReportView }>('/api/lab/backtest', {
        method: 'POST',
        body: JSON.stringify({ symbol, dsl, stake: Number(stake), bars: Number(bars) }),
      });
      setReport(res.report);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Backtest execution failed.');
    } finally {
      setRunning(false);
    }
  };

  const saveStrategy = async () => {
    setError('');
    setNotice('');
    try {
      await apiFetch('/api/strategies', {
        method: 'POST',
        body: JSON.stringify({
          name: strategyName,
          templateKey,
          description: `Validated on ${symbol} (${dsl.timeframe}s)`,
          dsl,
        }),
      });
      setNotice('Strategy saved to your library.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to save strategy.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <FlaskConical className="w-5 h-5 text-[#00B894]" />
            Strategy Lab & Causal Backtester
          </h1>
          <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF]">
            Build declarative entry logic and evaluate it bar-by-bar against live historical Deriv candles.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <SecondaryButton type="button" onClick={saveStrategy}>
            <Save className="w-4 h-4" /> Save Strategy
          </SecondaryButton>
          <PrimaryButton type="button" onClick={runBacktest} disabled={running}>
            <Play className="w-4 h-4" /> {running ? 'Simulating...' : 'Run Backtest'}
          </PrimaryButton>
        </div>
      </div>

      {error && <div className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 p-3 text-xs text-[#EF4444]">{error}</div>}
      {notice && <div className="rounded-lg border border-[#00B894]/35 bg-[#00B894]/10 p-3 text-xs text-[#00B894]">{notice}</div>}

      <Surface className="p-5 space-y-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          <div>
            <label className="block text-xs font-medium mb-1">Strategy Name</label>
            <FieldInput value={strategyName} onChange={(e) => setStrategyName(e.target.value)} />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Load Template</label>
            <FieldSelect value={templateKey} onChange={(e) => applyTemplate(e.target.value as StrategyTemplateKey)}>
              {templates.map((t) => (
                <option key={t.key} value={t.key}>{t.name}</option>
              ))}
            </FieldSelect>
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Instrument</label>
            <FieldSelect value={symbol} onChange={(e) => setSymbol(e.target.value)}>
              {symbols.map((s) => (
                <option key={s.symbol} value={s.symbol}>{s.displayName}</option>
              ))}
            </FieldSelect>
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Timeframe / Bars</label>
            <div className="grid grid-cols-2 gap-2">
              <FieldSelect value={dsl.timeframe} onChange={(e) => setDsl((d) => ({ ...d, timeframe: e.target.value as StrategyDSL['timeframe'] }))}>
                <option value="60">1m</option>
                <option value="300">5m</option>
                <option value="900">15m</option>
                <option value="3600">1h</option>
              </FieldSelect>
              <FieldInput type="number" min={30} max={5000} value={bars} onChange={(e) => setBars(Number(e.target.value))} />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Direction / Stake</label>
            <div className="grid grid-cols-2 gap-2">
              <FieldSelect value={dsl.contractDirection} onChange={(e) => setDsl((d) => ({ ...d, contractDirection: e.target.value as StrategyDSL['contractDirection'] }))}>
                <option value="CALL">CALL</option>
                <option value="PUT">PUT</option>
                <option value="AUTO">AUTO</option>
              </FieldSelect>
              <FieldInput type="number" min={1} value={stake} onChange={(e) => setStake(Number(e.target.value))} />
            </div>
          </div>
        </div>

        <div className="border-t border-[#E5E7EB] dark:border-[#222834] pt-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <span className="text-sm font-semibold">Entry Rule Logic</span>
              <FieldSelect
                value={dsl.combinator}
                onChange={(e) => setDsl((d) => ({ ...d, combinator: e.target.value as 'AND' | 'OR' }))}
                className="w-24 py-1 text-xs"
              >
                <option value="AND">ALL (AND)</option>
                <option value="OR">ANY (OR)</option>
              </FieldSelect>
            </div>
            <SecondaryButton type="button" onClick={addCondition} className="px-3 py-1.5 text-xs">
              <Plus className="w-3.5 h-3.5" /> Add Condition
            </SecondaryButton>
          </div>

          <div className="space-y-2">
            {dsl.entryConditions.map((cond) => (
              <div key={cond.id} className="grid grid-cols-2 sm:grid-cols-6 gap-2 items-center rounded-lg border border-[#E5E7EB] dark:border-[#222834] p-2.5 bg-[#F7F8FA] dark:bg-[#0B0E11]">
                <FieldSelect
                  value={cond.leftIndicator}
                  onChange={(e) => updateCondition(cond.id, { leftIndicator: e.target.value as IndicatorName })}
                >
                  {['PRICE', 'SMA', 'EMA', 'RSI', 'MACD', 'BOLLINGER', 'ATR', 'STOCHASTIC', 'VWAP'].map((ind) => (
                    <option key={ind} value={ind}>{ind}</option>
                  ))}
                </FieldSelect>
                <FieldInput
                  type="number"
                  min={1}
                  value={cond.leftPeriod}
                  onChange={(e) => updateCondition(cond.id, { leftPeriod: Number(e.target.value) })}
                  aria-label="Left period"
                />
                <FieldSelect
                  value={cond.operator}
                  onChange={(e) => updateCondition(cond.id, { operator: e.target.value as RuleOperator })}
                >
                  <option value="GT">&gt; Greater</option>
                  <option value="LT">&lt; Less</option>
                  <option value="GTE">&gt;=</option>
                  <option value="LTE">&lt;=</option>
                  <option value="CROSSES_ABOVE">Crosses Above</option>
                  <option value="CROSSES_BELOW">Crosses Below</option>
                </FieldSelect>
                <FieldSelect
                  value={cond.rightType}
                  onChange={(e) => updateCondition(cond.id, { rightType: e.target.value as 'VALUE' | 'INDICATOR' })}
                >
                  <option value="VALUE">Static Value</option>
                  <option value="INDICATOR">Indicator</option>
                </FieldSelect>
                {cond.rightType === 'VALUE' ? (
                  <FieldInput
                    type="number"
                    step="0.01"
                    value={cond.rightValue ?? 0}
                    onChange={(e) => updateCondition(cond.id, { rightValue: Number(e.target.value) })}
                  />
                ) : (
                  <div className="flex gap-1">
                    <FieldSelect
                      value={cond.rightIndicator || 'EMA'}
                      onChange={(e) => updateCondition(cond.id, { rightIndicator: e.target.value as IndicatorName })}
                    >
                      {['SMA', 'EMA', 'BOLLINGER', 'VWAP'].map((ind) => (
                        <option key={ind} value={ind}>{ind}</option>
                      ))}
                    </FieldSelect>
                    <FieldInput
                      type="number"
                      min={1}
                      value={cond.rightPeriod ?? 21}
                      onChange={(e) => updateCondition(cond.id, { rightPeriod: Number(e.target.value) })}
                      className="w-16"
                    />
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => removeCondition(cond.id)}
                  className="justify-self-end p-1.5 text-[#6B7280] hover:text-[#EF4444] cursor-pointer"
                  aria-label="Remove rule"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        </div>
      </Surface>

      {report && (
        <div className="space-y-6">
          <div className="rounded-lg border border-[#F59E0B]/35 bg-[#F59E0B]/10 p-3 text-xs font-medium text-[#D97706] dark:text-[#F59E0B]">
            SIMULATED HISTORICAL BACKTEST · {report.disclaimer} Evaluated causally across {report.barsEvaluated} historical bars.
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <StatMetric
              label="Simulated Net Profit"
              value={`${report.metrics.netProfit >= 0 ? '+' : ''}$${report.metrics.netProfit.toFixed(2)}`}
              subValue={`Final equity: $${report.metrics.finalBalance.toFixed(2)}`}
              tone={report.metrics.netProfit >= 0 ? 'positive' : 'negative'}
            />
            <StatMetric
              label="Win Rate / Trades"
              value={`${report.metrics.winRatePct.toFixed(1)}%`}
              subValue={`${report.metrics.wins}W / ${report.metrics.losses}L (${report.metrics.totalTrades} total)`}
            />
            <StatMetric
              label="Max Drawdown"
              value={`${report.metrics.maxDrawdownPct.toFixed(2)}%`}
              subValue={`$${report.metrics.maxDrawdownUsd.toFixed(2)} peak-to-trough`}
              tone="warning"
            />
            <StatMetric
              label="Profit Factor / Sharpe"
              value={`${report.metrics.profitFactor.toFixed(2)}`}
              subValue={`Sharpe-like: ${report.metrics.sharpeRatio.toFixed(2)} · Max streak: ${report.metrics.maxConsecutiveLosses}L`}
            />
          </div>

          <Surface className="p-5">
            <h2 className="text-base font-semibold mb-4">Simulated Equity Curve</h2>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={report.equityCurve}>
                  <XAxis dataKey="time" hide />
                  <YAxis domain={['auto', 'auto']} tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Area type="monotone" dataKey="equity" stroke="#00B894" fill="#00B894" fillOpacity={0.15} strokeWidth={2} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </Surface>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Surface className="p-5">
              <h3 className="text-sm font-semibold mb-3">In-Sample vs Out-of-Sample Split</h3>
              <div className="grid grid-cols-2 gap-4 text-sm font-mono">
                <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] p-3">
                  <div className="text-xs text-[#6B7280] font-sans">In-Sample (70%)</div>
                  <div className="mt-1 font-bold">${report.inSampleMetrics.netProfit.toFixed(2)}</div>
                  <div className="text-xs text-[#6B7280]">{report.inSampleMetrics.totalTrades} trades · {report.inSampleMetrics.winRatePct}% win</div>
                </div>
                <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] p-3">
                  <div className="text-xs text-[#6B7280] font-sans">Out-of-Sample (30%)</div>
                  <div className="mt-1 font-bold">${report.outOfSampleMetrics.netProfit.toFixed(2)}</div>
                  <div className="text-xs text-[#6B7280]">{report.outOfSampleMetrics.totalTrades} trades · {report.outOfSampleMetrics.winRatePct}% win</div>
                </div>
              </div>
            </Surface>

            <Surface className="p-5">
              <h3 className="text-sm font-semibold mb-3">Walk-Forward Stability Folds</h3>
              <div className="space-y-2 text-xs font-mono">
                {report.walkForwardFolds.map((f) => (
                  <div key={f.fold} className="flex items-center justify-between border-b border-[#E5E7EB] dark:border-[#222834] pb-1.5">
                    <span>Fold {f.fold} ({f.bars} bars)</span>
                    <span>{f.trades} trades · {f.winRatePct}%</span>
                    <span className={f.netProfit >= 0 ? 'text-[#00B894]' : 'text-[#EF4444]'}>
                      {f.netProfit >= 0 ? '+' : ''}${f.netProfit.toFixed(2)}
                    </span>
                  </div>
                ))}
              </div>
            </Surface>
          </div>
        </div>
      )}
    </div>
  );
}
