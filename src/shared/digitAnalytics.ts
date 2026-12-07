import type { QuantisContractType } from './types.ts';

export type DigitSampleWindow = 100 | 200 | 500 | 1000;

export interface DigitBin {
  digit: number;
  count: number;
  pct: number;
  isHighest: boolean;
  isLowest: boolean;
}

export interface DigitStreakInfo {
  currentLabel: 'EVEN' | 'ODD' | 'RISE' | 'FALL' | 'UNCHANGED' | 'NONE';
  currentLength: number;
  longestEvenStreak: number;
  longestOddStreak: number;
  longestRiseStreak: number;
  longestFallStreak: number;
}

export interface DigitTickPoint {
  quote: number;
  formattedQuote: string;
  epoch: number;
  lastDigit: number;
  parity: 'EVEN' | 'ODD';
  move: 'RISE' | 'FALL' | 'UNCHANGED';
}

export interface DigitAnalyticsSummary {
  symbol: string;
  pip: number;
  decimalPlaces: number;
  sampleSizeRequested: DigitSampleWindow;
  sampleSizeActual: number;
  latestQuote: number | null;
  latestFormattedQuote: string | null;
  latestDigit: number | null;
  bins: DigitBin[];
  highestDigits: number[];
  lowestDigits: number[];
  highestCount: number;
  lowestCount: number;
  evenCount: number;
  oddCount: number;
  evenPct: number;
  oddPct: number;
  riseCount: number;
  fallCount: number;
  unchangedCount: number;
  risePct: number;
  fallPct: number;
  unchangedPct: number;
  parityStreak: {
    current: 'EVEN' | 'ODD' | 'NONE';
    length: number;
    longestEven: number;
    longestOdd: number;
  };
  directionStreak: {
    current: 'RISE' | 'FALL' | 'UNCHANGED' | 'NONE';
    length: number;
    longestRise: number;
    longestFall: number;
  };
  overUnderByBarrier: Array<{
    barrier: number;
    overCount: number;
    underCount: number;
    equalCount: number;
    overPct: number;
    underPct: number;
    equalPct: number;
  }>;
  last20Digits: Array<{ digit: number; parity: 'EVEN' | 'ODD'; quote: string; epoch: number }>;
  last20Moves: Array<'RISE' | 'FALL' | 'UNCHANGED'>;
  last50Ticks: DigitTickPoint[];
}

export function getDecimalPlacesFromPip(pip: number): number {
  if (!Number.isFinite(pip) || pip <= 0) return 2;
  const normalized = pip >= 1 ? 0 : Math.round(-Math.log10(pip));
  return Math.max(0, Math.min(8, normalized));
}

export function formatQuoteWithPip(quote: number, pip: number): string {
  if (!Number.isFinite(quote)) return '';
  const decimals = getDecimalPlacesFromPip(pip);
  return quote.toFixed(decimals);
}

export function extractLastDigit(quote: number, pip: number): number | null {
  if (!Number.isFinite(quote)) return null;
  const formatted = formatQuoteWithPip(quote, pip);
  const digitsOnly = formatted.replace(/[^0-9]/g, '');
  if (!digitsOnly) return null;
  const ch = digitsOnly.charAt(digitsOnly.length - 1);
  const digit = Number(ch);
  return Number.isInteger(digit) && digit >= 0 && digit <= 9 ? digit : null;
}

