import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type {
  PlanEntitlements,
  PlanId,
  SafeDerivConnection,
  UserPreferences,
  UserProfile,
} from '../shared/types.ts';
import { ApiError, apiFetch, setAuthTokens, setCsrfToken } from '../lib/api.ts';
import { getFirstTouchAttribution } from '../lib/attribution.ts';
import { useTheme } from './ThemeContext.tsx';

interface AuthState {
  user: UserProfile | null;
  preferences: UserPreferences | null;
  subscription: { planId: PlanId; status: string; entitlements: PlanEntitlements } | null;
  deriv: SafeDerivConnection;
  requiresReauthorization: boolean;
  loading: boolean;
  oauthRecoveryError: string | null;
}

interface AuthContextValue extends AuthState {
  refreshMe: () => Promise<UserProfile | null>;
  clearOAuthRecoveryError: () => void;
  setOAuthRecoveryError: (message: string | null) => void;
  logout: () => Promise<void>;
  switchDerivAccount: (loginId: string) => Promise<void>;
  syncDeriv: () => Promise<void>;
  reauthorizeDeriv: (destination?: string) => Promise<void>;
  disconnectDeriv: () => Promise<void>;
  startDerivOAuth: (destination?: string, action?: 'connect' | 'signup') => Promise<void>;
}

const EMPTY_DERIV: SafeDerivConnection = {
  connected: false,
  status: 'DISCONNECTED',
  scopes: [],
  accounts: [],
};

const AuthContext = createContext<AuthContextValue | null>(null);

