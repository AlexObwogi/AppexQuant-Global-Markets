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
  points: DigitTickPoint[];
}

export interface DigitDeepStats {
  digit: number;
  count: number;
  pct: number;
  recent25Pct: number;
  recent50Pct: number;
  momentumDeltaPct: number;
  ticksSinceLastSeen: number | null;
  avgGap: number | null;
  maxGap: number;
  zScore: number;
  status: 'HOT' | 'COLD' | 'NEUTRAL';
}

export interface DigitTransitionCell {
  toDigit: number;
  count: number;
  pct: number;
}

export interface DigitTransitionRow {
  fromDigit: number;
  totalFrom: number;
  cells: DigitTransitionCell[];
  nextOverPct: number;
  nextUnderPct: number;
  nextEqualPct: number;
  nextEvenPct: number;
  nextOddPct: number;
  topNextDigits: number[];
}

export interface DigitUniformityStats {
  chiSquare: number;
  uniformityState: 'INSUFFICIENT_DATA' | 'UNIFORM' | 'MILD_SKEW' | 'SIGNIFICANT_SKEW';
  shannonEntropyBits: number;
  maxEntropyBits: number;
  repeatCount: number;
  repeatRatePct: number;
  longestRepeatRun: number;
}

export interface DigitParityFlipRow {
  parity: 'EVEN' | 'ODD';
  streakLength: number;
  reachedCount: number;
  flippedCount: number;
  continuedCount: number;
  flipPct: number;
}

export interface DigitPatternMatchResult {
  valid: boolean;
  mode: 'DIGITS' | 'PARITY' | 'DIRECTION' | 'INVALID';
  normalizedTokens: string[];
  error?: string;
  occurrences: number;
  nextDigitBins: Array<{ digit: number; count: number; pct: number }>;
  nextEvenPct: number;
  nextOddPct: number;
  nextOverPct: number;
  nextUnderPct: number;
  nextEqualPct: number;
  nextRisePct: number;
  nextFallPct: number;
}

export interface DigitContractEdgeCandidate {
  id: string;
  contractType: QuantisContractType;
  label: string;
  barrier?: string;
  sampleCount: number;
  empiricalWinPct: number;
  theoreticalWinPct: number;
  edgeDeltaPct: number;
  impliedFairOddsPct: number;
  rationale: string;
}

export interface AdvancedDigitAnalyticsBundle {
  deepStats: DigitDeepStats[];
  uniformity: DigitUniformityStats;
  transitionMatrix: DigitTransitionRow[];
  parityFlipTable: DigitParityFlipRow[];
  contractEdges: DigitContractEdgeCandidate[];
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
    points,
  };
}

