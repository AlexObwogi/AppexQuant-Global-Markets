import type { MarkupStatisticRecord, TradeRecord } from '../../shared/types.ts';
import { getDerivOAuthConfig } from '../deriv/oauth.ts';
import { DerivMarkupStatsEnvelopeSchema, recordSchemaMismatch } from '../deriv/schemas.ts';
import { store } from '../store/persistence.ts';
import { generateId } from './crypto.ts';
import { logger } from './logger.ts';

export function getConfiguredMarkupPct(): number {
  const raw = process.env.DERIV_MARKUP_PCT?.trim();
  if (!raw) return 0;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 3) {
    return 0;
  }
  return Number(parsed.toFixed(4));
}

export function computeTradeMarkupEstimate(params: {
  stake: number;
  buyPrice?: number | null;
  accountMode: 'demo' | 'real';
  status: TradeRecord['status'];
  markupPct?: number | null;
}): number {
  if (params.accountMode !== 'real') return 0;
  if (params.status === 'FAILED') return 0;
  if (typeof params.buyPrice === 'number' && params.buyPrice <= 0) return 0;
  const pct =
    typeof params.markupPct === 'number' && Number.isFinite(params.markupPct)
      ? params.markupPct
      : getConfiguredMarkupPct();
  if (pct <= 0 || !Number.isFinite(params.stake) || params.stake <= 0) return 0;
  return Number(((params.stake * pct) / 100).toFixed(6));
}

export interface CurrencyCommissionSummary {
  currency: string;
  todayEstimated: number;
  last7dEstimated: number;
  last30dEstimated: number;
  allTimeEstimated: number;
  manualEstimated: number;
  botEstimated: number;
  reportedByDerivTotal: number;
  varianceTotal: number;
  realTradesCount: number;
  untrackedLegacyTradesCount: number;
}

export interface DailyCommissionRow {
  date: string;
  currency: string;
  tradesCount: number;
  estimatedFromTrades: number;
  manualEstimated: number;
  botEstimated: number;
  reportedByDeriv: number;
  variance: number;
  varianceFlagged: boolean;
  fetchedAt?: string;
}

export interface UserCommissionRow {
  accountLoginId: string;
  userId: string;
  currency: string;
  tradesCount: number;
  totalStake: number;
  estimatedMarkup: number;
}

export interface SymbolCommissionRow {
  symbol: string;
  currency: string;
  tradesCount: number;
  totalStake: number;
  estimatedMarkup: number;
  manualCount: number;
  botCount: number;
}

export interface CommissionsReport {
  configuredMarkupPct: number;
  ownerPatConfigured: boolean;
  currencies: CurrencyCommissionSummary[];
  daily: DailyCommissionRow[];
  byUserLoginId: UserCommissionRow[];
  bySymbol: SymbolCommissionRow[];
  generatedAt: string;
}

function getEffectiveTradeMarkup(t: TradeRecord): number | null {
  if (t.accountMode !== 'real') return 0;
  if (t.status === 'FAILED') return 0;
  if (typeof t.markupEstimate === 'number' && Number.isFinite(t.markupEstimate)) {
    return t.markupEstimate;
  }
  return null;
}

function getTradeCurrency(t: TradeRecord): string {
  return (t.currency || 'USD').toUpperCase();
}

