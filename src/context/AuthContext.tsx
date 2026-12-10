import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type {
  PlanEntitlements,
  PlanId,
  SafeDerivConnection,
  UserPreferences,
  UserProfile,
} from '../shared/types.ts';
import { ApiError, apiFetch, setAuthTokens, setCsrfToken } from '../lib/api.ts';
import { getFirstTouchAttribution } from '../lib/attribution.ts';
import { accountBalanceSocket, type BalanceFeedStatus } from '../lib/derivSockets.ts';
import { useTheme } from './ThemeContext.tsx';

export interface TradeEligibilityState {
  enableRealTrading: boolean;
  automationForReferredUsers: boolean;
  botExecutionAllowed: boolean;
  botBlockedCode: string | null;
  botBlockedReason: string | null;
  verificationStatus: string;
  signupInitiatedOnQuantis: boolean;
  isTaggedByDeriv: boolean | null;
}

export interface AuthErrorMeta {
  message: string;
  hint?: string;
  code?: string;
  status?: number;
}

interface AuthState {
  user: UserProfile | null;
  preferences: UserPreferences | null;
  subscription: { planId: PlanId; status: string; entitlements: PlanEntitlements } | null;
  deriv: SafeDerivConnection;
  balanceFeedStatus: BalanceFeedStatus;
  balanceAsOf: string | null;
  eligibility: TradeEligibilityState | null;
  requiresReauthorization: boolean;
  loading: boolean;
  authError: string | null;
  authErrorMeta: AuthErrorMeta | null;
  oauthRecoveryError: string | null;
}

