import type { CandleBar, IndicatorName, StrategyCondition, StrategyDSL } from '../../shared/types.ts';

export function computeSMA(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function computeEMA(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  const k = 2 / (period + 1);
  let seed = 0;
  for (let i = 0; i < period; i++) seed += values[i];
  let prev = seed / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function computeRSI(closes: number[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(closes.length).fill(null);
  if (period <= 0 || closes.length <= period) return out;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export function computeMACD(
  closes: number[],
  fast = 12,
  slow = 26,
  signalPeriod = 9
): { macd: Array<number | null>; signal: Array<number | null>; histogram: Array<number | null> } {
  const emaFast = computeEMA(closes, fast);
  const emaSlow = computeEMA(closes, slow);
  const macdLine: Array<number | null> = closes.map((_, i) =>
    emaFast[i] !== null && emaSlow[i] !== null ? emaFast[i]! - emaSlow[i]! : null
  );

  const validStart = macdLine.findIndex((v) => v !== null);
  const signalLine: Array<number | null> = new Array(closes.length).fill(null);
  const histogram: Array<number | null> = new Array(closes.length).fill(null);

  if (validStart !== -1) {
    const slice = macdLine.slice(validStart).map((v) => v ?? 0);
    const sigSlice = computeEMA(slice, signalPeriod);
    for (let i = 0; i < sigSlice.length; i++) {
      const idx = validStart + i;
      signalLine[idx] = sigSlice[i];
      if (macdLine[idx] !== null && sigSlice[i] !== null) {
        histogram[idx] = macdLine[idx]! - sigSlice[i]!;
      }
    }
  }
  return { macd: macdLine, signal: signalLine, histogram };
}

export function computeBollingerBands(
  closes: number[],
  period = 20,
  multiplier = 2
): { upper: Array<number | null>; middle: Array<number | null>; lower: Array<number | null> } {
  const middle = computeSMA(closes, period);
  const upper: Array<number | null> = new Array(closes.length).fill(null);
  const lower: Array<number | null> = new Array(closes.length).fill(null);

  for (let i = period - 1; i < closes.length; i++) {
    const mean = middle[i]!;
    let variance = 0;
    for (let j = i - period + 1; j <= i; j++) {
      variance += Math.pow(closes[j] - mean, 2);
    }
    const std = Math.sqrt(variance / period);
    upper[i] = mean + multiplier * std;
    lower[i] = mean - multiplier * std;
  }

  return { upper, middle, lower };
}

export function computeATR(candles: CandleBar[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(candles.length).fill(null);
  if (candles.length <= period) return out;
  const trs: number[] = [candles[0].high - candles[0].low];
  for (let i = 1; i < candles.length; i++) {
    const prevClose = candles[i - 1].close;
    const tr = Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - prevClose),
      Math.abs(candles[i].low - prevClose)
    );
    trs.push(tr);
  }
  let sum = 0;
  for (let i = 0; i < period; i++) sum += trs[i];
  let prevAtr = sum / period;
  out[period - 1] = prevAtr;
  for (let i = period; i < candles.length; i++) {
    prevAtr = (prevAtr * (period - 1) + trs[i]) / period;
    out[i] = prevAtr;
  }
  return out;
}

export function computeStochastic(
  candles: CandleBar[],
  kPeriod = 14,
  dPeriod = 3
): { k: Array<number | null>; d: Array<number | null> } {
  const k: Array<number | null> = new Array(candles.length).fill(null);
  for (let i = kPeriod - 1; i < candles.length; i++) {
    let low = Infinity;
    let high = -Infinity;
    for (let j = i - kPeriod + 1; j <= i; j++) {
      if (candles[j].low < low) low = candles[j].low;
      if (candles[j].high > high) high = candles[j].high;
    }
    const range = high - low;
    k[i] = range === 0 ? 50 : ((candles[i].close - low) / range) * 100;
  }

  const d: Array<number | null> = new Array(candles.length).fill(null);
  for (let i = kPeriod - 1 + dPeriod - 1; i < candles.length; i++) {
    let sum = 0;
    let valid = true;
    for (let j = i - dPeriod + 1; j <= i; j++) {
      if (k[j] === null) {
        valid = false;
        break;
      }
      sum += k[j]!;
    }
    if (valid) d[i] = sum / dPeriod;
  }
  return { k, d };
}

export function computeVWAP(candles: CandleBar[]): Array<number | null> {
  const out: Array<number | null> = new Array(candles.length).fill(null);
  let cumulativeTypical = 0;
  for (let i = 0; i < candles.length; i++) {
    const tp = (candles[i].high + candles[i].low + candles[i].close) / 3;
    cumulativeTypical += tp;
    out[i] = cumulativeTypical / (i + 1);
  }
  return out;
}

function resolveSeriesAt(candlesSlice: CandleBar[], name: IndicatorName, period: number): Array<number | null> {
  const closes = candlesSlice.map((c) => c.close);
  switch (name) {
    case 'PRICE':
      return closes;
    case 'SMA':
      return computeSMA(closes, Math.max(1, period));
    case 'EMA':
      return computeEMA(closes, Math.max(1, period));
    case 'RSI':
      return computeRSI(closes, Math.max(2, period));
    case 'MACD':
      return computeMACD(closes).macd;
    case 'BOLLINGER':
      return computeBollingerBands(closes, Math.max(2, period)).middle;
    case 'ATR':
      return computeATR(candlesSlice, Math.max(2, period));
    case 'STOCHASTIC':
      return computeStochastic(candlesSlice, Math.max(2, period)).k;
    case 'VWAP':
      return computeVWAP(candlesSlice);
  }
}

function evaluateCondition(cond: StrategyCondition, causalCandles: CandleBar[]): boolean {
  const idx = causalCandles.length - 1;
  if (idx < 1) return false;

  const leftSeries = resolveSeriesAt(causalCandles, cond.leftIndicator, cond.leftPeriod);
  const leftNow = leftSeries[idx];
  const leftPrev = leftSeries[idx - 1];
  if (leftNow === null) return false;

  let rightNow: number | null = null;
  let rightPrev: number | null = null;

  if (cond.rightType === 'VALUE') {
    rightNow = cond.rightValue ?? 0;
    rightPrev = rightNow;
  } else {
    const rightSeries = resolveSeriesAt(causalCandles, cond.rightIndicator || 'EMA', cond.rightPeriod || 20);
    rightNow = rightSeries[idx];
    rightPrev = rightSeries[idx - 1];
  }

  if (rightNow === null) return false;

  switch (cond.operator) {
    case 'GT':
      return leftNow > rightNow;
    case 'LT':
      return leftNow < rightNow;
    case 'GTE':
      return leftNow >= rightNow;
    case 'LTE':
      return leftNow <= rightNow;
    case 'CROSSES_ABOVE':
      return leftPrev !== null && rightPrev !== null && leftPrev <= rightPrev && leftNow > rightNow;
    case 'CROSSES_BELOW':
      return leftPrev !== null && rightPrev !== null && leftPrev >= rightPrev && leftNow < rightNow;
  }
}

/**
 * Strictly causal strategy signal evaluator:
 * Only inspects candles[0..barIndex] to guarantee zero look-ahead bias.
 */
export function evaluateStrategySignalAtBar(
  dsl: StrategyDSL,
  allCandles: CandleBar[],
  barIndex: number
): { entryTriggered: boolean; direction: 'CALL' | 'PUT' } {
  const causalSlice = allCandles.slice(0, barIndex + 1);
  if (causalSlice.length < 2 || dsl.entryConditions.length === 0) {
    return { entryTriggered: false, direction: 'CALL' };
  }

  const results = dsl.entryConditions.map((c) => evaluateCondition(c, causalSlice));
  const triggered = dsl.combinator === 'AND' ? results.every(Boolean) : results.some(Boolean);

  let direction: 'CALL' | 'PUT' = 'CALL';
  if (dsl.contractDirection === 'CALL' || dsl.contractDirection === 'PUT') {
    direction = dsl.contractDirection;
  } else {
    // AUTO direction infers momentum polarity from last closed candle & RSI
    const closes = causalSlice.map((c) => c.close);
    const fastEma = computeEMA(closes, 9);
    const slowEma = computeEMA(closes, 21);
    const f = fastEma[fastEma.length - 1];
    const s = slowEma[slowEma.length - 1];
    direction = f !== null && s !== null && f < s ? 'PUT' : 'CALL';
  }

  return { entryTriggered: triggered, direction };
}
