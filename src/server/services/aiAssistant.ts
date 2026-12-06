import { GoogleGenAI } from '@google/genai';
import { store } from '../store/persistence.ts';
import { getSafeDerivConnection } from '../deriv/oauth.ts';
import { derivGateway } from '../deriv/gateway.ts';
import { getPlanEntitlements } from './entitlements.ts';
import { scanSingleInstrument } from './marketIntelligence.ts';

export function isAiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0);
}

function createGeminiClient() {
  return new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY!,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export async function runQuantisAiQuery(params: {
  userId: string;
  prompt: string;
  symbol?: string;
  context?: {
    route?: string;
    pageTitle?: string;
  };
}): Promise<{
  answer: string;
  model: string;
  remainingQuota: number;
  groundedSymbol?: string;
}> {
  if (!isAiConfigured()) {
    throw Object.assign(
      new Error('AI Assistant is unavailable because GEMINI_API_KEY is not configured on the server.'),
      { code: 'AI_NOT_CONFIGURED', statusCode: 503 }
    );
  }

  const sub = store.getSubscription(params.userId);
  const entitlements = getPlanEntitlements(sub.planId);
  const usedToday = store.getAiUsage(params.userId);
  if (usedToday >= entitlements.aiDailyQuota) {
    throw Object.assign(
      new Error(`Daily AI query quota (${entitlements.aiDailyQuota}) reached for the ${entitlements.name} plan.`),
      { code: 'AI_QUOTA_EXCEEDED', statusCode: 429 }
    );
  }

  const user = store.findUserById(params.userId);
  const conn = getSafeDerivConnection(params.userId);
  const risk = store.getRiskLimit(params.userId);
  const trades = store.listTrades(params.userId).slice(0, 20);
  const bots = store.listBots(params.userId);
  const focusSymbol = params.symbol || store.getPreferences(params.userId).defaultSymbol || 'R_100';
  const liveScan = await scanSingleInstrument(focusSymbol, 60).catch(() => null);
  const gatewayStatus = derivGateway.getStatus();

  const closedTrades = trades.filter((t) => t.status === 'WON' || t.status === 'LOST' || t.status === 'SOLD');
  const netPnl = closedTrades.reduce((s, t) => s + t.profit, 0);
  const wins = closedTrades.filter((t) => t.profit > 0).length;

  const contextSnapshot = {
    traderName: user?.fullName || conn.activeLoginId || 'Unavailable',
    plan: entitlements.name,
    currentWorkspaceRoute: params.context?.route || '/app',
    currentWorkspacePage: params.context?.pageTitle || 'Workspace',
    symbolFocus: focusSymbol,
    marketFeedState: gatewayStatus.state,
    marketDataStale: gatewayStatus.stale,
    liveInstrumentAnalysis: liveScan,
    derivConnected: conn.connected,
    derivStatus: conn.status,
    activeAccountType: conn.accountType || 'Unavailable',
    activeCurrency: conn.currency || 'Unavailable',
    activeBalance: conn.balance ?? null,
    riskLimits: {
      maxStakePerTrade: risk.maxStakePerTrade,
      maxDailyLoss: risk.maxDailyLoss,
      maxDrawdownPct: risk.maxDrawdownPct,
      emergencyStopActive: risk.emergencyStopActive,
      realAutomationEnabled: risk.realAutomationEnabled,
    },
    recentTradingSummary: {
      sampleSize: closedTrades.length,
      wins,
      netPnl: Number(netPnl.toFixed(2)),
    },
    activeBotsCount: bots.filter((b) => b.state === 'RUNNING').length,
    totalBotsCount: bots.length,
  };

  const ai = createGeminiClient();
  const model = 'gemini-4-hydrogen';
  const response = await ai.models.generateContent({
    model,
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: `You are QUANTIS Quantitative Intelligence Assistant.
Rules:
- Ground every number strictly in the provided account, market feed, and trading context JSON. Never invent balances, trades, win rates, confidence percentages, or guaranteed returns.
- If liveInstrumentAnalysis shows "Insufficient data" or "Stale data", state that transparently.
- Never advise martingale, loss-recovery doubling, or bypassing risk limits.
- Clearly distinguish historical/simulated concepts from live real-money execution.
- Keep responses concise, structured, analytical, and actionable.

Workspace & Live Market Context:
${JSON.stringify(contextSnapshot, null, 2)}

User Question:
${params.prompt}`,
          },
        ],
      },
    ],
  });

  const newUsage = store.incrementAiUsage(params.userId);
  const answer = response.text?.trim() || 'Unable to generate analysis for this request.';

  store.addAuditLog({
    userId: params.userId,
    actorId: params.userId,
    action: 'AI_ASSISTANT_QUERY',
    resourceType: 'ai_assistant',
    metadata: { model, symbol: focusSymbol, route: params.context?.route },
  });

  return {
    answer,
    model,
    remainingQuota: Math.max(0, entitlements.aiDailyQuota - newUsage),
    groundedSymbol: focusSymbol,
  };
}

