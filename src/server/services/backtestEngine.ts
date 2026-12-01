import type { CandleBar, StrategyDSL, StrategyTemplateKey } from '../../shared/types.ts';
import { evaluateStrategySignalAtBar } from './indicators.ts';

export interface StrategyTemplateDefinition {
  key: StrategyTemplateKey;
  name: string;
  category: string;
  description: string;
  dsl: StrategyDSL;
}

export const STRATEGY_TEMPLATES: StrategyTemplateDefinition[] = [
  {
    key: 'MA_CROSSOVER',
    name: 'Moving Average Crossover',
    category: 'Trend Following',
    description: 'Triggers when a fast EMA(9) crosses above or below a slower EMA(21) baseline.',
    dsl: {
      combinator: 'AND',
      timeframe: '60',
      contractDirection: 'AUTO',
      duration: 5,
      durationUnit: 't',
      entryConditions: [
        {
          id: 'ma_cross_1',
          leftIndicator: 'EMA',
          leftPeriod: 9,
          operator: 'CROSSES_ABOVE',
          rightType: 'INDICATOR',
          rightIndicator: 'EMA',
          rightPeriod: 21,
        },
      ],
      exitConditions: [],
    },
  },
  {
    key: 'RSI_REVERSAL',
    name: 'RSI Mean Reversion',
    category: 'Mean Reversion',
    description: 'Detects oversold exhaustion when RSI(14) drops below 30 before mean recovery.',
    dsl: {
      combinator: 'AND',
      timeframe: '60',
      contractDirection: 'CALL',
      duration: 5,
      durationUnit: 't',
      entryConditions: [
        {
          id: 'rsi_1',
          leftIndicator: 'RSI',
          leftPeriod: 14,
          operator: 'LT',
          rightType: 'VALUE',
          rightValue: 30,
        },
      ],
      exitConditions: [],
    },
  },
  {
    key: 'MACD_MOMENTUM',
    name: 'MACD Momentum Impulse',
    category: 'Momentum',
    description: 'Enters when MACD turns positive above zero and price holds above EMA(20).',
    dsl: {
      combinator: 'AND',
      timeframe: '300',
      contractDirection: 'CALL',
      duration: 2,
      durationUnit: 'm',
      entryConditions: [
        {
          id: 'macd_1',
          leftIndicator: 'MACD',
          leftPeriod: 12,
          operator: 'GT',
          rightType: 'VALUE',
          rightValue: 0,
        },
        {
          id: 'macd_2',
          leftIndicator: 'PRICE',
          leftPeriod: 1,
          operator: 'GT',
          rightType: 'INDICATOR',
          rightIndicator: 'EMA',
          rightPeriod: 20,
        },
      ],
      exitConditions: [],
    },
  },
  {
    key: 'BOLLINGER_BANDS',
    name: 'Bollinger Midband Pullback',
    category: 'Volatility Mean Reversion',
    description: 'Monitors price crossing back above the 20-period Bollinger baseline while RSI stays balanced.',
    dsl: {
      combinator: 'AND',
      timeframe: '60',
      contractDirection: 'CALL',
      duration: 5,
      durationUnit: 't',
      entryConditions: [
        {
          id: 'bb_1',
          leftIndicator: 'PRICE',
          leftPeriod: 1,
          operator: 'CROSSES_ABOVE',
          rightType: 'INDICATOR',
          rightIndicator: 'BOLLINGER',
          rightPeriod: 20,
        },
      ],
      exitConditions: [],
    },
  },
  {
    key: 'TREND_FOLLOWING',
    name: 'EMA + VWAP Trend Alignment',
    category: 'Trend Following',
    description: 'Requires price above VWAP and fast SMA(10) above slow SMA(30) for directional continuation.',
    dsl: {
      combinator: 'AND',
      timeframe: '300',
      contractDirection: 'CALL',
      duration: 3,
      durationUnit: 'm',
      entryConditions: [
        {
          id: 'tf_1',
          leftIndicator: 'PRICE',
          leftPeriod: 1,
          operator: 'GT',
          rightType: 'INDICATOR',
          rightIndicator: 'VWAP',
          rightPeriod: 1,
        },
        {
          id: 'tf_2',
          leftIndicator: 'SMA',
          leftPeriod: 10,
          operator: 'GT',
          rightType: 'INDICATOR',
          rightIndicator: 'SMA',
          rightPeriod: 30,
        },
      ],
      exitConditions: [],
    },
  },
  {
    key: 'BREAKOUT',
    name: 'Volatility Breakout Filter',
    category: 'Breakout',
    description: 'Captures directional breaks above SMA(50) supported by elevated Stochastic momentum.',
    dsl: {
      combinator: 'AND',
      timeframe: '900',
      contractDirection: 'CALL',
      duration: 5,
      durationUnit: 'm',
      entryConditions: [
        {
          id: 'brk_1',
          leftIndicator: 'PRICE',
          leftPeriod: 1,
          operator: 'CROSSES_ABOVE',
          rightType: 'INDICATOR',
          rightIndicator: 'SMA',
          rightPeriod: 50,
        },
        {
          id: 'brk_2',
          leftIndicator: 'STOCHASTIC',
          leftPeriod: 14,
          operator: 'GT',
          rightType: 'VALUE',
          rightValue: 60,
        },
      ],
      exitConditions: [],
    },
  },
  {
    key: 'VOLATILITY_BASED',
    name: 'ATR Regime Expansion',
    category: 'Volatility Regime',
    description: 'Filters entries to active ATR(14) expansion regimes paired with EMA(12) trend direction.',
    dsl: {
      combinator: 'AND',
      timeframe: '300',
      contractDirection: 'AUTO',
      duration: 2,
      durationUnit: 'm',
      entryConditions: [
        {
          id: 'vol_1',
          leftIndicator: 'ATR',
          leftPeriod: 14,
          operator: 'GT',
          rightType: 'VALUE',
          rightValue: 0.05,
        },
        {
          id: 'vol_2',
          leftIndicator: 'PRICE',
          leftPeriod: 1,
          operator: 'GT',
          rightType: 'INDICATOR',
          rightIndicator: 'EMA',
          rightPeriod: 12,
        },
      ],
      exitConditions: [],
    },
  },
  {
    key: 'MULTI_INDICATOR',
    name: 'Multi-Factor Quant Consensus',
    category: 'Multi-Factor',
    description: 'Combines EMA trend alignment, RSI confirmation band, and VWAP positioning.',
    dsl: {
      combinator: 'AND',
      timeframe: '60',
      contractDirection: 'CALL',
      duration: 1,
      durationUnit: 'm',
      entryConditions: [
        {
          id: 'multi_1',
          leftIndicator: 'EMA',
          leftPeriod: 8,
          operator: 'GT',
          rightType: 'INDICATOR',
          rightIndicator: 'EMA',
          rightPeriod: 21,
        },
        {
          id: 'multi_2',
          leftIndicator: 'RSI',
          leftPeriod: 14,
          operator: 'GTE',
          rightType: 'VALUE',
          rightValue: 52,
        },
        {
          id: 'multi_3',
          leftIndicator: 'PRICE',
          leftPeriod: 1,
          operator: 'GT',
          rightType: 'INDICATOR',
          rightIndicator: 'VWAP',
          rightPeriod: 1,
        },
      ],
      exitConditions: [],
    },
  },
  {
    key: 'CUSTOM_RULE',
    name: 'Custom Declarative Builder',
    category: 'Custom',
    description: 'Build your own declarative AND/OR rule set from validated technical indicators.',
    dsl: {
      combinator: 'AND',
      timeframe: '60',
      contractDirection: 'CALL',
      duration: 5,
      durationUnit: 't',
      entryConditions: [
        {
          id: 'cust_1',
          leftIndicator: 'RSI',
          leftPeriod: 14,
          operator: 'LT',
          rightType: 'VALUE',
          rightValue: 35,
        },
      ],
      exitConditions: [],
    },
  },
];

