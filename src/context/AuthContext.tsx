import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type {
  PlanEntitlements,
  PlanId,
  SafeDerivConnection,
  UserPreferences,
  UserProfile,
} from '../shared/types.ts';
import { apiFetch, setAuthTokens } from '../lib/api.ts';
import { getFirstTouchAttribution } from '../lib/attribution.ts';
import { useTheme } from './ThemeContext.tsx';

interface AuthState {
  user: UserProfile | null;
  preferences: UserPreferences | null;
  subscription: { planId: PlanId; status: string; entitlements: PlanEntitlements } | null;
  deriv: SafeDerivConnection;
  loading: boolean;
}

interface AuthContextValue extends AuthState {
  refreshMe: () => Promise<UserProfile | null>;
  login: (email: string, password: string, mfaCode?: string) => Promise<{ requiresMfa?: boolean }>;
  register: (payload: { email: string; password: string; fullName: string; country?: string }) => Promise<{ verificationToken?: string }>;
  logout: () => Promise<void>;
  switchDerivAccount: (loginId: string) => Promise<void>;
  syncDeriv: () => Promise<void>;
  refreshDerivToken: () => Promise<boolean>;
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
  });

  const refreshMe = useCallback(async (): Promise<UserProfile | null> => {
    try {
      const data = await apiFetch<{
        authenticated?: boolean;
        user: UserProfile | null;
        preferences?: UserPreferences;
        subscription?: { planId: PlanId; status: string; entitlements: PlanEntitlements };
        deriv?: SafeDerivConnection;
      }>('/api/auth/session');
      if (!data.authenticated || !data.user) {
        setState({
          user: null,
          preferences: null,
          subscription: null,
          deriv: EMPTY_DERIV,
          loading: false,
        });
        return null;
      }
      setState({
        user: data.user,
        preferences: data.preferences || null,
        subscription: data.subscription || null,
        deriv: data.deriv || EMPTY_DERIV,
        loading: false,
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
      setState({
        user: null,
        preferences: null,
        subscription: null,
        deriv: EMPTY_DERIV,
        loading: false,
      });
      return null;
    }
  }, [setMode]);

  useEffect(() => {
    refreshMe();
  }, [refreshMe]);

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

  const refreshDerivToken = async (): Promise<boolean> => {
    const res = await apiFetch<{ refreshed: boolean; connection: SafeDerivConnection }>('/api/deriv/refresh', {
      method: 'POST',
    });
    setState((prev) => ({ ...prev, deriv: res.connection }));
    return res.refreshed;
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
          refreshMe().then(() => resolve()).catch(reject);
        } else if (msg?.type === 'OAUTH_AUTH_ERROR') {
          cleanup();
          refreshMe().catch(() => {});
          reject(new Error(msg.message || 'Deriv authorization was not completed.'));
        }
      };

      const pollTimer = setInterval(() => {
        if (popup?.closed) {
          cleanup();
          refreshMe().then(() => resolve()).catch(() => resolve());
        }
      }, 600);

      window.addEventListener('message', onMessage);
    });
  };

  return (
    <AuthContext.Provider
      value={{
        ...state,
        refreshMe,
        login,
        register,
        logout,
        switchDerivAccount,
        syncDeriv,
        refreshDerivToken,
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