export function computeAdvancedDigitAnalytics(
  summary: DigitAnalyticsSummary,
  barrier = 5
): AdvancedDigitAnalyticsBundle {
  const points = summary.points;
  const total = points.length;
  const recent25 = points.slice(-25);
  const recent50 = points.slice(-50);
  const safeBarrier = Math.max(0, Math.min(9, Math.floor(barrier)));

  // 1. Per-digit deep stats (gaps, z-score, momentum)
  const positions: number[][] = Array.from({ length: 10 }, () => []);
  const recent25Counts = new Array<number>(10).fill(0);
  const recent50Counts = new Array<number>(10).fill(0);

  for (let i = 0; i < total; i++) {
    positions[points[i].lastDigit].push(i);
  }
  for (const p of recent25) recent25Counts[p.lastDigit] += 1;
  for (const p of recent50) recent50Counts[p.lastDigit] += 1;

  const expectedMean = total * 0.1;
  const stdDev = total > 0 ? Math.sqrt(total * 0.1 * 0.9) : 0;

  const deepStats: DigitDeepStats[] = summary.bins.map((bin) => {
    const pos = positions[bin.digit];
    const recent25Pct =
      recent25.length > 0 ? Number(((recent25Counts[bin.digit] / recent25.length) * 100).toFixed(2)) : 0;
    const recent50Pct =
      recent50.length > 0 ? Number(((recent50Counts[bin.digit] / recent50.length) * 100).toFixed(2)) : 0;
    const momentumDeltaPct = Number((recent25Pct - bin.pct).toFixed(2));

    const lastIdx = pos.length > 0 ? pos[pos.length - 1] : null;
    const ticksSinceLastSeen = lastIdx !== null ? total - 1 - lastIdx : null;

    let avgGap: number | null = null;
    let maxGap = 0;
    if (total > 0) {
      if (pos.length === 0) {
        maxGap = total;
      } else {
        // Interior gaps between consecutive sightings
        const interiorGaps: number[] = [];
        let maxRun = pos[0]; // ticks absent before first occurrence
        for (let k = 1; k < pos.length; k++) {
          const between = pos[k] - pos[k - 1] - 1;
          interiorGaps.push(between);
          if (between > maxRun) maxRun = between;
        }
        const trailing = total - 1 - pos[pos.length - 1];
        if (trailing > maxRun) maxRun = trailing;
        maxGap = maxRun;

        if (interiorGaps.length > 0) {
          const sumGaps = interiorGaps.reduce((a, b) => a + b, 0);
          avgGap = Number((sumGaps / interiorGaps.length).toFixed(2));
        }
      }
    }

    const zScore = stdDev > 0 ? Number(((bin.count - expectedMean) / stdDev).toFixed(2)) : 0;
    const status: DigitDeepStats['status'] =
      zScore >= 1.25 ? 'HOT' : zScore <= -1.25 ? 'COLD' : 'NEUTRAL';

    return {
      digit: bin.digit,
      count: bin.count,
      pct: bin.pct,
      recent25Pct,
      recent50Pct,
      momentumDeltaPct,
      ticksSinceLastSeen,
      avgGap,
      maxGap,
      zScore,
      status,
    };
  });

  // 2. Global uniformity / entropy / repeat statistics
  let chiSquare = 0;
  let shannonEntropyBits = 0;
  if (total > 0) {
    for (const bin of summary.bins) {
      if (expectedMean > 0) {
        chiSquare += Math.pow(bin.count - expectedMean, 2) / expectedMean;
      }
      if (bin.count > 0) {
        const p = bin.count / total;
        shannonEntropyBits -= p * Math.log2(p);
      }
    }
  }
  chiSquare = Number(chiSquare.toFixed(2));
  shannonEntropyBits = Number(shannonEntropyBits.toFixed(3));

  const uniformityState: DigitUniformityStats['uniformityState'] =
    total < 20
      ? 'INSUFFICIENT_DATA'
      : chiSquare >= 16.92
        ? 'SIGNIFICANT_SKEW'
        : chiSquare >= 12.24
          ? 'MILD_SKEW'
          : 'UNIFORM';

  let repeatCount = 0;
  let longestRepeatRun = total > 0 ? 1 : 0;
  let curRepeatRun = total > 0 ? 1 : 0;
  for (let i = 1; i < total; i++) {
    if (points[i].lastDigit === points[i - 1].lastDigit) {
      repeatCount += 1;
      curRepeatRun += 1;
      if (curRepeatRun > longestRepeatRun) longestRepeatRun = curRepeatRun;
    } else {
      curRepeatRun = 1;
    }
  }
  const transitionsTotal = Math.max(0, total - 1);
  const repeatRatePct =
    transitionsTotal > 0 ? Number(((repeatCount / transitionsTotal) * 100).toFixed(2)) : 0;

  // 3. 10x10 Markov Transition Matrix
  const matrixCounts: number[][] = Array.from({ length: 10 }, () => new Array<number>(10).fill(0));
  const rowTotals = new Array<number>(10).fill(0);
  for (let i = 0; i < total - 1; i++) {
    const fromD = points[i].lastDigit;
    const toD = points[i + 1].lastDigit;
    matrixCounts[fromD][toD] += 1;
    rowTotals[fromD] += 1;
  }

  const transitionMatrix: DigitTransitionRow[] = matrixCounts.map((row, fromDigit) => {
    const rowTotal = rowTotals[fromDigit];
    const cells: DigitTransitionCell[] = row.map((count, toDigit) => ({
      toDigit,
      count,
      pct: rowTotal > 0 ? Number(((count / rowTotal) * 100).toFixed(1)) : 0,
    }));

    let nextOver = 0;
    let nextUnder = 0;
    let nextEqual = 0;
    let nextEven = 0;
    let nextOdd = 0;
    for (let toD = 0; toD < 10; toD++) {
      const c = row[toD];
      if (toD > safeBarrier) nextOver += c;
      else if (toD < safeBarrier) nextUnder += c;
      else nextEqual += c;
      if (toD % 2 === 0) nextEven += c;
      else nextOdd += c;
    }
    const maxCell = rowTotal > 0 ? Math.max(...row) : 0;
    const topNextDigits =
      maxCell > 0 ? row.map((c, d) => (c === maxCell ? d : -1)).filter((d) => d >= 0) : [];

    return {
      fromDigit,
      totalFrom: rowTotal,
      cells,
      nextOverPct: rowTotal > 0 ? Number(((nextOver / rowTotal) * 100).toFixed(1)) : 0,
      nextUnderPct: rowTotal > 0 ? Number(((nextUnder / rowTotal) * 100).toFixed(1)) : 0,
      nextEqualPct: rowTotal > 0 ? Number(((nextEqual / rowTotal) * 100).toFixed(1)) : 0,
      nextEvenPct: rowTotal > 0 ? Number(((nextEven / rowTotal) * 100).toFixed(1)) : 0,
      nextOddPct: rowTotal > 0 ? Number(((nextOdd / rowTotal) * 100).toFixed(1)) : 0,
      topNextDigits,
    };
  });

  // 4. Parity Streak Flip Probability Table (for k = 1..6)
  const parityFlipTable: DigitParityFlipRow[] = [];
  for (const targetParity of ['EVEN', 'ODD'] as const) {
    for (let streakLen = 1; streakLen <= 6; streakLen++) {
      let reachedCount = 0;
      let flippedCount = 0;
      let continuedCount = 0;

      let runLen = 0;
      let runParity: 'EVEN' | 'ODD' | null = null;
      for (let i = 0; i < total - 1; i++) {
        const curParity = points[i].parity;
        if (curParity === runParity) {
          runLen += 1;
        } else {
          runParity = curParity;
          runLen = 1;
        }
        if (runParity === targetParity && runLen === streakLen) {
          reachedCount += 1;
          const nextParity = points[i + 1].parity;
          if (nextParity === targetParity) continuedCount += 1;
          else flippedCount += 1;
        }
      }

      if (reachedCount > 0) {
        parityFlipTable.push({
          parity: targetParity,
          streakLength: streakLen,
          reachedCount,
          flippedCount,
          continuedCount,
          flipPct: Number(((flippedCount / reachedCount) * 100).toFixed(1)),
        });
      }
    }
  }

  // 5. Ranked Contract Edge Scanner
  const contractEdges: DigitContractEdgeCandidate[] = [];
  if (total > 0) {
    for (let b = 0; b <= 8; b++) {
      const stats = summary.overUnderByBarrier[b];
      const theo = Number(((9 - b) * 10).toFixed(2));
      const delta = Number((stats.overPct - theo).toFixed(2));
      contractEdges.push({
        id: `DIGITOVER:${b}`,
        contractType: 'DIGITOVER',
        label: `Digits Over ${b}`,
        barrier: String(b),
        sampleCount: total,
        empiricalWinPct: stats.overPct,
        theoreticalWinPct: theo,
        edgeDeltaPct: delta,
        impliedFairOddsPct: theo,
        rationale: `${stats.overCount}/${total} ticks (${stats.overPct.toFixed(1)}%) vs ${theo}% uniform baseline`,
      });
    }
    for (let b = 1; b <= 9; b++) {
      const stats = summary.overUnderByBarrier[b];
      const theo = Number((b * 10).toFixed(2));
      const delta = Number((stats.underPct - theo).toFixed(2));
      contractEdges.push({
        id: `DIGITUNDER:${b}`,
        contractType: 'DIGITUNDER',
        label: `Digits Under ${b}`,
        barrier: String(b),
        sampleCount: total,
        empiricalWinPct: stats.underPct,
        theoreticalWinPct: theo,
        edgeDeltaPct: delta,
        impliedFairOddsPct: theo,
        rationale: `${stats.underCount}/${total} ticks (${stats.underPct.toFixed(1)}%) vs ${theo}% uniform baseline`,
      });
    }
    for (const bin of summary.bins) {
      const diffPct = Number((100 - bin.pct).toFixed(2));
      const diffDelta = Number((diffPct - 90).toFixed(2));
      contractEdges.push({
        id: `DIGITDIFF:${bin.digit}`,
        contractType: 'DIGITDIFF',
        label: `Digits Differs ${bin.digit}`,
        barrier: String(bin.digit),
        sampleCount: total,
        empiricalWinPct: diffPct,
        theoreticalWinPct: 90,
        edgeDeltaPct: diffDelta,
        impliedFairOddsPct: 90,
        rationale: `Non-${bin.digit} appeared ${total - bin.count}/${total} ticks (${diffPct.toFixed(1)}%)`,
      });
      const matchDelta = Number((bin.pct - 10).toFixed(2));
      contractEdges.push({
        id: `DIGITMATCH:${bin.digit}`,
        contractType: 'DIGITMATCH',
        label: `Digits Matches ${bin.digit}`,
        barrier: String(bin.digit),
        sampleCount: total,
        empiricalWinPct: bin.pct,
        theoreticalWinPct: 10,
        edgeDeltaPct: matchDelta,
        impliedFairOddsPct: 10,
        rationale: `Digit ${bin.digit} hit ${bin.count}/${total} times (${bin.pct.toFixed(1)}% vs 10%)`,
      });
    }
    contractEdges.push({
      id: 'DIGITEVEN',
      contractType: 'DIGITEVEN',
      label: 'Digits Even',
      sampleCount: total,
      empiricalWinPct: summary.evenPct,
      theoreticalWinPct: 50,
      edgeDeltaPct: Number((summary.evenPct - 50).toFixed(2)),
      impliedFairOddsPct: 50,
      rationale: `${summary.evenCount}/${total} ticks even (${summary.evenPct.toFixed(1)}% vs 50%)`,
    });
    contractEdges.push({
      id: 'DIGITODD',
      contractType: 'DIGITODD',
      label: 'Digits Odd',
      sampleCount: total,
      empiricalWinPct: summary.oddPct,
      theoreticalWinPct: 50,
      edgeDeltaPct: Number((summary.oddPct - 50).toFixed(2)),
      impliedFairOddsPct: 50,
      rationale: `${summary.oddCount}/${total} ticks odd (${summary.oddPct.toFixed(1)}% vs 50%)`,
    });

    contractEdges.sort((a, b) => b.edgeDeltaPct - a.edgeDeltaPct);
  }

  return {
    deepStats,
    uniformity: {
      chiSquare,
      uniformityState,
      shannonEntropyBits,
      maxEntropyBits: 3.322,
      repeatCount,
      repeatRatePct,
      longestRepeatRun,
    },
    transitionMatrix,
    parityFlipTable,
    contractEdges,
  };
}