export async function runJournalCoach(userId: string): Promise<{
  summary: string;
  source: 'AI' | 'DETERMINISTIC';
  metrics: {
    totalTrades: number;
    settledTrades: number;
    winRatePct: number;
    netPnl: number;
    journalEntriesCount: number;
    topStrategyTag: string | null;
  };
}> {
  const trades = store.listTrades(userId);
  const entries = store.listJournalEntries(userId);
  const risk = store.getRiskLimit(userId);
  const settled = trades.filter((t) => t.status === 'WON' || t.status === 'LOST' || t.status === 'SOLD');
  const wins = settled.filter((t) => t.profit > 0);
  const netPnl = settled.reduce((s, t) => s + t.profit, 0);
  const winRatePct = settled.length > 0 ? Number(((wins.length / settled.length) * 100).toFixed(1)) : 0;

  const tagCounts: Record<string, number> = {};
  for (const e of entries) {
    const tag = e.strategyTag || 'General';
    tagCounts[tag] = (tagCounts[tag] || 0) + 1;
  }
  const topStrategyTag = Object.entries(tagCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || null;

  const metrics = {
    totalTrades: trades.length,
    settledTrades: settled.length,
    winRatePct,
    netPnl: Number(netPnl.toFixed(2)),
    journalEntriesCount: entries.length,
    topStrategyTag,
  };

  const sub = store.getSubscription(userId);
  const entitlements = getPlanEntitlements(sub.planId);
  const used = store.getAiUsage(userId);

  if (isAiConfigured() && used < entitlements.aiDailyQuota) {
    try {
      const ai = createGeminiClient();
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: `You are QUANTIS Performance & Discipline Coach.
Analyze the trader's verified journal and trade stats below. Ground all observations strictly in the numbers provided. Do not invent data or encourage martingale/increasing stakes after losses. Provide 3 concise, actionable discipline & risk observations.

Metrics:
${JSON.stringify(metrics, null, 2)}

Risk Limits:
${JSON.stringify({ maxStakePerTrade: risk.maxStakePerTrade, maxDailyLoss: risk.maxDailyLoss, maxConsecutiveLosses: risk.maxConsecutiveLosses })}

Recent Journal Notes (up to 5):
${JSON.stringify(entries.slice(0, 5).map((e) => ({ title: e.title, tag: e.strategyTag, marketObservation: e.marketObservation, reflection: e.reflection })), null, 2)}`,
              },
            ],
          },
        ],
      });
      store.incrementAiUsage(userId);
      const text = response.text?.trim();
      if (text) {
        return { summary: text, source: 'AI', metrics };
      }
    } catch {
      // Fall back deterministically below
    }
  }

  const deterministic =
    settled.length === 0 && entries.length === 0
      ? 'No settled trades or journal entries recorded yet. Log your trade setups, market regime notes, and post-trade reflections to build an objective discipline baseline.'
      : `Recorded ${entries.length} journal note(s) and ${settled.length} settled trade(s) with a ${winRatePct}% win rate and $${metrics.netPnl.toFixed(2)} net P&L. Global cap remains $${risk.maxStakePerTrade.toFixed(2)} max stake and $${risk.maxDailyLoss.toFixed(2)} max daily loss.${topStrategyTag ? ` Most documented strategy tag: ${topStrategyTag}.` : ''}`;

  return {
    summary: deterministic,
    source: 'DETERMINISTIC',
    metrics,
  };
}
