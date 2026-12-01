import type { PlanEntitlements, PlanId } from '../../shared/types.ts';

export const PLAN_ENTITLEMENTS: Record<PlanId, PlanEntitlements> = {
  free: {
    planId: 'free',
    name: 'Free',
    targetAudience: 'For individuals evaluating quantitative tools and demo execution',
    maxActiveBots: 1,
    strategyLabAccess: true,
    historicalBacktestBars: 300,
    aiDailyQuota: 10,
    advancedAnalytics: false,
    maxDerivConnections: 1,
    csvExportLimitPerDay: 3,
    priceMonthlyUsd: 0,
  },
  starter: {
    planId: 'starter',
    name: 'Starter',
    targetAudience: 'For systematic discretionary traders moving to structured rules',
    maxActiveBots: 3,
    strategyLabAccess: true,
    historicalBacktestBars: 1000,
    aiDailyQuota: 40,
    advancedAnalytics: true,
    maxDerivConnections: 2,
    csvExportLimitPerDay: 15,
    priceMonthlyUsd: null,
  },
  pro: {
    planId: 'pro',
    name: 'Pro',
    targetAudience: 'For multi-market operators running concurrent automated strategies',
    maxActiveBots: 10,
    strategyLabAccess: true,
    historicalBacktestBars: 3000,
    aiDailyQuota: 150,
    advancedAnalytics: true,
    maxDerivConnections: 5,
    csvExportLimitPerDay: 50,
    priceMonthlyUsd: null,
  },
  quant: {
    planId: 'quant',
    name: 'Quant',
    targetAudience: 'For full-time quantitative researchers requiring deep backtesting',
    maxActiveBots: 25,
    strategyLabAccess: true,
    historicalBacktestBars: 5000,
    aiDailyQuota: 500,
    advancedAnalytics: true,
    maxDerivConnections: 10,
    csvExportLimitPerDay: 200,
    priceMonthlyUsd: null,
  },
  enterprise: {
    planId: 'enterprise',
    name: 'Enterprise',
    targetAudience: 'For desks requiring custom limits, SLA monitoring, and dedicated workers',
    maxActiveBots: 100,
    strategyLabAccess: true,
    historicalBacktestBars: 10000,
    aiDailyQuota: 5000,
    advancedAnalytics: true,
    maxDerivConnections: 50,
    csvExportLimitPerDay: 1000,
    priceMonthlyUsd: null,
  },
};

export function getPlanEntitlements(planId?: string): PlanEntitlements {
  if (planId && planId in PLAN_ENTITLEMENTS) {
    return PLAN_ENTITLEMENTS[planId as PlanId];
  }
  return PLAN_ENTITLEMENTS.free;
}