export function evaluateDigitSequencePattern(
  points: DigitTickPoint[],
  rawPattern: string,
  barrier = 5
): DigitPatternMatchResult {
  const safeBarrier = Math.max(0, Math.min(9, Math.floor(barrier)));
  const cleaned = rawPattern.trim().toUpperCase();
  if (!cleaned) {
    return {
      valid: false,
      mode: 'INVALID',
      normalizedTokens: [],
      error: 'Enter 1 to 5 digits (e.g. 73 or 8,8) or parity/direction tokens (e.g. EEO, RRF).',
      occurrences: 0,
      nextDigitBins: [],
      nextEvenPct: 0,
      nextOddPct: 0,
      nextOverPct: 0,
      nextUnderPct: 0,
      nextEqualPct: 0,
      nextRisePct: 0,
      nextFallPct: 0,
    };
  }

  const rawTokens = /[\s,;-]+/.test(cleaned)
    ? cleaned.split(/[\s,;-]+/).filter(Boolean)
    : cleaned.split('');

  if (rawTokens.length === 0 || rawTokens.length > 5) {
    return {
      valid: false,
      mode: 'INVALID',
      normalizedTokens: [],
      error: 'Pattern length must be between 1 and 5 tokens.',
      occurrences: 0,
      nextDigitBins: [],
      nextEvenPct: 0,
      nextOddPct: 0,
      nextOverPct: 0,
      nextUnderPct: 0,
      nextEqualPct: 0,
      nextRisePct: 0,
      nextFallPct: 0,
    };
  }

  const isDigits = rawTokens.every((t) => /^[0-9]$/.test(t));
  const isParity = rawTokens.every((t) => t === 'E' || t === 'EVEN' || t === 'O' || t === 'ODD');
  const isDirection = rawTokens.every((t) => t === 'R' || t === 'RISE' || t === 'F' || t === 'FALL' || t === '=' || t === 'FLAT' || t === 'UNCHANGED');

  let mode: DigitPatternMatchResult['mode'] = 'INVALID';
  let normalizedTokens: string[] = [];
  if (isDigits) {
    mode = 'DIGITS';
    normalizedTokens = rawTokens;
  } else if (isParity) {
    mode = 'PARITY';
    normalizedTokens = rawTokens.map((t) => (t.startsWith('E') ? 'EVEN' : 'ODD'));
  } else if (isDirection) {
    mode = 'DIRECTION';
    normalizedTokens = rawTokens.map((t) => (t.startsWith('R') ? 'RISE' : t.startsWith('F') ? 'FALL' : 'UNCHANGED'));
  } else {
    return {
      valid: false,
      mode: 'INVALID',
      normalizedTokens: [],
      error: 'Mix of pattern types is not supported. Use digits (0–9), parity (E/O), or direction (R/F).',
      occurrences: 0,
      nextDigitBins: [],
      nextEvenPct: 0,
      nextOddPct: 0,
      nextOverPct: 0,
      nextUnderPct: 0,
      nextEqualPct: 0,
      nextRisePct: 0,
      nextFallPct: 0,
    };
  }

  const counts = new Array<number>(10).fill(0);
  let occurrences = 0;
  let nextEven = 0;
  let nextOdd = 0;
  let nextOver = 0;
  let nextUnder = 0;
  let nextEqual = 0;
  let nextRise = 0;
  let nextFall = 0;

  const patLen = normalizedTokens.length;
  for (let i = 0; i <= points.length - patLen - 1; i++) {
    let matched = true;
    for (let j = 0; j < patLen; j++) {
      const pt = points[i + j];
      const tok = normalizedTokens[j];
      if (mode === 'DIGITS' && String(pt.lastDigit) !== tok) {
        matched = false;
        break;
      }
      if (mode === 'PARITY' && pt.parity !== tok) {
        matched = false;
        break;
      }
      if (mode === 'DIRECTION' && (i + j === 0 || pt.move !== tok)) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;

    occurrences += 1;
    const nextPt = points[i + patLen];
    counts[nextPt.lastDigit] += 1;
    if (nextPt.parity === 'EVEN') nextEven += 1;
    else nextOdd += 1;
    if (nextPt.lastDigit > safeBarrier) nextOver += 1;
    else if (nextPt.lastDigit < safeBarrier) nextUnder += 1;
    else nextEqual += 1;
    if (nextPt.move === 'RISE') nextRise += 1;
    else if (nextPt.move === 'FALL') nextFall += 1;
  }

  return {
    valid: true,
    mode,
    normalizedTokens,
    occurrences,
    nextDigitBins: counts.map((count, digit) => ({
      digit,
      count,
      pct: occurrences > 0 ? Number(((count / occurrences) * 100).toFixed(1)) : 0,
    })),
    nextEvenPct: occurrences > 0 ? Number(((nextEven / occurrences) * 100).toFixed(1)) : 0,
    nextOddPct: occurrences > 0 ? Number(((nextOdd / occurrences) * 100).toFixed(1)) : 0,
    nextOverPct: occurrences > 0 ? Number(((nextOver / occurrences) * 100).toFixed(1)) : 0,
    nextUnderPct: occurrences > 0 ? Number(((nextUnder / occurrences) * 100).toFixed(1)) : 0,
    nextEqualPct: occurrences > 0 ? Number(((nextEqual / occurrences) * 100).toFixed(1)) : 0,
    nextRisePct: occurrences > 0 ? Number(((nextRise / occurrences) * 100).toFixed(1)) : 0,
    nextFallPct: occurrences > 0 ? Number(((nextFall / occurrences) * 100).toFixed(1)) : 0,
  };
}

export function computeBreakevenWinRatePct(stake: number, payout: number): number | null {
  if (!Number.isFinite(stake) || !Number.isFinite(payout) || stake <= 0 || payout <= 0) {
    return null;
  }
  return Number(((stake / payout) * 100).toFixed(2));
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
