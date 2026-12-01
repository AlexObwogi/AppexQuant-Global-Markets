import React, { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  Activity,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  BarChart3,
  Bell,
  BookOpen,
  Bot,
  Briefcase,
  CandlestickChart,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  FileSpreadsheet,
  FlaskConical,
  HelpCircle,
  History,
  LayoutDashboard,
  Link2,
  ListChecks,
  LogOut,
  Menu,
  Radar,
  Receipt,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Star,
  Wallet,
  X,
} from 'lucide-react';
import { BrandMark } from '../BrandMark.tsx';
import { ThemeSelector } from '../ui/Primitives.tsx';
import { useAuth } from '../../context/AuthContext.tsx';
import { apiFetch } from '../../lib/api.ts';

interface NavGroup {
  title: string;
  items: Array<{ to: string; label: string; Icon: React.ComponentType<{ className?: string }> }>;
}

const NAV_GROUPS: NavGroup[] = [
  {
    title: 'Trading',
    items: [
      { to: '/app', label: 'Overview', Icon: LayoutDashboard },
      { to: '/app/trade', label: 'Trade Terminal', Icon: CandlestickChart },
      { to: '/app/markets', label: 'Live Markets', Icon: Activity },
      { to: '/app/watchlist', label: 'Watchlist', Icon: Star },
    ],
  },
  {
    title: 'Quant & Automation',
    items: [
      { to: '/app/bots', label: 'Automated Bots', Icon: Bot },
      { to: '/app/strategies', label: 'Strategies', Icon: ListChecks },
      { to: '/app/lab', label: 'Strategy Lab', Icon: FlaskConical },
      { to: '/app/signals', label: 'Signals', Icon: Radar },
    ],
  },
  {
    title: 'Portfolio & Risk',
    items: [
      { to: '/app/portfolio', label: 'Portfolio', Icon: Briefcase },
      { to: '/app/history', label: 'Trade History', Icon: History },
      { to: '/app/analytics', label: 'Analytics', Icon: BarChart3 },
      { to: '/app/risk', label: 'Risk Controls', Icon: ShieldAlert },
      { to: '/app/journal', label: 'Journal', Icon: BookOpen },
    ],
  },
  {
    title: 'Wallet & Ledger',
    items: [
      { to: '/app/wallet', label: 'Wallet', Icon: Wallet },
      { to: '/app/wallet/deposit', label: 'Deposit', Icon: ArrowDownToLine },
      { to: '/app/wallet/withdraw', label: 'Withdraw', Icon: ArrowUpFromLine },
      { to: '/app/wallet/transfer', label: 'Transfer', Icon: ArrowLeftRight },
      { to: '/app/transactions', label: 'Transactions', Icon: Receipt },
      { to: '/app/statements', label: 'Statements', Icon: FileSpreadsheet },
    ],
  },
  {
    title: 'Workspace',
    items: [
      { to: '/app/connections', label: 'Deriv Connections', Icon: Link2 },
      { to: '/app/notifications', label: 'Notifications', Icon: Bell },
      { to: '/app/billing', label: 'Billing', Icon: CreditCard },
      { to: '/app/settings', label: 'Settings', Icon: Settings },
      { to: '/app/support', label: 'Support', Icon: HelpCircle },
    ],
  },
];