function isConnReauthRequired(conn?: SafeDerivConnection): boolean {
  if (!conn) return false;
  return (
    !conn.connected &&
    (conn.status === 'REQUIRES_REAUTHORIZATION' ||
      conn.status === 'EXPIRED' ||
      conn.status === 'RECONNECT_REQUIRED')
  );
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const { setMode } = useTheme();
  const [state, setState] = useState<AuthState>({
    user: null,
    preferences: null,
    subscription: null,
    deriv: EMPTY_DERIV,
    requiresReauthorization: false,
    loading: true,
    oauthRecoveryError: null,
  });

  const setOAuthRecoveryError = useCallback((message: string | null) => {
    setState((prev) => ({ ...prev, oauthRecoveryError: message }));
  }, []);

  const clearOAuthRecoveryError = useCallback(() => {
    setState((prev) => ({ ...prev, oauthRecoveryError: null }));
  }, []);

  const refreshMe = useCallback(async (): Promise<UserProfile | null> => {
    try {
      const data = await apiFetch<{
        authenticated?: boolean;
        csrfToken?: string;
        user: UserProfile | null;
        preferences?: UserPreferences;
        subscription?: { planId: PlanId; status: string; entitlements: PlanEntitlements };
        deriv?: SafeDerivConnection;
        requiresReauthorization?: boolean;
      }>('/api/auth/session');

      if (!data.authenticated || !data.user) {
        setCsrfToken(null);
        setState((prev) => ({
          user: null,
          preferences: null,
          subscription: null,
          deriv: EMPTY_DERIV,
          requiresReauthorization: false,
          loading: false,
          oauthRecoveryError: prev.oauthRecoveryError,
        }));
        return null;
      }

      if (data.csrfToken) {
        setCsrfToken(data.csrfToken);
      }

      const derivConn = data.deriv || EMPTY_DERIV;
      const needsReauth = Boolean(data.requiresReauthorization || isConnReauthRequired(derivConn));

      setState({
        user: data.user,
        preferences: data.preferences || null,
        subscription: data.subscription || null,
        deriv: derivConn,
        requiresReauthorization: needsReauth,
        loading: false,
        oauthRecoveryError: null,
      });

      if (data.preferences?.theme) {
        setMode(data.preferences.theme);
      }

      const firstTouch = getFirstTouchAttribution();
      if (firstTouch) {
        apiFetch('/api/partners/attribution', {
          method: 'POST',
          body: JSON.stringify(firstTouch),
        }).catch(() => {});
      }
      return data.user;
    } catch {
      setState((prev) => ({
        user: null,
        preferences: null,
        subscription: null,
        deriv: EMPTY_DERIV,
        requiresReauthorization: false,
        loading: false,
        oauthRecoveryError: prev.oauthRecoveryError,
      }));
      return null;
    }
  }, [setMode]);

  useEffect(() => {
    refreshMe();
  }, [refreshMe]);

  useEffect(() => {
    if (!state.user || !state.deriv.connected) return;
    let active = true;
    let timer: ReturnType<typeof setInterval> | null = null;

    const pollBalance = async () => {
      if (!active || (typeof document !== 'undefined' && document.visibilityState !== 'visible')) return;
      try {
        const res = await apiFetch<{
          balance?: number | null;
          currency?: string | null;
          activeLoginId?: string;
          accountType?: 'demo' | 'real' | null;
          accounts?: SafeDerivConnection['accounts'];
          lastSyncedAt?: string;
        }>('/api/deriv/balance');
        if (!active) return;
        setState((prev) => {
          if (!prev.deriv.connected) return prev;
          return {
            ...prev,
            requiresReauthorization: false,
            deriv: {
              ...prev.deriv,
              balance: res.balance !== undefined ? res.balance : prev.deriv.balance,
              currency: res.currency !== undefined ? res.currency : prev.deriv.currency,
              activeLoginId: res.activeLoginId ?? prev.deriv.activeLoginId,
              accountType: res.accountType !== undefined ? res.accountType : prev.deriv.accountType,
              accounts: Array.isArray(res.accounts) && res.accounts.length > 0 ? res.accounts : prev.deriv.accounts,
              lastSyncedAt: res.lastSyncedAt ?? prev.deriv.lastSyncedAt,
            },
          };
        });
      } catch (err: unknown) {
        if (!active) return;
        if (err instanceof ApiError && (err.status === 401 || err.code === 'REQUIRES_REAUTHORIZATION')) {
          setState((prev) => ({
            ...prev,
            requiresReauthorization: true,
            deriv: {
              ...prev.deriv,
              connected: false,
              status: 'REQUIRES_REAUTHORIZATION',
            },
          }));
        }
      }
    };

    const startPolling = () => {
      if (timer) return;
      timer = setInterval(() => {
        void pollBalance();
      }, 10_000);
    };

    const stopPolling = () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void pollBalance();
        startPolling();
      } else {
        stopPolling();
      }
    };

    if (typeof document === 'undefined' || document.visibilityState === 'visible') {
      startPolling();
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      active = false;
      stopPolling();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [state.user?.id, state.deriv.connected]);

  const logout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } finally {
      setAuthTokens(null, null);
      setState({
        user: null,
        preferences: null,
        subscription: null,
        deriv: EMPTY_DERIV,
        requiresReauthorization: false,
        loading: false,
        oauthRecoveryError: null,
      });
    }
  };

  const switchDerivAccount = async (loginId: string) => {
    const res = await apiFetch<{ connection: SafeDerivConnection }>('/api/deriv/switch-account', {
      method: 'POST',
      body: JSON.stringify({ loginId }),
    });
    setState((prev) => ({
      ...prev,
      deriv: res.connection,
      requiresReauthorization: isConnReauthRequired(res.connection),
    }));
  };

  const syncDeriv = async () => {
    try {
      const res = await apiFetch<{ connection: SafeDerivConnection }>('/api/deriv/sync', { method: 'POST' });
      setState((prev) => ({
        ...prev,
        deriv: res.connection,
        requiresReauthorization: isConnReauthRequired(res.connection),
      }));
    } catch (err: unknown) {
      if (err instanceof ApiError && (err.status === 401 || err.code === 'REQUIRES_REAUTHORIZATION')) {
        setState((prev) => ({
          ...prev,
          requiresReauthorization: true,
          deriv: { ...prev.deriv, connected: false, status: 'REQUIRES_REAUTHORIZATION' },
        }));
      }
      throw err;
    }
  };

  const disconnectDeriv = async () => {
    const res = await apiFetch<{ connection: SafeDerivConnection }>('/api/deriv/connection', { method: 'DELETE' });
    setState((prev) => ({ ...prev, deriv: res.connection, requiresReauthorization: false }));
  };

  const startDerivOAuth = async (destination = '/app/connections', action: 'connect' | 'signup' = 'connect') => {
    const attribution = action === 'signup' ? getFirstTouchAttribution() : null;
    const data = await apiFetch<{ configured: boolean; authorizationUrl?: string; error?: string }>(
      '/api/deriv/oauth/start',
      {
        method: 'POST',
        body: JSON.stringify({
          destination,
          action,
          ...(attribution ? { attribution } : {}),
        }),
      }
    );
    if (!data.configured || !data.authorizationUrl) {
      throw new Error(data.error || 'Deriv OAuth is not configured on the server.');
    }

    window.location.assign(data.authorizationUrl);
  };

  const reauthorizeDeriv = async (destination = '/app/connections') => {
    await startDerivOAuth(destination, 'connect');
  };

  return (
    <AuthContext.Provider
      value={{
        ...state,
        refreshMe,
        clearOAuthRecoveryError,
        setOAuthRecoveryError,
        logout,
        switchDerivAccount,
        syncDeriv,
        reauthorizeDeriv,
        disconnectDeriv,
        startDerivOAuth,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