export function computeDigitAnalytics(params: {
  symbol: string;
  pip: number;
  ticks: Array<{ quote: number; epoch: number }>;
  sampleWindow?: DigitSampleWindow;
}): DigitAnalyticsSummary {
  const sampleWindow: DigitSampleWindow = params.sampleWindow || 100;
  const pip = Number.isFinite(params.pip) && params.pip > 0 ? params.pip : 0.01;
  const decimalPlaces = getDecimalPlacesFromPip(pip);

  const sliced = params.ticks
    .filter((t) => typeof t.quote === 'number' && Number.isFinite(t.quote))
    .slice(-sampleWindow);

  const points: DigitTickPoint[] = [];
  for (let i = 0; i < sliced.length; i++) {
    const cur = sliced[i];
    const formattedQuote = formatQuoteWithPip(cur.quote, pip);
    const digit = extractLastDigit(cur.quote, pip);
    if (digit === null) continue;
    const parity: 'EVEN' | 'ODD' = digit % 2 === 0 ? 'EVEN' : 'ODD';
    let move: 'RISE' | 'FALL' | 'UNCHANGED' = 'UNCHANGED';
    if (i > 0) {
      const prev = sliced[i - 1].quote;
      if (cur.quote > prev) move = 'RISE';
      else if (cur.quote < prev) move = 'FALL';
    }
    points.push({
      quote: cur.quote,
      formattedQuote,
      epoch: cur.epoch,
      lastDigit: digit,
      parity,
      move,
    });
  }

  const total = points.length;
  const counts = new Array<number>(10).fill(0);
  let evenCount = 0;
  let oddCount = 0;
  let riseCount = 0;
  let fallCount = 0;
  let unchangedCount = 0;

  let curParityRun = 0;
  let curParityLabel: 'EVEN' | 'ODD' | 'NONE' = 'NONE';
  let longestEven = 0;
  let longestOdd = 0;

  let curDirRun = 0;
  let curDirLabel: 'RISE' | 'FALL' | 'UNCHANGED' | 'NONE' = 'NONE';
  let longestRise = 0;
  let longestFall = 0;

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    counts[p.lastDigit] += 1;

    if (p.parity === 'EVEN') {
      evenCount += 1;
      curParityRun = curParityLabel === 'EVEN' ? curParityRun + 1 : 1;
      curParityLabel = 'EVEN';
      if (curParityRun > longestEven) longestEven = curParityRun;
    } else {
      oddCount += 1;
      curParityRun = curParityLabel === 'ODD' ? curParityRun + 1 : 1;
      curParityLabel = 'ODD';
      if (curParityRun > longestOdd) longestOdd = curParityRun;
    }

    if (i > 0) {
      if (p.move === 'RISE') riseCount += 1;
      else if (p.move === 'FALL') fallCount += 1;
      else unchangedCount += 1;

      if (p.move === curDirLabel) {
        curDirRun += 1;
      } else {
        curDirLabel = p.move;
        curDirRun = 1;
      }
      if (p.move === 'RISE' && curDirRun > longestRise) longestRise = curDirRun;
      if (p.move === 'FALL' && curDirRun > longestFall) longestFall = curDirRun;
    }
  }

  const highestCount = total > 0 ? Math.max(...counts) : 0;
  const lowestCount = total > 0 ? Math.min(...counts) : 0;
  const highestDigits = total > 0 ? counts.map((c, d) => (c === highestCount ? d : -1)).filter((d) => d >= 0) : [];
  const lowestDigits = total > 0 ? counts.map((c, d) => (c === lowestCount ? d : -1)).filter((d) => d >= 0) : [];

  const bins: DigitBin[] = counts.map((count, digit) => ({
    digit,
    count,
    pct: total > 0 ? Number(((count / total) * 100).toFixed(2)) : 0,
    isHighest: total > 0 && highestCount !== lowestCount && count === highestCount,
    isLowest: total > 0 && highestCount !== lowestCount && count === lowestCount,
  }));

  const transitionsTotal = Math.max(0, total - 1);
  const overUnderByBarrier = Array.from({ length: 10 }, (_, barrier) => {
    let overCount = 0;
    let underCount = 0;
    let equalCount = 0;
    for (let d = 0; d < 10; d++) {
      if (d > barrier) overCount += counts[d];
      else if (d < barrier) underCount += counts[d];
      else equalCount += counts[d];
    }
    return {
      barrier,
      overCount,
      underCount,
      equalCount,
      overPct: total > 0 ? Number(((overCount / total) * 100).toFixed(2)) : 0,
      underPct: total > 0 ? Number(((underCount / total) * 100).toFixed(2)) : 0,
      equalPct: total > 0 ? Number(((equalCount / total) * 100).toFixed(2)) : 0,
    };
  });

  const latest = total > 0 ? points[total - 1] : null;

  return {
    symbol: params.symbol,
    pip,
    decimalPlaces,
    sampleSizeRequested: sampleWindow,
    sampleSizeActual: total,
    latestQuote: latest ? latest.quote : null,
    latestFormattedQuote: latest ? latest.formattedQuote : null,
    latestDigit: latest ? latest.lastDigit : null,
    bins,
    highestDigits,
    lowestDigits,
    highestCount,
    lowestCount,
    evenCount,
    oddCount,
    evenPct: total > 0 ? Number(((evenCount / total) * 100).toFixed(2)) : 0,
    oddPct: total > 0 ? Number(((oddCount / total) * 100).toFixed(2)) : 0,
    riseCount,
    fallCount,
    unchangedCount,
    risePct: transitionsTotal > 0 ? Number(((riseCount / transitionsTotal) * 100).toFixed(2)) : 0,
    fallPct: transitionsTotal > 0 ? Number(((fallCount / transitionsTotal) * 100).toFixed(2)) : 0,
    unchangedPct: transitionsTotal > 0 ? Number(((unchangedCount / transitionsTotal) * 100).toFixed(2)) : 0,
    parityStreak: {
      current: curParityLabel,
      length: curParityRun,
      longestEven,
      longestOdd,
    },
    directionStreak: {
      current: curDirLabel,
      length: curDirRun,
      longestRise,
      longestFall,
    },
    overUnderByBarrier,
    last20Digits: points.slice(-20).map((p) => ({
      digit: p.lastDigit,
      parity: p.parity,
      quote: p.formattedQuote,
      epoch: p.epoch,
    })),
    last20Moves: points.slice(-20).slice(1).map((p) => p.move),
    last50Ticks: points.slice(-50),
  };
}

export function isDigitBarrierRequired(contractType: QuantisContractType): boolean {
  return (
    contractType === 'DIGITOVER' ||
    contractType === 'DIGITUNDER' ||
    contractType === 'DIGITMATCH' ||
    contractType === 'DIGITDIFF'
  );
}

export interface MartingaleProgressionStep {
  step: number;
  stake: number;
  cumulativeExposure: number;
}

export function computeMartingaleProgression(
  baseStake: number,
  multiplier: number,
  maxSteps: number
): MartingaleProgressionStep[] {
  const safeBase = Number.isFinite(baseStake) && baseStake > 0 ? baseStake : 1;
  const safeMult = Number.isFinite(multiplier) && multiplier >= 1.1 ? multiplier : 2;
  const safeSteps = Math.max(0, Math.min(5, Math.floor(maxSteps)));
  const rows: MartingaleProgressionStep[] = [];
  let cumulative = 0;
  for (let step = 0; step <= safeSteps; step++) {
    const stake = Number((safeBase * Math.pow(safeMult, step)).toFixed(2));
    cumulative = Number((cumulative + stake).toFixed(2));
    rows.push({ step, stake, cumulativeExposure: cumulative });
  }
  return rows;
}