export function buildCommissionsReport(params: {
  trades: TradeRecord[];
  statistics: MarkupStatisticRecord[];
  fromDate?: string;
  toDate?: string;
}): CommissionsReport {
  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);
  const d7Str = new Date(now.getTime() - 6 * 86_400_000).toISOString().slice(0, 10);
  const d30Str = new Date(now.getTime() - 29 * 86_400_000).toISOString().slice(0, 10);

  const realTrades = params.trades.filter((t) => {
    if (t.accountMode !== 'real') return false;
    if (t.status === 'FAILED') return false;
    const d = t.openedAt.slice(0, 10);
    if (params.fromDate && d < params.fromDate) return false;
    if (params.toDate && d > params.toDate) return false;
    return true;
  });

  const currencyMap = new Map<string, CurrencyCommissionSummary>();
  const ensureCurrency = (curr: string): CurrencyCommissionSummary => {
    let entry = currencyMap.get(curr);
    if (!entry) {
      entry = {
        currency: curr,
        todayEstimated: 0,
        last7dEstimated: 0,
        last30dEstimated: 0,
        allTimeEstimated: 0,
        manualEstimated: 0,
        botEstimated: 0,
        reportedByDerivTotal: 0,
        varianceTotal: 0,
        realTradesCount: 0,
        untrackedLegacyTradesCount: 0,
      };
      currencyMap.set(curr, entry);
    }
    return entry;
  };

  const dailyMap = new Map<string, DailyCommissionRow>();
  const ensureDaily = (date: string, curr: string): DailyCommissionRow => {
    const key = `${date}::${curr}`;
    let entry = dailyMap.get(key);
    if (!entry) {
      entry = {
        date,
        currency: curr,
        tradesCount: 0,
        estimatedFromTrades: 0,
        manualEstimated: 0,
        botEstimated: 0,
        reportedByDeriv: 0,
        variance: 0,
        varianceFlagged: false,
      };
      dailyMap.set(key, entry);
    }
    return entry;
  };

  const userMap = new Map<string, UserCommissionRow>();
  const symbolMap = new Map<string, SymbolCommissionRow>();

  for (const t of realTrades) {
    const curr = getTradeCurrency(t);
    const date = t.openedAt.slice(0, 10);
    const est = getEffectiveTradeMarkup(t);
    const cSummary = ensureCurrency(curr);
    const dRow = ensureDaily(date, curr);

    cSummary.realTradesCount += 1;
    dRow.tradesCount += 1;

    if (est === null) {
      cSummary.untrackedLegacyTradesCount += 1;
    } else {
      cSummary.allTimeEstimated = Number((cSummary.allTimeEstimated + est).toFixed(6));
      if (date === todayStr) cSummary.todayEstimated = Number((cSummary.todayEstimated + est).toFixed(6));
      if (date >= d7Str) cSummary.last7dEstimated = Number((cSummary.last7dEstimated + est).toFixed(6));
      if (date >= d30Str) cSummary.last30dEstimated = Number((cSummary.last30dEstimated + est).toFixed(6));
      if (t.executionSource === 'MANUAL') {
        cSummary.manualEstimated = Number((cSummary.manualEstimated + est).toFixed(6));
        dRow.manualEstimated = Number((dRow.manualEstimated + est).toFixed(6));
      } else {
        cSummary.botEstimated = Number((cSummary.botEstimated + est).toFixed(6));
        dRow.botEstimated = Number((dRow.botEstimated + est).toFixed(6));
      }
      dRow.estimatedFromTrades = Number((dRow.estimatedFromTrades + est).toFixed(6));
    }

    const userKey = `${t.accountLoginId}::${curr}`;
    const uRow = userMap.get(userKey) || {
      accountLoginId: t.accountLoginId,
      userId: t.userId,
      currency: curr,
      tradesCount: 0,
      totalStake: 0,
      estimatedMarkup: 0,
    };
    uRow.tradesCount += 1;
    uRow.totalStake = Number((uRow.totalStake + t.stake).toFixed(6));
    if (est !== null) uRow.estimatedMarkup = Number((uRow.estimatedMarkup + est).toFixed(6));
    userMap.set(userKey, uRow);

    const symKey = `${t.symbol}::${curr}`;
    const sRow = symbolMap.get(symKey) || {
      symbol: t.symbol,
      currency: curr,
      tradesCount: 0,
      totalStake: 0,
      estimatedMarkup: 0,
      manualCount: 0,
      botCount: 0,
    };
    sRow.tradesCount += 1;
    sRow.totalStake = Number((sRow.totalStake + t.stake).toFixed(6));
    if (est !== null) sRow.estimatedMarkup = Number((sRow.estimatedMarkup + est).toFixed(6));
    if (t.executionSource === 'MANUAL') sRow.manualCount += 1;
    else sRow.botCount += 1;
    symbolMap.set(symKey, sRow);
  }

  for (const stat of params.statistics) {
    if (params.fromDate && stat.date < params.fromDate) continue;
    if (params.toDate && stat.date > params.toDate) continue;
    const curr = (stat.currency || 'USD').toUpperCase();
    const dRow = ensureDaily(stat.date, curr);
    dRow.reportedByDeriv = Number(stat.reportedByDeriv.toFixed(6));
    dRow.fetchedAt = stat.fetchedAt;
    const cSummary = ensureCurrency(curr);
    cSummary.reportedByDerivTotal = Number((cSummary.reportedByDerivTotal + stat.reportedByDeriv).toFixed(6));
  }

  for (const dRow of dailyMap.values()) {
    dRow.variance = Number((dRow.reportedByDeriv - dRow.estimatedFromTrades).toFixed(6));
    const tolerance = Math.max(0.05, Math.max(dRow.reportedByDeriv, dRow.estimatedFromTrades) * 0.05);
    dRow.varianceFlagged =
      (dRow.reportedByDeriv > 0 || dRow.estimatedFromTrades > 0) &&
      dRow.fetchedAt !== undefined &&
      Math.abs(dRow.variance) > tolerance;
  }

  for (const cSummary of currencyMap.values()) {
    cSummary.varianceTotal = Number(
      (cSummary.reportedByDerivTotal - cSummary.allTimeEstimated).toFixed(6)
    );
  }

  return {
    configuredMarkupPct: getConfiguredMarkupPct(),
    ownerPatConfigured: Boolean(process.env.DERIV_OWNER_PAT?.trim()),
    currencies: Array.from(currencyMap.values()).sort((a, b) => a.currency.localeCompare(b.currency)),
    daily: Array.from(dailyMap.values()).sort((a, b) => b.date.localeCompare(a.date)),
    byUserLoginId: Array.from(userMap.values()).sort((a, b) => b.estimatedMarkup - a.estimatedMarkup),
    bySymbol: Array.from(symbolMap.values()).sort((a, b) => b.estimatedMarkup - a.estimatedMarkup),
    generatedAt: now.toISOString(),
  };
}