interface AuthContextValue extends AuthState {
  refreshMe: () => Promise<UserProfile | null>;
  refreshEligibility: () => Promise<void>;
  clearAuthError: () => void;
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
    balanceFeedStatus: 'Disconnected',
    balanceAsOf: null,
    eligibility: null,
    requiresReauthorization: false,
    loading: true,
    authError: null,
    authErrorMeta: null,
    oauthRecoveryError: null,
  });
  const activeAccountRef = useRef<string | undefined>(undefined);
  activeAccountRef.current = state.deriv.activeLoginId;

  const clearAuthError = useCallback(() => {
    setState((prev) => ({ ...prev, authError: null, authErrorMeta: null }));
  }, []);

  const setOAuthRecoveryError = useCallback((message: string | null) => {
    setState((prev) => ({ ...prev, oauthRecoveryError: message }));
  }, []);

  const clearOAuthRecoveryError = useCallback(() => {
    setState((prev) => ({ ...prev, oauthRecoveryError: null }));
  }, []);

  const refreshEligibility = useCallback(async () => {
    try {
      const data = await apiFetch<TradeEligibilityState>('/api/trade/eligibility');
      setState((prev) => ({ ...prev, eligibility: data }));
    } catch {
      // Ignore if unauthenticated
    }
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
        accountBalanceSocket.disconnect();
        setState((prev) => ({
          user: null,
          preferences: null,
          subscription: null,
          deriv: EMPTY_DERIV,
          balanceFeedStatus: 'Disconnected',
          balanceAsOf: null,
          eligibility: null,
          requiresReauthorization: false,
          loading: false,
          authError: null,
          authErrorMeta: null,
          oauthRecoveryError: prev.oauthRecoveryError,
        }));
        return null;
      }

      if (data.csrfToken) {
        setCsrfToken(data.csrfToken);
      }

      const derivConn = data.deriv || EMPTY_DERIV;
      const needsReauth = Boolean(data.requiresReauthorization || isConnReauthRequired(derivConn));

      setState((prev) => ({
        ...prev,
        user: data.user,
        preferences: data.preferences || null,
        subscription: data.subscription || null,
        deriv: derivConn,
        balanceAsOf: derivConn.balanceAsOf || derivConn.lastSyncedAt || prev.balanceAsOf,
        requiresReauthorization: needsReauth,
        loading: false,
        authError: null,
        authErrorMeta: null,
        oauthRecoveryError: null,
      }));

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

      void refreshEligibility();
      return data.user;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to check authentication session.';
      const meta: AuthErrorMeta =
        err instanceof ApiError
          ? { message: msg, hint: err.hint, code: err.code, status: err.status }
          : { message: msg };
      setState((prev) => ({
        user: null,
        preferences: null,
        subscription: null,
        deriv: EMPTY_DERIV,
        balanceFeedStatus: 'Disconnected',
        balanceAsOf: null,
        eligibility: null,
        requiresReauthorization: false,
        loading: false,
        authError: msg,
        authErrorMeta: meta,
        oauthRecoveryError: prev.oauthRecoveryError,
      }));
      return null;
    }
  }, [setMode, refreshEligibility]);

  useEffect(() => {
    refreshMe();
  }, [refreshMe]);

  // Live per-account OTP Balance WebSocket + periodic REST reconciliation
  useEffect(() => {
    if (!state.user || !state.deriv.connected || !state.deriv.activeLoginId) {
      accountBalanceSocket.disconnect();
      return;
    }

    const activeAccountId = state.deriv.activeLoginId;
    const unsubSocket = accountBalanceSocket.subscribe((bs) => {
      setState((prev) => {
        if (!prev.deriv.connected || bs.accountId !== prev.deriv.activeLoginId) {
          return {
            ...prev,
            balanceFeedStatus: bs.status,
          };
        }
        const updatedAccounts =
          bs.balance !== null
            ? prev.deriv.accounts.map((a) =>
                a.loginId === bs.accountId
                  ? { ...a, balance: bs.balance, ...(bs.currency ? { currency: bs.currency } : {}) }
                  : a
              )
            : prev.deriv.accounts;
        return {
          ...prev,
          balanceFeedStatus: bs.status,
          balanceAsOf: bs.balanceAsOf || prev.balanceAsOf,
          deriv: {
            ...prev.deriv,
            balance: bs.balance !== null ? bs.balance : prev.deriv.balance,
            currency: bs.currency || prev.deriv.currency,
            balanceAsOf: bs.balanceAsOf || prev.deriv.balanceAsOf,
            accounts: updatedAccounts,
          },
        };
      });
    });

    void accountBalanceSocket.connectAccount(activeAccountId);

    let active = true;
    const pollRestBalance = async () => {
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
        if (!active || res.activeLoginId !== activeAccountRef.current) return;
        setState((prev) => {
          if (!prev.deriv.connected) return prev;
          return {
            ...prev,
            requiresReauthorization: false,
            balanceAsOf: res.lastSyncedAt ?? prev.balanceAsOf,
            deriv: {
              ...prev.deriv,
              balance: res.balance !== undefined ? res.balance : prev.deriv.balance,
              currency: res.currency !== undefined ? res.currency : prev.deriv.currency,
              activeLoginId: res.activeLoginId ?? prev.deriv.activeLoginId,
              accountType: res.accountType !== undefined ? res.accountType : prev.deriv.accountType,
              accounts: Array.isArray(res.accounts) && res.accounts.length > 0 ? res.accounts : prev.deriv.accounts,
              lastSyncedAt: res.lastSyncedAt ?? prev.deriv.lastSyncedAt,
              balanceAsOf: res.lastSyncedAt ?? prev.deriv.balanceAsOf,
            },
          };
        });
      } catch (err: unknown) {
        if (!active) return;
        if (err instanceof ApiError && (err.status === 401 || err.code === 'REQUIRES_REAUTHORIZATION')) {
          accountBalanceSocket.disconnect();
          setState((prev) => ({
            ...prev,
            requiresReauthorization: true,
            balanceFeedStatus: 'Disconnected',
            deriv: {
              ...prev.deriv,
              connected: false,
              status: 'REQUIRES_REAUTHORIZATION',
            },
          }));
        }
      }
    };

    const restTimer = setInterval(() => {
      void pollRestBalance();
    }, 45_000);

    return () => {
      active = false;
      clearInterval(restTimer);
      unsubSocket();
    };
  }, [state.user?.id, state.deriv.connected, state.deriv.activeLoginId]);

  const logout = async () => {
    accountBalanceSocket.disconnect();
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } finally {
      setAuthTokens(null, null);
      setState({
        user: null,
        preferences: null,
        subscription: null,
        deriv: EMPTY_DERIV,
        balanceFeedStatus: 'Disconnected',
        balanceAsOf: null,
        eligibility: null,
        requiresReauthorization: false,
        loading: false,
        authError: null,
        authErrorMeta: null,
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
      balanceAsOf: res.connection.balanceAsOf || res.connection.lastSyncedAt || null,
      requiresReauthorization: isConnReauthRequired(res.connection),
    }));
    if (res.connection.connected && res.connection.activeLoginId) {
      void accountBalanceSocket.connectAccount(res.connection.activeLoginId);
    }
  };

  const syncDeriv = async () => {
    try {
      const res = await apiFetch<{ connection: SafeDerivConnection }>('/api/deriv/sync', { method: 'POST' });
      setState((prev) => ({
        ...prev,
        deriv: res.connection,
        balanceAsOf: res.connection.balanceAsOf || res.connection.lastSyncedAt || null,
        requiresReauthorization: isConnReauthRequired(res.connection),
      }));
    } catch (err: unknown) {
      if (err instanceof ApiError && (err.status === 401 || err.code === 'REQUIRES_REAUTHORIZATION')) {
        accountBalanceSocket.disconnect();
        setState((prev) => ({
          ...prev,
          requiresReauthorization: true,
          balanceFeedStatus: 'Disconnected',
          deriv: { ...prev.deriv, connected: false, status: 'REQUIRES_REAUTHORIZATION' },
        }));
      }
      throw err;
    }
  };

  const disconnectDeriv = async () => {
    accountBalanceSocket.disconnect();
    const res = await apiFetch<{ connection: SafeDerivConnection }>('/api/deriv/connection', { method: 'DELETE' });
    setState((prev) => ({
      ...prev,
      deriv: res.connection,
      balanceFeedStatus: 'Disconnected',
      balanceAsOf: null,
      requiresReauthorization: false,
    }));
  };

  const startDerivOAuth = async (destination = '/app/connections', action: 'connect' | 'signup' = 'connect') => {
    try {
      setState((prev) => ({ ...prev, authError: null, authErrorMeta: null }));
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
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Authentication failed. Please try again.';
      const meta: AuthErrorMeta =
        err instanceof ApiError
          ? { message, hint: err.hint, code: err.code, status: err.status }
          : { message };
      setState((prev) => ({ ...prev, authError: message, authErrorMeta: meta }));
      throw err instanceof Error ? err : new Error(message);
    }
  };

  const reauthorizeDeriv = async (destination = '/app/connections') => {
    await startDerivOAuth(destination, 'connect');
  };

  return (
    <AuthContext.Provider
      value={{
        ...state,
        refreshMe,
        refreshEligibility,
        clearAuthError,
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