export interface SimulatedTradeResult {
  barIndex: number;
  entryTime: number;
  exitTime: number;
  direction: 'CALL' | 'PUT';
  entryPrice: number;
  exitPrice: number;
  stake: number;
  pnl: number;
  outcome: 'WIN' | 'LOSS';
}

export interface BacktestMetrics {
  totalTrades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  netProfit: number;
  grossProfit: number;
  grossLoss: number;
  profitFactor: number;
  maxDrawdownUsd: number;
  maxDrawdownPct: number;
  sharpeRatio: number;
  maxConsecutiveLosses: number;
  finalBalance: number;
}

export interface BacktestReport {
  isSimulated: true;
  disclaimer: string;
  barsEvaluated: number;
  initialCapital: number;
  stake: number;
  payoutRate: number;
  metrics: BacktestMetrics;
  inSampleMetrics: BacktestMetrics;
  outOfSampleMetrics: BacktestMetrics;
  walkForwardFolds: Array<{ fold: number; bars: number; trades: number; netProfit: number; winRatePct: number }>;
  equityCurve: Array<{ time: number; equity: number }>;
  trades: SimulatedTradeResult[];
}

function summarizeTrades(trades: SimulatedTradeResult[], initialCapital: number): BacktestMetrics {
  let equity = initialCapital;
  let peak = initialCapital;
  let maxDdUsd = 0;
  let maxDdPct = 0;
  let wins = 0;
  let losses = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let currentStreak = 0;
  let maxStreak = 0;
  const returns: number[] = [];

  for (const t of trades) {
    equity += t.pnl;
    if (equity > peak) peak = equity;
    const dd = peak - equity;
    if (dd > maxDdUsd) maxDdUsd = dd;
    const ddPct = peak > 0 ? (dd / peak) * 100 : 0;
    if (ddPct > maxDdPct) maxDdPct = ddPct;

    if (t.pnl >= 0) {
      wins += 1;
      grossProfit += t.pnl;
      currentStreak = 0;
    } else {
      losses += 1;
      grossLoss += Math.abs(t.pnl);
      currentStreak += 1;
      if (currentStreak > maxStreak) maxStreak = currentStreak;
    }
    returns.push(t.pnl / Math.max(1, initialCapital));
  }

  let sharpe = 0;
  if (returns.length > 1) {
    const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
    const variance = returns.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / (returns.length - 1);
    const std = Math.sqrt(variance);
    sharpe = std > 0 ? (mean / std) * Math.sqrt(returns.length) : 0;
  }

  const total = trades.length;
  return {
    totalTrades: total,
    wins,
    losses,
    winRatePct: total > 0 ? Number(((wins / total) * 100).toFixed(2)) : 0,
    netProfit: Number((equity - initialCapital).toFixed(2)),
    grossProfit: Number(grossProfit.toFixed(2)),
    grossLoss: Number(grossLoss.toFixed(2)),
    profitFactor: grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(2)) : grossProfit > 0 ? 99 : 0,
    maxDrawdownUsd: Number(maxDdUsd.toFixed(2)),
    maxDrawdownPct: Number(maxDdPct.toFixed(2)),
    sharpeRatio: Number(sharpe.toFixed(2)),
    maxConsecutiveLosses: maxStreak,
    finalBalance: Number(equity.toFixed(2)),
  };
}

