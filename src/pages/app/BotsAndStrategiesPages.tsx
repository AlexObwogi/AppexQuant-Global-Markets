import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bot, Pause, Play, Plus, Square, Trash2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { useMarket } from '../../context/MarketContext.tsx';
import { apiFetch } from '../../lib/api.ts';
import type { BotRecord, StrategyDSL, StrategyRecord, StrategyTemplateKey } from '../../shared/types.ts';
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

export function BotsPage() {
  const { deriv } = useAuth();
  const { symbols } = useMarket();
  const [bots, setBots] = useState<BotRecord[]>([]);
  const [templates, setTemplates] = useState<TemplateItem[]>([]);
  const [showForm, setShowForm] = useState(false);

  const [name, setName] = useState('Volatility 100 EMA Worker');
  const [symbol, setSymbol] = useState('R_100');
  const [templateKey, setTemplateKey] = useState<StrategyTemplateKey>('MA_CROSSOVER');
  const [accountLoginId, setAccountLoginId] = useState('');
  const [stake, setStake] = useState(5);
  const [maxTradesPerSession, setMaxTradesPerSession] = useState(15);
  const [cooldownSeconds, setCooldownSeconds] = useState(60);
  const [paperMode, setPaperMode] = useState(true);
  const [error, setError] = useState('');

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

  const createBot = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const tpl = templates.find((t) => t.key === templateKey) || templates[0];
    if (!tpl) return;

    const selectedAccount =
      deriv.accounts.find((a) => a.loginId === accountLoginId) || deriv.accounts[0];

    try {
      await apiFetch('/api/bots', {
        method: 'POST',
        body: JSON.stringify({
          name,
          description: tpl.description,
          symbol,
          accountLoginId: selectedAccount?.loginId || deriv.activeLoginId || 'UNASSIGNED',
          accountMode: selectedAccount?.accountType || deriv.accountType || 'demo',
          contractType: tpl.dsl.contractDirection === 'PUT' ? 'PUT' : 'CALL',
          templateKey: tpl.key,
          dsl: tpl.dsl,
          stake: Number(stake),
          maxTradesPerSession: Number(maxTradesPerSession),
          cooldownSeconds: Number(cooldownSeconds),
          paperMode,
        }),
      });
      setShowForm(false);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to create bot.');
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

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Automated Trading Bots</h1>
          <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF]">
            Server-side strategy workers protected by Risk Controls, session caps, and real-account locks.
          </p>
        </div>
        <PrimaryButton type="button" onClick={() => setShowForm((s) => !s)}>
          <Plus className="w-4 h-4" />
          New Automated Bot
        </PrimaryButton>
      </div>

      {error && (
        <div className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 p-3 text-xs text-[#EF4444]">
          {error}
        </div>
      )}

      {showForm && (
        <Surface className="p-6">
          <h2 className="text-base font-semibold mb-4">Configure Bot Worker</h2>
          <form onSubmit={createBot} className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium mb-1.5">Bot Name</label>
              <FieldInput value={name} onChange={(e) => setName(e.target.value)} required />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1.5">Strategy Template</label>
              <FieldSelect value={templateKey} onChange={(e) => setTemplateKey(e.target.value as StrategyTemplateKey)}>
                {templates.map((t) => (
                  <option key={t.key} value={t.key}>{t.name}</option>
                ))}
              </FieldSelect>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1.5">Market Symbol</label>
              <FieldSelect value={symbol} onChange={(e) => setSymbol(e.target.value)}>
                {symbols.map((s) => (
                  <option key={s.symbol} value={s.symbol}>{s.displayName}</option>
                ))}
              </FieldSelect>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1.5">Deriv Account (Real or Demo)</label>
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
              <label className="block text-xs font-medium mb-1.5">Fixed Stake (USD)</label>
              <FieldInput type="number" min={1} step="0.5" value={stake} onChange={(e) => setStake(Number(e.target.value))} />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1.5">Max Trades / Session</label>
              <FieldInput type="number" min={1} max={500} value={maxTradesPerSession} onChange={(e) => setMaxTradesPerSession(Number(e.target.value))} />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1.5">Cooldown (Seconds)</label>
              <FieldInput type="number" min={5} value={cooldownSeconds} onChange={(e) => setCooldownSeconds(Number(e.target.value))} />
            </div>
            <div className="md:col-span-2 flex items-center gap-2 pt-5">
              <input
                id="paperModeCheck"
                type="checkbox"
                checked={paperMode}
                onChange={(e) => setPaperMode(e.target.checked)}
                className="w-4 h-4 accent-[#00B894]"
              />
              <label htmlFor="paperModeCheck" className="text-xs font-medium">
                Paper Simulation Mode (evaluates live Deriv candles without placing live broker orders)
              </label>
            </div>
            <div className="md:col-span-3 flex items-center gap-3 pt-2">
              <PrimaryButton type="submit">Save Bot Worker</PrimaryButton>
              <SecondaryButton type="button" onClick={() => setShowForm(false)}>Cancel</SecondaryButton>
            </div>
          </form>
        </Surface>
      )}

      {bots.length === 0 ? (
        <EmptyState
          title="No automated bots configured"
          description="Create a fixed-stake bot bound to your chosen Deriv Real or Demo account. All executions pass Risk Controls."
          action={<PrimaryButton type="button" onClick={() => setShowForm(true)}>Create First Bot</PrimaryButton>}
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {bots.map((bot) => (
            <Surface key={bot.id} className="p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <Bot className="w-4 h-4 text-[#00B894]" />
                    <h3 className="font-semibold text-base">{bot.config.name}</h3>
                  </div>
                  <div className="mt-1 text-xs font-mono text-[#6B7280] dark:text-[#9CA3AF]">
                    {bot.config.symbol} · {bot.config.templateKey} · {bot.config.paperMode ? 'PAPER SIMULATION' : `${bot.config.accountMode.toUpperCase()} (${bot.config.accountLoginId})`}
                  </div>
                </div>
                <StatusText status={bot.state} />
              </div>

              {bot.haltReason && (
                <div className="rounded-lg bg-[#F7F8FA] dark:bg-[#0B0E11] border border-[#E5E7EB] dark:border-[#222834] p-2.5 text-xs text-[#6B7280] dark:text-[#9CA3AF]">
                  {bot.haltReason}
                </div>
              )}

              <div className="grid grid-cols-4 gap-2 text-xs font-mono tabular-nums border-t border-b border-[#E5E7EB] dark:border-[#222834] py-3">
                <div>
                  <div className="text-[#6B7280]">Stake</div>
                  <div className="font-semibold">${bot.config.stake.toFixed(2)}</div>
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
                  <PrimaryButton type="button" onClick={() => transition(bot.id, 'RUNNING')} className="px-3 py-1.5 text-xs">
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
          ))}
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
