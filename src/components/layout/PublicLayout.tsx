import React, { useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import { Menu, X } from 'lucide-react';
import { BrandMark } from '../BrandMark.tsx';
import { ThemeSelector } from '../ui/Primitives.tsx';
import { useAuth } from '../../context/AuthContext.tsx';

export function PublicLayout() {
  const { user } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);

  const navItems = [
    { to: '/markets', label: 'Markets' },
    { to: '/features', label: 'Features' },
    { to: '/strategies', label: 'Strategies' },
    { to: '/pricing', label: 'Pricing' },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-[#FFFFFF] dark:bg-[#0B0E11] text-[#111827] dark:text-[#F5F7FA]">
      <header className="sticky top-0 z-40 border-b border-[#E5E7EB] dark:border-[#222834] bg-[#FFFFFF]/95 dark:bg-[#0B0E11]/95 backdrop-blur">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <Link to="/" aria-label="QUANTIS Home">
            <BrandMark />
          </Link>

          <nav className="hidden md:flex items-center gap-6" aria-label="Primary Navigation">
            {navItems.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  `text-sm font-medium transition-colors ${
                    isActive
                      ? 'text-[#00B894]'
                      : 'text-[#6B7280] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#F5F7FA]'
                  }`
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>

          <div className="flex items-center gap-2 sm:gap-3">
            <div className="hidden sm:block">
              <ThemeSelector />
            </div>
            {user ? (
              <Link
                to="/app"
                className="rounded-lg bg-[#00B894] hover:bg-[#00A383] px-3 py-1.5 sm:px-3.5 sm:py-2 text-xs sm:text-sm font-semibold text-white dark:text-[#0B0E11] transition-colors whitespace-nowrap"
              >
                Workspace
              </Link>
            ) : (
              <>
                <Link
                  to="/login"
                  className="hidden sm:inline-flex rounded-lg px-3 py-2 text-sm font-medium text-[#111827] dark:text-[#F5F7FA] hover:bg-[#F7F8FA] dark:hover:bg-[#171C24]"
                >
                  Log in
                </Link>
                <Link
                  to="/register"
                  className="rounded-lg bg-[#00B894] hover:bg-[#00A383] px-3 py-1.5 sm:px-3.5 sm:py-2 text-xs sm:text-sm font-semibold text-white dark:text-[#0B0E11] transition-colors whitespace-nowrap"
                >
                  Get started
                </Link>
              </>
            )}
            <button
              type="button"
              onClick={() => setMobileOpen((v) => !v)}
              aria-label="Toggle Menu"
              className="md:hidden p-2 rounded-lg border border-[#E5E7EB] dark:border-[#222834] text-[#111827] dark:text-[#F5F7FA]"
            >
              {mobileOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {mobileOpen && (
          <div className="md:hidden border-t border-[#E5E7EB] dark:border-[#222834] bg-[#FFFFFF] dark:bg-[#12161C] px-4 py-4 space-y-3">
            {navItems.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                onClick={() => setMobileOpen(false)}
                className="block rounded-lg px-3 py-2 text-sm font-medium text-[#111827] dark:text-[#F5F7FA] hover:bg-[#F7F8FA] dark:hover:bg-[#171C24]"
              >
                {item.label}
              </Link>
            ))}
            {!user && (
              <Link
                to="/login"
                onClick={() => setMobileOpen(false)}
                className="block rounded-lg px-3 py-2 text-sm font-medium text-[#00B894]"
              >
                Log in
              </Link>
            )}
            <div className="sm:hidden pt-2 border-t border-[#E5E7EB] dark:border-[#222834] flex items-center justify-between px-3">
              <span className="text-xs font-medium text-[#6B7280] dark:text-[#9CA3AF]">Appearance</span>
              <ThemeSelector />
            </div>
          </div>
        )}
      </header>

      <main className="flex-1">
        <Outlet />
      </main>

      <footer className="border-t border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0E1217] py-12">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-8">
            <div className="lg:col-span-2">
              <BrandMark />
              <p className="mt-3 text-sm text-[#6B7280] dark:text-[#9CA3AF] max-w-sm leading-relaxed">
                Precision. Intelligence. Control. Quantitative trading infrastructure, deterministic strategy testing, independent risk governance, and Deriv-connected financial management.
              </p>
            </div>
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#111827] dark:text-[#F5F7FA]">Platform</h3>
              <ul className="mt-3 space-y-2 text-sm text-[#6B7280] dark:text-[#9CA3AF]">
                <li><Link to="/features" className="hover:text-[#00B894]">Features</Link></li>
                <li><Link to="/markets" className="hover:text-[#00B894]">Live Markets</Link></li>
                <li><Link to="/strategies" className="hover:text-[#00B894]">Strategies</Link></li>
                <li><Link to="/pricing" className="hover:text-[#00B894]">Pricing</Link></li>
              </ul>
            </div>
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#111827] dark:text-[#F5F7FA]">Resources</h3>
              <ul className="mt-3 space-y-2 text-sm text-[#6B7280] dark:text-[#9CA3AF]">
                <li><Link to="/about" className="hover:text-[#00B894]">About</Link></li>
                <li><Link to="/documentation" className="hover:text-[#00B894]">Documentation</Link></li>
                <li><Link to="/security" className="hover:text-[#00B894]">Security</Link></li>
                <li><Link to="/help" className="hover:text-[#00B894]">Help Center</Link></li>
                <li><Link to="/contact" className="hover:text-[#00B894]">Contact</Link></li>
              </ul>
            </div>
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#111827] dark:text-[#F5F7FA]">Legal & Governance</h3>
              <ul className="mt-3 space-y-2 text-sm text-[#6B7280] dark:text-[#9CA3AF]">
                <li><Link to="/legal/terms" className="hover:text-[#00B894]">Terms of Service</Link></li>
                <li><Link to="/legal/privacy" className="hover:text-[#00B894]">Privacy Policy</Link></li>
                <li><Link to="/legal/risk" className="hover:text-[#00B894]">Risk Disclosure</Link></li>
              </ul>
            </div>
          </div>
          <div className="mt-10 pt-6 border-t border-[#E5E7EB] dark:border-[#222834] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-[#6B7280] dark:text-[#9CA3AF]">
            <span>© {new Date().getFullYear()} QUANTIS. All rights reserved.</span>
            <span>Trading financial derivatives carries substantial risk of loss. Simulated backtests do not guarantee live performance.</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