export function exportCommissionsCsv(report: CommissionsReport): string {
  const header = [
    'Date',
    'Currency',
    'RealTradesCount',
    'EstimatedFromTrades',
    'ManualEstimated',
    'BotEstimated',
    'ReportedByDeriv',
    'Variance',
    'VarianceFlagged',
  ];
  const sanitize = (v: unknown): string => {
    const str = String(v ?? '');
    const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const lines = report.daily.map((row) =>
    [
      row.date,
      row.currency,
      row.tradesCount,
      row.estimatedFromTrades.toFixed(6),
      row.manualEstimated.toFixed(6),
      row.botEstimated.toFixed(6),
      row.reportedByDeriv.toFixed(6),
      row.variance.toFixed(6),
      row.varianceFlagged ? 'YES' : 'NO',
    ]
      .map(sanitize)
      .join(',')
  );
  return [header.join(','), ...lines].join('\n');
}

function extractReportedRows(
  rawData: unknown,
  defaultDate: string
): Array<{ date: string; currency: string; amount: number; raw: unknown }> {
  const results: Array<{ date: string; currency: string; amount: number; raw: unknown }> = [];
  if (!rawData) return results;

  const list = Array.isArray(rawData)
    ? rawData
    : typeof rawData === 'object' && Array.isArray((rawData as Record<string, unknown>).statistics)
      ? ((rawData as Record<string, unknown>).statistics as unknown[])
      : typeof rawData === 'object' && Array.isArray((rawData as Record<string, unknown>).daily)
        ? ((rawData as Record<string, unknown>).daily as unknown[])
        : [rawData];

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const dateRaw =
      typeof rec.date === 'string'
        ? rec.date.slice(0, 10)
        : typeof rec.day === 'string'
          ? rec.day.slice(0, 10)
          : defaultDate;
    const currencyRaw =
      typeof rec.currency === 'string' && rec.currency.trim()
        ? rec.currency.trim().toUpperCase()
        : 'USD';

    const candidates = [
      rec.app_markup_usd,
      rec.app_markup_value,
      rec.app_markup,
      rec.markup_amount,
      rec.total_markup,
      rec.markup,
      rec.commission,
    ];
    let amount: number | null = null;
    for (const c of candidates) {
      if (typeof c === 'number' && Number.isFinite(c)) {
        amount = c;
        break;
      }
      if (typeof c === 'string' && /^-?\d+(\.\d+)?$/.test(c.trim())) {
        amount = Number(c.trim());
        break;
      }
    }
    if (amount !== null) {
      results.push({ date: dateRaw, currency: currencyRaw, amount, raw: rec });
    }
  }
  return results;
}

