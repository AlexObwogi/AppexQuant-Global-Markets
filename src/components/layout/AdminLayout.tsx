import React from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import {
  Activity,
  ArrowLeft,
  Bot,
  CreditCard,
  FileSearch,
  Headphones,
  LayoutDashboard,
  Link2,
  Receipt,
  Server,
  ShieldAlert,
  Users,
} from 'lucide-react';
import { BrandMark } from '../BrandMark.tsx';
import { ThemeSelector } from '../ui/Primitives.tsx';

const ADMIN_LINKS = [
  { to: '/admin', label: 'Overview', Icon: LayoutDashboard },
  { to: '/admin/users', label: 'Users & RBAC', Icon: Users },
  { to: '/admin/connections', label: 'Deriv Connections', Icon: Link2 },
  { to: '/admin/bots', label: 'Bots & Execution', Icon: Bot },
  { to: '/admin/subscriptions', label: 'Subscriptions', Icon: CreditCard },
  { to: '/admin/transactions', label: 'Transactions', Icon: Receipt },
  { to: '/admin/financial-monitoring', label: 'Financial Monitoring', Icon: ShieldAlert },
  { to: '/admin/audit', label: 'Audit Logs', Icon: FileSearch },
  { to: '/admin/support', label: 'Support Queue', Icon: Headphones },
  { to: '/admin/system', label: 'System Health', Icon: Server },
];

export function AdminLayout() {
  return (
    <div className="min-h-screen flex bg-[#F7F8FA] dark:bg-[#0B0E11] text-[#111827] dark:text-[#F5F7FA]">
      <aside className="hidden md:flex flex-col w-60 shrink-0 border-r border-[#E5E7EB] dark:border-[#222834] bg-[#FFFFFF] dark:bg-[#12161C]">
        <div className="h-16 px-4 flex items-center justify-between border-b border-[#E5E7EB] dark:border-[#222834]">
          <BrandMark />
          <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-[#F59E0B]/15 text-[#F59E0B]">
            Admin
          </span>
        </div>
        <nav className="flex-1 overflow-y-auto px-2.5 py-3 space-y-1">
          {ADMIN_LINKS.map(({ to, label, Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/admin'}
              className={({ isActive }) =>
                `flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-[#00B894]/12 text-[#008A6E] dark:text-[#16C784]'
                    : 'text-[#6B7280] dark:text-[#9CA3AF] hover:bg-[#F7F8FA] dark:hover:bg-[#171C24]'
                }`
              }
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="p-3 border-t border-[#E5E7EB] dark:border-[#222834]">
          <Link
            to="/app"
            className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-[#6B7280] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#F5F7FA]"
          >
            <ArrowLeft className="w-4 h-4" />
            Trader Workspace
          </Link>
        </div>
      </aside>

      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 border-b border-[#E5E7EB] dark:border-[#222834] bg-[#FFFFFF] dark:bg-[#12161C] px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Activity className="w-4 h-4 text-[#00B894]" />
            <span>QUANTIS Operations & Compliance Console</span>
          </div>
          <div className="flex items-center gap-3">
            <Link to="/app" className="md:hidden text-xs font-medium text-[#00B894]">
              Workspace
            </Link>
            <ThemeSelector />
          </div>
        </header>
        <main className="flex-1 p-4 sm:p-6 max-w-7xl w-full mx-auto min-w-0">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
