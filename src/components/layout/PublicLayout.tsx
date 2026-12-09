import React, { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { Menu, X } from 'lucide-react';
import { BrandMark } from '../BrandMark.tsx';
import { ThemeSelector } from '../ui/Primitives.tsx';
import { useAuth } from '../../context/AuthContext.tsx';
import { CLIENT_BUILD_ID } from '../../lib/buildInfo.ts';

export function PublicLayout() {
  const { user, loading } = useAuth();
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  const navItems = [
    { to: '/markets', label: 'Markets' },
    { to: '/features', label: 'Features' },
    { to: '/strategies', label: 'Strategies' },
    { to: '/pricing', label: 'Pricing' },
  ];

  const focusRing =
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00B894] focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#0B0E11]';

  return (
    <div className="min-h-screen flex flex-col bg-[#FFFFFF] dark:bg-[#0B0E11] text-[#111827] dark:text-[#F5F7FA]">
      <header className="sticky top-0 z-40 border-b border-[#E5E7EB] dark:border-[#222834] bg-[#FFFFFF]/95 dark:bg-[#0B0E11]/95 backdrop-blur">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <Link
            to="/"
            aria-label="QUANTIS Home"
            className={`shrink-0 inline-flex items-center min-h-[44px] rounded-lg whitespace-nowrap ${focusRing}`}
          >
            <BrandMark />
          </Link>

          <nav className="hidden md:flex items-center gap-6 lg:gap-7" aria-label="Primary Navigation">
            {navItems.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  `inline-flex items-center min-h-[44px] px-1 text-sm font-medium whitespace-nowrap transition-colors rounded-md ${focusRing} ${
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

          <div className="flex items-center justify-end gap-2 sm:gap-3 shrink-0">
            <div className="hidden md:flex items-center justify-end gap-3 min-w-[232px]">
              <ThemeSelector className="min-h-[44px] px-3" />
              {loading ? (
                <div
                  aria-hidden="true"
                  className="inline-flex items-center justify-end gap-2 min-w-[144px] h-11"
                >
                  <span className="h-9 w-16 rounded-lg bg-[#F7F8FA] dark:bg-[#171C24] animate-pulse" />
                  <span className="h-10 w-20 rounded-lg bg-[#00B894]/25 animate-pulse" />
                </div>
              ) : user ? (
                <div className="inline-flex items-center justify-end min-w-[144px]">
                  <Link
                    to="/app"
                    className={`inline-flex items-center justify-center min-h-[44px] rounded-lg bg-[#00B894] hover:bg-[#00A383] px-4 text-sm font-semibold text-white dark:text-[#0B0E11] transition-colors whitespace-nowrap shrink-0 ${focusRing}`}
                  >
                    Workspace
                  </Link>
                </div>
              ) : (
                <div className="inline-flex items-center justify-end gap-2 min-w-[144px]">
                  <Link
                    to="/login"
                    className={`inline-flex items-center justify-center min-h-[44px] rounded-lg px-3 text-sm font-medium text-[#111827] dark:text-[#F5F7FA] hover:bg-[#F7F8FA] dark:hover:bg-[#171C24] transition-colors whitespace-nowrap shrink-0 ${focusRing}`}
                  >
                    Log in
                  </Link>
                  <Link
                    to="/register"
                    className={`inline-flex items-center justify-center min-h-[44px] rounded-lg bg-[#00B894] hover:bg-[#00A383] px-4 text-sm font-semibold text-white dark:text-[#0B0E11] transition-colors whitespace-nowrap shrink-0 ${focusRing}`}
                  >
                    Sign up
                  </Link>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setMobileOpen((v) => !v)}
              aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileOpen}
              aria-controls="public-mobile-menu"
              className={`md:hidden inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-lg border border-[#E5E7EB] dark:border-[#222834] text-[#111827] dark:text-[#F5F7FA] hover:border-[#00B894] transition-colors cursor-pointer ${focusRing}`}
            >
              {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {mobileOpen && (
          <div
            id="public-mobile-menu"
            className="md:hidden border-t border-[#E5E7EB] dark:border-[#222834] bg-[#FFFFFF] dark:bg-[#12161C] px-4 py-4 space-y-2"
          >
            <nav aria-label="Mobile Navigation" className="space-y-1">
              {navItems.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  onClick={() => setMobileOpen(false)}
                  className={({ isActive }) =>
                    `flex items-center min-h-[44px] rounded-lg px-3 text-sm font-medium transition-colors ${focusRing} ${
                      isActive
                        ? 'bg-[#00B894]/10 text-[#00B894]'
                        : 'text-[#111827] dark:text-[#F5F7FA] hover:bg-[#F7F8FA] dark:hover:bg-[#171C24]'
                    }`
                  }
                >
                  {item.label}
                </NavLink>
              ))}
            </nav>

            <div className="pt-2 border-t border-[#E5E7EB] dark:border-[#222834] flex items-center justify-between px-3 py-1">
              <span className="text-xs font-medium text-[#6B7280] dark:text-[#9CA3AF]">Appearance</span>
              <ThemeSelector className="min-h-[44px] px-3" />
            </div>

            <div className="pt-3 border-t border-[#E5E7EB] dark:border-[#222834] space-y-2">
              {user ? (
                <Link
                  to="/app"
                  onClick={() => setMobileOpen(false)}
                  className={`flex w-full items-center justify-center min-h-[44px] rounded-lg bg-[#00B894] hover:bg-[#00A383] px-4 text-sm font-semibold text-white dark:text-[#0B0E11] transition-colors ${focusRing}`}
                >
                  Workspace
                </Link>
              ) : (
                <>
                  <Link
                    to="/login"
                    onClick={() => setMobileOpen(false)}
                    className={`flex w-full items-center justify-center min-h-[44px] rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] hover:border-[#00B894] px-4 text-sm font-semibold text-[#111827] dark:text-[#F5F7FA] transition-colors ${focusRing}`}
                  >
                    Log in
                  </Link>
                  <Link
                    to="/register"
                    onClick={() => setMobileOpen(false)}
                    className={`flex w-full items-center justify-center min-h-[44px] rounded-lg bg-[#00B894] hover:bg-[#00A383] px-4 text-sm font-semibold text-white dark:text-[#0B0E11] transition-colors ${focusRing}`}
                  >
                    Sign up
                  </Link>
                </>
              )}
            </div>
          </div>
        )}
      </header>

      <main className="flex-1 min-w-0">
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
                <li><Link to="/features" className={`hover:text-[#00B894] rounded ${focusRing}`}>Features</Link></li>
                <li><Link to="/markets" className={`hover:text-[#00B894] rounded ${focusRing}`}>Live Markets</Link></li>
                <li><Link to="/strategies" className={`hover:text-[#00B894] rounded ${focusRing}`}>Strategies</Link></li>
                <li><Link to="/pricing" className={`hover:text-[#00B894] rounded ${focusRing}`}>Pricing</Link></li>
              </ul>
            </div>
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#111827] dark:text-[#F5F7FA]">Resources</h3>
              <ul className="mt-3 space-y-2 text-sm text-[#6B7280] dark:text-[#9CA3AF]">
                <li><Link to="/about" className={`hover:text-[#00B894] rounded ${focusRing}`}>About</Link></li>
                <li><Link to="/documentation" className={`hover:text-[#00B894] rounded ${focusRing}`}>Documentation</Link></li>
                <li><Link to="/security" className={`hover:text-[#00B894] rounded ${focusRing}`}>Security</Link></li>
                <li><Link to="/help" className={`hover:text-[#00B894] rounded ${focusRing}`}>Help Center</Link></li>
                <li><Link to="/contact" className={`hover:text-[#00B894] rounded ${focusRing}`}>Contact</Link></li>
              </ul>
            </div>
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#111827] dark:text-[#F5F7FA]">Legal & Governance</h3>
              <ul className="mt-3 space-y-2 text-sm text-[#6B7280] dark:text-[#9CA3AF]">
                <li><Link to="/legal/terms" className={`hover:text-[#00B894] rounded ${focusRing}`}>Terms of Service</Link></li>
                <li><Link to="/legal/privacy" className={`hover:text-[#00B894] rounded ${focusRing}`}>Privacy Policy</Link></li>
                <li><Link to="/legal/risk" className={`hover:text-[#00B894] rounded ${focusRing}`}>Risk Disclosure</Link></li>
              </ul>
            </div>
          </div>
          <div className="mt-10 pt-6 border-t border-[#E5E7EB] dark:border-[#222834] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-[#6B7280] dark:text-[#9CA3AF]">
            <span>© {new Date().getFullYear()} QUANTIS. All rights reserved. <span className="ml-2 font-mono opacity-75">Build {CLIENT_BUILD_ID}</span></span>
            <span>Trading financial derivatives carries substantial risk of loss. Simulated backtests do not guarantee live performance.</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
