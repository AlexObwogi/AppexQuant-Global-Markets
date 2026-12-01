import { GoogleGenAI } from '@google/genai';
import { store } from '../store/persistence.ts';
import { getSafeDerivConnection } from '../deriv/oauth.ts';
import { getPlanEntitlements } from './entitlements.ts';

export function isAiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0);
}

export async function runQuantisAiQuery(params: {
  userId: string;
  prompt: string;
  symbol?: string;
}): Promise<{
  answer: string;
  model: string;
  remainingQuota: number;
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

  const closedTrades = trades.filter((t) => t.status === 'WON' || t.status === 'LOST' || t.status === 'SOLD');
  const netPnl = closedTrades.reduce((s, t) => s + t.profit, 0);
  const wins = closedTrades.filter((t) => t.profit > 0).length;

  const contextSnapshot = {
    traderName: user?.fullName || 'Trader',
    plan: entitlements.name,
    symbolFocus: params.symbol || 'R_100',
    derivConnected: conn.connected,
    activeAccountType: conn.accountType || 'none',
    activeCurrency: conn.currency || 'USD',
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

  const ai = new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY!,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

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
- Ground every number strictly in the provided account/trading context JSON. Never invent balances, trades, win rates, or market guarantees.
- Never advise martingale, loss-recovery doubling, or bypassing risk limits.
- Clearly distinguish historical or simulated strategy concepts from live real-money execution.
- Keep responses concise, structured, analytical, and actionable.

Account Context:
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
    metadata: { model, symbol: params.symbol },
  });

  return {
    answer,
    model,
    remainingQuota: Math.max(0, entitlements.aiDailyQuota - newUsage),
  };
}