export async function reconcileMarkupStatistics(params?: {
  fromDate?: string;
  toDate?: string;
  adminAccessToken?: string;
}): Promise<{
  reconciled: boolean;
  rowsUpserted: number;
  partnerOverviewAvailable: boolean;
  reason?: string;
}> {
  const cfg = getDerivOAuthConfig();
  const pat = process.env.DERIV_OWNER_PAT?.trim();
  const token = pat || params?.adminAccessToken;

  if (!token || !cfg.clientId) {
    return {
      reconciled: false,
      rowsUpserted: 0,
      partnerOverviewAvailable: false,
      reason: 'DERIV_OWNER_PAT (or admin token with application_read scope) and DERIV_CLIENT_ID are required for markup reconciliation.',
    };
  }

  const now = new Date();
  const toDate = params?.toDate || now.toISOString().slice(0, 10);
  const fromDate =
    params?.fromDate || new Date(now.getTime() - 29 * 86_400_000).toISOString().slice(0, 10);

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
  };
  // Deriv-App-ID header is required ONLY when authenticating with a Personal Access Token
  if (pat) {
    headers['Deriv-App-ID'] = cfg.clientId;
  }

  const markupUrl = new URL(`${cfg.apiRootUrl}/applications/v1/markup-statistics`);
  markupUrl.searchParams.set('date_from', fromDate);
  markupUrl.searchParams.set('date_to', toDate);

  const resp = await fetch(markupUrl.toString(), { method: 'GET', headers });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(
      `Deriv markup-statistics failed (${resp.status}): ${errText.slice(0, 200) || resp.statusText}`
    );
  }

  const rawJson = (await resp.json()) as unknown;
  const envelope = DerivMarkupStatsEnvelopeSchema.safeParse(rawJson);
  if (!envelope.success) {
    recordSchemaMismatch('GET /applications/v1/markup-statistics', 'envelope');
    throw new Error('Deriv markup-statistics response failed schema validation.');
  }

  let partnerOverview: unknown = null;
  if (pat) {
    try {
      const overviewUrl = new URL(`${cfg.apiRootUrl}/partners/analytics/v1/overview`);
      overviewUrl.searchParams.set('start_date', fromDate);
      overviewUrl.searchParams.set('end_date', toDate);
      const ovResp = await fetch(overviewUrl.toString(), {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(4000),
      });
      if (ovResp.ok) {
        partnerOverview = await ovResp.json().catch(() => null);
      }
    } catch {
      partnerOverview = null;
    }
  }

  const trades = store.listTrades().filter((t) => {
    if (t.accountMode !== 'real' || t.status === 'FAILED') return false;
    const d = t.openedAt.slice(0, 10);
    return d >= fromDate && d <= toDate;
  });

  const estByDayCurr = new Map<string, number>();
  for (const t of trades) {
    const est = getEffectiveTradeMarkup(t);
    if (est === null) continue;
    const key = `${t.openedAt.slice(0, 10)}::${getTradeCurrency(t)}`;
    estByDayCurr.set(key, Number(((estByDayCurr.get(key) || 0) + est).toFixed(6)));
  }

  const reportedRows = extractReportedRows(envelope.data.data, toDate);
  const reportedByDayCurr = new Map<string, { amount: number; raw: unknown }>();
  for (const r of reportedRows) {
    const key = `${r.date}::${r.currency}`;
    const prev = reportedByDayCurr.get(key);
    reportedByDayCurr.set(key, {
      amount: Number(((prev?.amount || 0) + r.amount).toFixed(6)),
      raw: r.raw,
    });
  }

  const allKeys = new Set<string>([...estByDayCurr.keys(), ...reportedByDayCurr.keys()]);
  if (allKeys.size === 0) {
    allKeys.add(`${toDate}::USD`);
  }

  const fetchedAt = new Date().toISOString();
  let rowsUpserted = 0;

  for (const key of allKeys) {
    const [date, currency] = key.split('::');
    const estimatedFromTrades = estByDayCurr.get(key) || 0;
    const reportedEntry = reportedByDayCurr.get(key);
    const reportedByDeriv = reportedEntry?.amount || 0;
    const variance = Number((reportedByDeriv - estimatedFromTrades).toFixed(6));

    await store.saveMarkupStatisticAsync({
      id: generateId('mkp'),
      date,
      currency,
      estimatedFromTrades,
      reportedByDeriv,
      variance,
      fetchedAt,
      rawJson: {
        markupRow: reportedEntry?.raw ?? envelope.data.data,
        ...(partnerOverview ? { partnerOverview } : {}),
      },
    });
    rowsUpserted += 1;
  }

  logger.info('Deriv markup statistics reconciled', {
    fromDate,
    toDate,
    rowsUpserted,
    partnerOverviewAvailable: Boolean(partnerOverview),
  });

  return {
    reconciled: true,
    rowsUpserted,
    partnerOverviewAvailable: Boolean(partnerOverview),
  };
}
