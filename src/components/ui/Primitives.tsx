import React from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext.tsx';
import type { ThemeMode } from '../../shared/types.ts';
import { apiFetch } from '../../lib/api.ts';

export function Surface({
  children,
  className = '',
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`rounded-xl border border-[#E5E7EB] dark:border-[#222834] bg-white dark:bg-[#12161C] ${className}`}
    >
      {children}
    </div>
  );
}

export function PrimaryButton({
  children,
  className = '',
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-2 rounded-lg bg-[#00B894] hover:bg-[#00A383] disabled:opacity-50 disabled:cursor-not-allowed px-4 py-2 text-sm font-semibold text-white dark:text-[#0B0E11] transition-colors cursor-pointer ${className}`}
    >
      {children}
    </button>
  );
}

export function SecondaryButton({
  children,
  className = '',
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-2 rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#171C24] hover:bg-[#EBEEF3] dark:hover:bg-[#1E242E] disabled:opacity-50 px-4 py-2 text-sm font-medium text-[#111827] dark:text-[#F5F7FA] transition-colors cursor-pointer ${className}`}
    >
      {children}
    </button>
  );
}

export function DangerButton({
  children,
  className = '',
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-2 rounded-lg bg-[#EF4444] hover:bg-[#DC2626] disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white transition-colors cursor-pointer ${className}`}
    >
      {children}
    </button>
  );
}

export function FieldInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`w-full rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-white dark:bg-[#0B0E11] px-3 py-2 text-sm text-[#111827] dark:text-[#F5F7FA] placeholder-[#6B7280] dark:placeholder-[#9CA3AF] focus:outline-none focus:border-[#00B894] ${props.className || ''}`}
    />
  );
}

export function FieldSelect(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      {...props}
      className={`w-full rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-white dark:bg-[#0B0E11] px-3 py-2 text-sm text-[#111827] dark:text-[#F5F7FA] focus:outline-none focus:border-[#00B894] ${props.className || ''}`}
    />
  );
}

export function StatMetric({
  label,
  value,
  subValue,
  tone = 'neutral',
}: {
  label: string;
  value: string;
  subValue?: string;
  tone?: 'neutral' | 'positive' | 'negative' | 'warning';
}) {
  const toneClass =
    tone === 'positive'
      ? 'text-[#00B894] dark:text-[#16C784]'
      : tone === 'negative'
        ? 'text-[#EF4444]'
        : tone === 'warning'
          ? 'text-[#F59E0B]'
          : 'text-[#111827] dark:text-[#F5F7FA]';

  return (
    <Surface className="p-4">
      <div className="text-xs font-medium text-[#6B7280] dark:text-[#9CA3AF]">{label}</div>
      <div className={`mt-1.5 text-xl font-bold tabular-nums font-mono ${toneClass}`}>{value}</div>
      {subValue && (
        <div className="mt-1 text-xs text-[#6B7280] dark:text-[#9CA3AF] truncate">{subValue}</div>
      )}
    </Surface>
  );
}

export function StatusText({
  status,
}: {
  status: string;
}) {
  const upper = status.toUpperCase();
  let color = 'text-[#6B7280] dark:text-[#9CA3AF] bg-[#F7F8FA] dark:bg-[#171C24] border-[#E5E7EB] dark:border-[#222834]';
  if (['CONNECTED', 'RUNNING', 'ACTIVE', 'WON', 'COMPLETED', 'ALLOWED', 'READY', 'OK'].includes(upper)) {
    color = 'text-[#008A6E] dark:text-[#16C784] bg-[#00B894]/10 border-[#00B894]/25';
  } else if (['FAILED', 'RISK_LOCKED', 'SUSPENDED', 'LOST', 'REJECTED', 'BLOCKED', 'DISCONNECTED', 'EXPIRED'].includes(upper)) {
    color = 'text-[#DC2626] dark:text-[#EF4444] bg-[#EF4444]/10 border-[#EF4444]/25';
  } else if (['PENDING', 'PAUSED', 'OPEN', 'RECONNECTING', 'REQUIRES_REAUTHORIZATION', 'PROCESSING'].includes(upper)) {
    color = 'text-[#D97706] dark:text-[#F59E0B] bg-[#F59E0B]/10 border-[#F59E0B]/25';
  }

  return (
    <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${color}`}>
      {status}
    </span>
  );
}

export function ThemeSelector({ syncBackend = false }: { syncBackend?: boolean }) {
  const { mode, setMode } = useTheme();

  const handleSelect = (next: ThemeMode) => {
    setMode(next);
    if (syncBackend) {
      apiFetch('/api/auth/preferences', {
        method: 'PATCH',
        body: JSON.stringify({ theme: next }),
      }).catch(() => {});
    }
  };

  const options: Array<{ id: ThemeMode; label: string; Icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'light', label: 'Light', Icon: Sun },
    { id: 'dark', label: 'Dark', Icon: Moon },
    { id: 'system', label: 'System', Icon: Monitor },
  ];

  return (
    <div
      className="inline-flex items-center rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#171C24] p-0.5"
      role="group"
      aria-label="Theme mode"
    >
      {options.map(({ id, label, Icon }) => {
        const active = mode === id;
        return (
          <button
            key={id}
            type="button"
            title={`${label} theme`}
            aria-label={`${label} theme`}
            onClick={() => handleSelect(id)}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors cursor-pointer ${
              active
                ? 'bg-white dark:bg-[#0B0E11] text-[#111827] dark:text-[#F5F7FA] shadow-xs'
                : 'text-[#6B7280] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#F5F7FA]'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <Surface className="p-8 text-center">
      <h3 className="text-base font-semibold text-[#111827] dark:text-[#F5F7FA]">{title}</h3>
      <p className="mt-1.5 text-sm text-[#6B7280] dark:text-[#9CA3AF] max-w-md mx-auto">{description}</p>
      {action && <div className="mt-4">{action}</div>}
    </Surface>
  );
}