/**
 * Strictly causal historical simulation:
 * Signals at bar `i` only observe bars `0..i` and settle strictly on future closed bars `i + holdBars`.
 */
export function runCausalBacktest(params: {
  candles: CandleBar[];
  dsl: StrategyDSL;
  initialCapital?: number;
  stake?: number;
  payoutRate?: number;
  holdBars?: number;
  outOfSampleRatio?: number;
}): BacktestReport {
  const {
    candles,
    dsl,
    initialCapital = 1000,
    stake = 10,
    payoutRate = 0.88,
    holdBars = 2,
    outOfSampleRatio = 0.3,
  } = params;

  if (candles.length < 30) {
    throw new Error('At least 30 historical candles are required for statistical backtesting.');
  }

  const warmup = 26;
  const step = Math.max(1, holdBars);
  const simulatedTrades: SimulatedTradeResult[] = [];
  const equityCurve: Array<{ time: number; equity: number }> = [];
  let runningEquity = initialCapital;

  let i = warmup;
  while (i + step < candles.length) {
    const signal = evaluateStrategySignalAtBar(dsl, candles, i);
    if (signal.entryTriggered) {
      const entryBar = candles[i + 1];
      const exitBar = candles[i + step];
      const won =
        signal.direction === 'CALL'
          ? exitBar.close > entryBar.open
          : exitBar.close < entryBar.open;
      const pnl = won ? Number((stake * payoutRate).toFixed(2)) : -stake;
      runningEquity = Number((runningEquity + pnl).toFixed(2));
      simulatedTrades.push({
        barIndex: i,
        entryTime: entryBar.time,
        exitTime: exitBar.time,
        direction: signal.direction,
        entryPrice: entryBar.open,
        exitPrice: exitBar.close,
        stake,
        pnl,
        outcome: won ? 'WIN' : 'LOSS',
      });
      equityCurve.push({ time: exitBar.time, equity: runningEquity });
      i += step + 1;
    } else {
      i += 1;
    }
  }

  if (equityCurve.length === 0) {
    equityCurve.push({ time: candles[candles.length - 1].time, equity: initialCapital });
  }

  const splitBar = Math.floor(candles.length * (1 - outOfSampleRatio));
  const inSampleTrades = simulatedTrades.filter((t) => t.barIndex < splitBar);
  const outSampleTrades = simulatedTrades.filter((t) => t.barIndex >= splitBar);

  // 3-fold walk-forward partitioning
  const foldCount = 3;
  const foldSize = Math.floor((candles.length - warmup) / foldCount);
  const walkForwardFolds: BacktestReport['walkForwardFolds'] = [];
  for (let f = 0; f < foldCount; f++) {
    const startBar = warmup + f * foldSize;
    const endBar = f === foldCount - 1 ? candles.length - 1 : startBar + foldSize - 1;
    const foldTrades = simulatedTrades.filter((t) => t.barIndex >= startBar && t.barIndex <= endBar);
    const foldMetrics = summarizeTrades(foldTrades, initialCapital);
    walkForwardFolds.push({
      fold: f + 1,
      bars: endBar - startBar + 1,
      trades: foldMetrics.totalTrades,
      netProfit: foldMetrics.netProfit,
      winRatePct: foldMetrics.winRatePct,
    });
  }

  return {
    isSimulated: true,
    disclaimer: 'Simulated historical backtest. Past or simulated performance does not guarantee future execution results.',
    barsEvaluated: candles.length,
    initialCapital,
    stake,
    payoutRate,
    metrics: summarizeTrades(simulatedTrades, initialCapital),
    inSampleMetrics: summarizeTrades(inSampleTrades, initialCapital),
    outOfSampleMetrics: summarizeTrades(outSampleTrades, initialCapital),
    walkForwardFolds,
    equityCurve,
    trades: simulatedTrades.slice(-200),
  };
}
