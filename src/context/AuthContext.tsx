import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type {
  PlanEntitlements,
  PlanId,
  SafeDerivConnection,
  UserPreferences,
  UserProfile,
} from '../shared/types.ts';
import { apiFetch, setAuthTokens, setCsrfToken } from '../lib/api.ts';
import { getFirstTouchAttribution } from '../lib/attribution.ts';
import { useTheme } from './ThemeContext.tsx';

interface AuthState {
  user: UserProfile | null;
  preferences: UserPreferences | null;
  subscription: { planId: PlanId; status: string; entitlements: PlanEntitlements } | null;
  deriv: SafeDerivConnection;
  loading: boolean;
  oauthRecoveryError: string | null;
}

interface AuthContextValue extends AuthState {
  refreshMe: () => Promise<UserProfile | null>;
  clearOAuthRecoveryError: () => void;
  setOAuthRecoveryError: (message: string | null) => void;
  login: (email: string, password: string, mfaCode?: string) => Promise<{ requiresMfa?: boolean }>;
  register: (payload: { email: string; password: string; fullName: string; country?: string }) => Promise<{ verificationToken?: string }>;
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

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const { setMode } = useTheme();
  const [state, setState] = useState<AuthState>({
    user: null,
    preferences: null,
    subscription: null,
    deriv: EMPTY_DERIV,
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
      }>('/api/auth/session');
      if (!data.authenticated || !data.user) {
        setCsrfToken(null);
        setState((prev) => ({
          user: null,
          preferences: null,
          subscription: null,
          deriv: EMPTY_DERIV,
          loading: false,
          oauthRecoveryError: prev.oauthRecoveryError,
        }));
        return null;
      }
      if (data.csrfToken) {
        setCsrfToken(data.csrfToken);
      }
      setState((prev) => ({
        user: data.user,
        preferences: data.preferences || null,
        subscription: data.subscription || null,
        deriv: data.deriv || EMPTY_DERIV,
        loading: false,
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
      return data.user;
    } catch {
      setState((prev) => ({
        user: null,
        preferences: null,
        subscription: null,
        deriv: EMPTY_DERIV,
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
          balance?: number;
          currency?: string;
          activeLoginId?: string;
          accountType?: 'demo' | 'real';
          accounts?: SafeDerivConnection['accounts'];
          lastSyncedAt?: string;
        }>('/api/deriv/balance');
        if (!active) return;
        setState((prev) => {
          if (!prev.deriv.connected) return prev;
          return {
            ...prev,
            deriv: {
              ...prev.deriv,
              balance: res.balance ?? prev.deriv.balance,
              currency: res.currency ?? prev.deriv.currency,
              activeLoginId: res.activeLoginId ?? prev.deriv.activeLoginId,
              accountType: res.accountType ?? prev.deriv.accountType,
              accounts: Array.isArray(res.accounts) && res.accounts.length > 0 ? res.accounts : prev.deriv.accounts,
              lastSyncedAt: res.lastSyncedAt ?? prev.deriv.lastSyncedAt,
            },
          };
        });
      } catch {
        // Ignore transient polling failures
      }
    };

    const startPolling = () => {
      if (timer) return;
      timer = setInterval(() => {
        void pollBalance();
      }, 8_000);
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

  const login = async (email: string, password: string, mfaCode?: string) => {
    const res = await apiFetch<{
      requiresMfa?: boolean;
      user?: UserProfile;
      accessToken?: string;
      csrfToken?: string;
    }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password, mfaCode }),
    });

    if (res.requiresMfa) {
      return { requiresMfa: true };
    }

    if (res.accessToken) {
      setAuthTokens(res.accessToken, res.csrfToken);
    }
    await refreshMe();
    return {};
  };

  const register = async (payload: { email: string; password: string; fullName: string; country?: string }) => {
    const attribution = getFirstTouchAttribution();
    const res = await apiFetch<{
      user: UserProfile;
      accessToken: string;
      csrfToken: string;
      verificationToken?: string;
    }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        ...(attribution ? { attribution } : {}),
      }),
    });
    setAuthTokens(res.accessToken, res.csrfToken);
    await refreshMe();
    return { verificationToken: res.verificationToken };
  };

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
    setState((prev) => ({ ...prev, deriv: res.connection }));
  };

  const syncDeriv = async () => {
    const res = await apiFetch<{ connection: SafeDerivConnection }>('/api/deriv/sync', { method: 'POST' });
    setState((prev) => ({ ...prev, deriv: res.connection }));
  };

  const disconnectDeriv = async () => {
    const res = await apiFetch<{ connection: SafeDerivConnection }>('/api/deriv/connection', { method: 'DELETE' });
    setState((prev) => ({ ...prev, deriv: res.connection }));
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

    let popup: Window | null = null;
    try {
      popup = window.open(
        data.authorizationUrl,
        'quantis_deriv_oauth',
        'width=520,height=720,menubar=no,toolbar=no,location=yes,status=no'
      );
    } catch {
      popup = null;
    }

    if (!popup || popup.closed) {
      window.location.href = data.authorizationUrl;
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        window.removeEventListener('message', onMessage);
        clearInterval(pollTimer);
      };

      const onMessage = (event: MessageEvent) => {
        if (event.origin && event.origin !== window.location.origin) return;
        const msg = event.data as { type?: string; message?: string };
        if (msg?.type === 'OAUTH_AUTH_SUCCESS') {
          cleanup();
          refreshMe()
            .then((restoredUser) => {
              if (!restoredUser) {
                const errMsg = 'Deriv authorization succeeded, but session restoration failed. Retry session sync or reconnect Deriv.';
                setOAuthRecoveryError(errMsg);
                reject(new Error(errMsg));
                return;
              }
              resolve();
            })
            .catch(reject);
        } else if (msg?.type === 'OAUTH_AUTH_ERROR') {
          cleanup();
          refreshMe().catch(() => {});
          reject(new Error(msg.message || 'Deriv authorization was not completed.'));
        }
      };

      const pollTimer = setInterval(() => {
        if (popup?.closed) {
          cleanup();
          refreshMe()
            .then((restoredUser) => {
              if (!restoredUser) {
                const errMsg = 'OAuth window closed before session restoration completed. Retry session sync or reconnect Deriv.';
                setOAuthRecoveryError(errMsg);
                reject(new Error(errMsg));
                return;
              }
              resolve();
            })
            .catch(reject);
        }
      }, 600);

      window.addEventListener('message', onMessage);
    });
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
        login,
        register,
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