export function AppLayout() {
  const { user, deriv, switchDerivAccount, logout } = useAuth();
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileDrawer, setMobileDrawer] = useState(false);
  const [quickMenuOpen, setQuickMenuOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiMessages, setAiMessages] = useState<Array<{ role: 'user' | 'assistant'; text: string }>>([]);
  const [aiBusy, setAiBusy] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);

  const isAdmin = user && ['SUPPORT', 'MODERATOR', 'ADMIN', 'SUPER_ADMIN'].includes(user.role);

  useEffect(() => {
    apiFetch<{ notifications: Array<{ read: boolean }> }>('/api/notifications')
      .then((res) => setUnreadCount(res.notifications.filter((n) => !n.read).length))
      .catch(() => {});
  }, []);

  const handleAccountChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const loginId = e.target.value;
    if (!loginId) return;
    try {
      await switchDerivAccount(loginId);
    } catch {
      // handled cleanly via UI state
    }
  };

  const submitAi = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = aiPrompt.trim();
    if (!q || aiBusy) return;
    setAiMessages((prev) => [...prev, { role: 'user', text: q }]);
    setAiPrompt('');
    setAiBusy(true);
    try {
      const res = await apiFetch<{ answer: string; remainingQuota: number }>('/api/ai/query', {
        method: 'POST',
        body: JSON.stringify({ prompt: q }),
      });
      setAiMessages((prev) => [...prev, { role: 'assistant', text: res.answer }]);
    } catch (err: unknown) {
      setAiMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: err instanceof Error ? err.message : 'AI assistant unavailable.',
        },
      ]);
    } finally {
      setAiBusy(false);
    }
  };

  const renderSidebarLinks = (onClickItem?: () => void) => (
    <div className="flex-1 overflow-y-auto px-2.5 py-3 space-y-5">
      {NAV_GROUPS.map((group) => (
        <div key={group.title}>
          {!collapsed && (
            <div className="px-2.5 mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#6B7280] dark:text-[#9CA3AF]">
              {group.title}
            </div>
          )}
          <div className="space-y-0.5">
            {group.items.map(({ to, label, Icon }) => (
              <NavLink
                key={to}
                to={to}
                end={to === '/app' || to === '/app/wallet'}
                onClick={onClickItem}
                title={collapsed ? label : undefined}
                className={({ isActive }) =>
                  `flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-[#00B894]/12 text-[#008A6E] dark:text-[#16C784]'
                      : 'text-[#6B7280] dark:text-[#9CA3AF] hover:bg-[#F7F8FA] dark:hover:bg-[#171C24] hover:text-[#111827] dark:hover:text-[#F5F7FA]'
                  }`
                }
              >
                <Icon className="w-4 h-4 shrink-0" />
                {!collapsed && <span className="truncate">{label}</span>}
              </NavLink>
            ))}
          </div>
        </div>
      ))}

      {isAdmin && (
        <div className="pt-2 border-t border-[#E5E7EB] dark:border-[#222834]">
          <Link
            to="/admin"
            onClick={onClickItem}
            className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-semibold text-[#F59E0B] hover:bg-[#F59E0B]/10"
          >
            <ShieldCheck className="w-4 h-4 shrink-0" />
            {!collapsed && <span>Admin Console</span>}
          </Link>
        </div>
      )}
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#F7F8FA] dark:bg-[#0B0E11] text-[#111827] dark:text-[#F5F7FA]">
      {/* Desktop Single Sidebar Navigation */}
      <aside
        className={`hidden lg:flex flex-col shrink-0 border-r border-[#E5E7EB] dark:border-[#222834] bg-[#FFFFFF] dark:bg-[#12161C] transition-all duration-200 ${
          collapsed ? 'w-16' : 'w-60'
        }`}
      >
        <div className="h-16 px-3 flex items-center justify-between border-b border-[#E5E7EB] dark:border-[#222834]">
          <Link to="/app" className="truncate">
            <BrandMark compact={collapsed} />
          </Link>
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="p-1.5 rounded-md text-[#6B7280] hover:text-[#111827] dark:hover:text-[#F5F7FA] hover:bg-[#F7F8FA] dark:hover:bg-[#171C24] cursor-pointer"
          >
            {collapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
          </button>
        </div>
        {renderSidebarLinks()}
        <div className="p-2.5 border-t border-[#E5E7EB] dark:border-[#222834]">
          <button
            type="button"
            onClick={() => logout().then(() => navigate('/login'))}
            className="w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium text-[#6B7280] dark:text-[#9CA3AF] hover:text-[#EF4444] hover:bg-[#EF4444]/10 cursor-pointer"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            {!collapsed && <span>Sign out</span>}
          </button>
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileDrawer && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-black/50" onClick={() => setMobileDrawer(false)} />
          <aside className="relative w-68 max-w-[85vw] bg-[#FFFFFF] dark:bg-[#12161C] border-r border-[#E5E7EB] dark:border-[#222834] flex flex-col z-10">
            <div className="h-16 px-4 flex items-center justify-between border-b border-[#E5E7EB] dark:border-[#222834]">
              <BrandMark />
              <button
                type="button"
                onClick={() => setMobileDrawer(false)}
                aria-label="Close navigation"
                className="p-1.5 rounded-md text-[#6B7280]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {renderSidebarLinks(() => setMobileDrawer(false))}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Single Unified Top Bar */}
        <header className="sticky top-0 z-30 h-16 border-b border-[#E5E7EB] dark:border-[#222834] bg-[#FFFFFF]/95 dark:bg-[#12161C]/95 backdrop-blur px-3 sm:px-6 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setMobileDrawer(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 rounded-lg border border-[#E5E7EB] dark:border-[#222834] text-[#111827] dark:text-[#F5F7FA]"
            >
              <Menu className="w-4 h-4" />
            </button>

            {/* Deriv Active Account Switcher (Displays both Real & Demo accounts cleanly) */}
            {deriv.connected && deriv.accounts.length > 0 ? (
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className={`hidden sm:inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-bold uppercase ${
                    deriv.accountType === 'real'
                      ? 'bg-[#00B894]/15 text-[#008A6E] dark:text-[#16C784]'
                      : 'bg-[#F59E0B]/15 text-[#D97706] dark:text-[#F59E0B]'
                  }`}
                >
                  {deriv.accountType === 'real' ? 'REAL' : 'DEMO'}
                </span>
                <select
                  aria-label="Active Deriv Account"
                  value={deriv.activeLoginId || ''}
                  onChange={handleAccountChange}
                  className="max-w-[200px] sm:max-w-xs rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] px-2.5 py-1.5 text-xs sm:text-sm font-mono tabular-nums text-[#111827] dark:text-[#F5F7FA] focus:outline-none focus:border-[#00B894]"
                >
                  {deriv.accounts.map((acc) => (
                    <option key={acc.loginId} value={acc.loginId}>
                      {acc.accountType === 'real' ? 'REAL' : 'DEMO'} · {acc.loginId} · {acc.balance.toFixed(2)} {acc.currency}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <Link
                to="/app/connections"
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#00B894]/40 bg-[#00B894]/10 px-3 py-1.5 text-xs font-semibold text-[#008A6E] dark:text-[#16C784] whitespace-nowrap"
              >
                <Link2 className="w-3.5 h-3.5" />
                Connect Deriv
              </Link>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Quick Actions Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setQuickMenuOpen((o) => !o)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#00B894] hover:bg-[#00A383] px-3 py-1.5 text-xs sm:text-sm font-semibold text-white dark:text-[#0B0E11] cursor-pointer"
              >
                <span>Quick Actions</span>
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
              {quickMenuOpen && (
                <div
                  className="absolute right-0 mt-2 w-48 rounded-xl border border-[#E5E7EB] dark:border-[#222834] bg-[#FFFFFF] dark:bg-[#12161C] shadow-lg py-1.5 z-50"
                  onMouseLeave={() => setQuickMenuOpen(false)}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setQuickMenuOpen(false);
                      navigate('/app/trade');
                    }}
                    className="w-full px-3.5 py-2 text-left text-sm hover:bg-[#F7F8FA] dark:hover:bg-[#171C24] flex items-center gap-2 cursor-pointer"
                  >
                    <CandlestickChart className="w-4 h-4 text-[#00B894]" />
                    New Trade
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setQuickMenuOpen(false);
                      navigate('/app/wallet/deposit');
                    }}
                    className="w-full px-3.5 py-2 text-left text-sm hover:bg-[#F7F8FA] dark:hover:bg-[#171C24] flex items-center gap-2 cursor-pointer"
                  >
                    <ArrowDownToLine className="w-4 h-4 text-[#00B894]" />
                    Deposit
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setQuickMenuOpen(false);
                      navigate('/app/wallet/withdraw');
                    }}
                    className="w-full px-3.5 py-2 text-left text-sm hover:bg-[#F7F8FA] dark:hover:bg-[#171C24] flex items-center gap-2 cursor-pointer"
                  >
                    <ArrowUpFromLine className="w-4 h-4 text-[#00B894]" />
                    Withdraw
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setAiOpen(true)}
              aria-label="Open Quantitative AI Assistant"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#171C24] px-2.5 py-1.5 text-xs font-medium hover:border-[#00B894] cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#00B894]" />
              <span className="hidden md:inline">AI Quant</span>
            </button>

            <Link
              to="/app/notifications"
              aria-label="Notifications"
              className="relative p-2 rounded-lg border border-[#E5E7EB] dark:border-[#222834] text-[#6B7280] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#F5F7FA]"
            >
              <Bell className="w-4 h-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[16px] h-4 rounded-full bg-[#EF4444] px-1 text-[10px] font-bold text-white flex items-center justify-center">
                  {unreadCount}
                </span>
              )}
            </Link>

            <div className="hidden sm:block">
              <ThemeSelector syncBackend />
            </div>
          </div>
        </header>

        <main className="flex-1 p-3 sm:p-6 max-w-[1600px] w-full mx-auto min-w-0">
          <Outlet />
        </main>
      </div>

      {/* AI Quantitative Intelligence Drawer */}
      {aiOpen && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div className="fixed inset-0 bg-black/40" onClick={() => setAiOpen(false)} />
          <div className="relative w-full max-w-md bg-[#FFFFFF] dark:bg-[#12161C] border-l border-[#E5E7EB] dark:border-[#222834] flex flex-col z-10 h-full">
            <div className="h-16 px-4 border-b border-[#E5E7EB] dark:border-[#222834] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[#00B894]" />
                <span className="font-semibold text-sm">QUANTIS Quantitative Assistant</span>
              </div>
              <button type="button" onClick={() => setAiOpen(false)} className="p-1.5 text-[#6B7280] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-3 text-sm">
              {aiMessages.length === 0 && (
                <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] p-3.5 text-xs text-[#6B7280] dark:text-[#9CA3AF] leading-relaxed">
                  Ask about your live account risk parameters, trade performance, strategy parameter logic, or Deriv market mechanics. All calculations stay grounded in your verified account state.
                </div>
              )}
              {aiMessages.map((m, idx) => (
                <div
                  key={idx}
                  className={`rounded-lg p-3 whitespace-pre-wrap ${
                    m.role === 'user'
                      ? 'bg-[#00B894]/12 border border-[#00B894]/25 ml-6'
                      : 'bg-[#F7F8FA] dark:bg-[#0B0E11] border border-[#E5E7EB] dark:border-[#222834] mr-6'
                  }`}
                >
                  {m.text}
                </div>
              ))}
              {aiBusy && <div className="text-xs text-[#6B7280]">Analyzing account context...</div>}
            </div>
            <form onSubmit={submitAi} className="p-3 border-t border-[#E5E7EB] dark:border-[#222834] flex gap-2">
              <input
                type="text"
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                placeholder="Ask about risk limits, trade stats, or strategy..."
                className="flex-1 rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] px-3 py-2 text-sm focus:outline-none focus:border-[#00B894]"
              />
              <button
                type="submit"
                disabled={aiBusy || !aiPrompt.trim()}
                className="rounded-lg bg-[#00B894] px-4 py-2 text-sm font-semibold text-white dark:text-[#0B0E11] disabled:opacity-50 cursor-pointer"
              >
                Send
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
