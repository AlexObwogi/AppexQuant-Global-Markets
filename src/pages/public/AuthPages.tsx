import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, ArrowRight, RefreshCw } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { sanitizeNextPath } from '../../lib/attribution.ts';
import { BrandMark } from '../../components/BrandMark.tsx';
import { PrimaryButton, Surface } from '../../components/ui/Primitives.tsx';

const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  OAUTH_STATE_INVALID:
    'Your sign-in session expired or could not be matched. Please start a fresh Deriv login.',
  OAUTH_BIND_MISMATCH:
    'Browser verification failed for this OAuth callback. Please retry from the same browser tab.',
  OAUTH_REPLAYED:
    'This Deriv authorization callback was already used. Start a new login to continue.',
  OAUTH_EXPIRED:
    'The authorization window expired before completing sign-in. Please retry.',
  MISSING_PARAMS:
    'Deriv redirected back without an authorization code or state parameter.',
  USERINFO_MISMATCH:
    'The authorized Deriv user identity did not match your existing QUANTIS workspace owner.',
  ACCOUNT_SUSPENDED:
    'This QUANTIS workspace account has been suspended by an administrator.',
  ACCESS_DENIED:
    'You cancelled or declined authorization on Deriv.',
  access_denied:
    'You cancelled or declined authorization on Deriv.',
  OAUTH_CALLBACK_FAILED:
    'Deriv authorization could not be completed. Please retry signing in with Deriv.',
};

export function LoginPage() {
  const { user, authError, clearAuthError, startDerivOAuth } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const nextPath = sanitizeNextPath(params.get('next') || params.get('redirect'), '/app');

  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (user) {
      navigate(nextPath, { replace: true });
    }
  }, [user, navigate, nextPath]);

  const handleDerivOAuth = (action: 'connect' | 'signup') => {
    setError('');
    clearAuthError();
    setBusy(true);
    startDerivOAuth(nextPath, action).catch((err: unknown) => {
      setError(err instanceof Error ? err.message : 'Authentication failed. Unable to start Deriv OAuth.');
      setBusy(false);
    });
  };

  const visibleError = error || authError || '';

  return (
    <div className="min-h-[80vh] flex items-center justify-center px-4 py-12">
      <Surface className="w-full max-w-md p-6 sm:p-8">
        <BrandMark />
        <h1 className="mt-5 text-2xl font-bold">Log in to QUANTIS</h1>
        <p className="mt-1 text-sm text-[#6B7280] dark:text-[#9CA3AF]">
          Access live digit analytics, markets, wallets, and quantitative risk controls.
        </p>

        {visibleError && (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 p-3 text-xs text-[#EF4444] break-words"
          >
            {visibleError}
          </div>
        )}

        <div className="mt-6 space-y-4">
          <PrimaryButton
            type="button"
            disabled={busy}
            onClick={() => handleDerivOAuth('connect')}
            className="w-full min-h-[44px] py-2.5"
          >
            {busy ? 'Redirecting...' : 'Log in'}
          </PrimaryButton>
          <p className="text-center text-sm text-[#6B7280] dark:text-[#9CA3AF]">
            New here?{' '}
            <Link
              to={nextPath !== '/app' ? `/register?next=${encodeURIComponent(nextPath)}` : '/register'}
              className="font-semibold text-[#00B894] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00B894] focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#12161C] rounded px-1 py-1 inline-flex items-center min-h-[44px]"
            >
              Sign up
            </Link>
          </p>
        </div>

        <p className="mt-5 text-center text-[11px] text-[#6B7280] dark:text-[#9CA3AF] leading-relaxed">
          Trading accounts and execution are provided by Deriv via OAuth 2.0 PKCE. Derivatives trading carries substantial risk of loss.
        </p>
      </Surface>
    </div>
  );
}

export function RegisterPage() {
  const { user, authError, clearAuthError, startDerivOAuth } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const nextPath = sanitizeNextPath(params.get('next') || params.get('redirect'), '/app');

  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (user) {
      navigate(nextPath, { replace: true });
    }
  }, [user, navigate, nextPath]);

  const handleDerivOAuth = (action: 'connect' | 'signup') => {
    setError('');
    clearAuthError();
    setBusy(true);
    startDerivOAuth(nextPath, action).catch((err: unknown) => {
      setError(err instanceof Error ? err.message : 'Authentication failed. Unable to start registration.');
      setBusy(false);
    });
  };

  const visibleError = error || authError || '';

  return (
    <div className="min-h-[80vh] flex items-center justify-center px-4 py-12">
      <Surface className="w-full max-w-md p-6 sm:p-8">
        <BrandMark />
        <h1 className="mt-5 text-2xl font-bold">Sign up for QUANTIS</h1>
        <p className="mt-1 text-sm text-[#6B7280] dark:text-[#9CA3AF]">
          Create your trading workspace for real-time digit analytics, options execution, and risk governance.
        </p>

        {visibleError && (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 p-3 text-xs text-[#EF4444] break-words"
          >
            {visibleError}
          </div>
        )}

        <div className="mt-6 space-y-4">
          <PrimaryButton
            type="button"
            disabled={busy}
            onClick={() => handleDerivOAuth('signup')}
            className="w-full min-h-[44px] py-2.5"
          >
            {busy ? 'Redirecting...' : 'Sign up'}
          </PrimaryButton>
          <p className="text-center text-sm text-[#6B7280] dark:text-[#9CA3AF]">
            Already have an account?{' '}
            <Link
              to={nextPath !== '/app' ? `/login?next=${encodeURIComponent(nextPath)}` : '/login'}
              className="font-semibold text-[#00B894] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00B894] focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#12161C] rounded px-1 py-1 inline-flex items-center min-h-[44px]"
            >
              Log in
            </Link>
          </p>
        </div>

        <p className="mt-5 text-center text-[11px] text-[#6B7280] dark:text-[#9CA3AF] leading-relaxed">
          Trading accounts are provided by Deriv via OAuth 2.0 PKCE. Derivatives trading carries substantial risk of loss.
        </p>
      </Surface>
    </div>
  );
}

export function AuthErrorPage() {
  const [params] = useSearchParams();
  const { user, startDerivOAuth } = useAuth();
  const [retrying, setRetrying] = useState(false);
  const [retryErr, setRetryErr] = useState('');

  const code = params.get('code') || 'OAUTH_CALLBACK_FAILED';
  const cid = params.get('cid');
  const explicitMsg = params.get('message');
  const message =
    explicitMsg ||
    OAUTH_ERROR_MESSAGES[code] ||
    'Authorization was cancelled or could not be verified. Your QUANTIS account remains safe.';
  const nextPath = sanitizeNextPath(params.get('next'), user ? '/app/connections' : '/app');

  const handleRetry = () => {
    setRetryErr('');
    setRetrying(true);
    startDerivOAuth(nextPath, 'connect').catch((err: unknown) => {
      setRetryErr(err instanceof Error ? err.message : 'Unable to start sign-in.');
      setRetrying(false);
    });
  };

  return (
    <div className="min-h-[75vh] flex items-center justify-center px-4 py-12">
      <Surface className="w-full max-w-lg p-6 sm:p-8 space-y-4">
        <div className="flex items-center gap-2.5 text-[#EF4444]">
          <AlertTriangle className="w-5 h-5 shrink-0" />
          <h1 className="text-xl font-bold text-[#111827] dark:text-[#F5F7FA]">
            Authorization Incomplete
          </h1>
        </div>
        <p className="text-sm text-[#6B7280] dark:text-[#9CA3AF] leading-relaxed">{message}</p>
        <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] px-3 py-2 text-xs font-mono text-[#6B7280] space-y-1">
          <div>Error Code: {code}</div>
          {cid && <div>Diagnostic Reference: {cid}</div>}
        </div>
        {retryErr && (
          <div className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 p-3 text-xs text-[#EF4444]">
            {retryErr}
          </div>
        )}
        <div className="flex flex-wrap gap-3 pt-2">
          <PrimaryButton type="button" onClick={handleRetry} disabled={retrying}>
            <RefreshCw className={`w-4 h-4 ${retrying ? 'animate-spin' : ''}`} />
            {retrying ? 'Redirecting...' : 'Log in'}
          </PrimaryButton>
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5E7EB] dark:border-[#222834] px-4 py-2 text-sm font-medium"
          >
            Back to Home
            <ArrowRight className="w-4 h-4" />
          </Link>
        </div>
      </Surface>
    </div>
  );
}

export function AuthCallbackPage() {
  const { refreshMe } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    let active = true;
    refreshMe()
      .then((loadedUser) => {
        if (!active) return;
        navigate(loadedUser ? '/app/connections' : '/login', { replace: true });
      })
      .catch(() => {
        if (!active) return;
        navigate('/login', { replace: true });
      });
    return () => {
      active = false;
    };
  }, [refreshMe, navigate]);

  return (
    <div className="min-h-[70vh] flex items-center justify-center px-4">
      <Surface className="max-w-md w-full p-6 text-center space-y-2">
        <h1 className="text-lg font-semibold">Completing Authorization</h1>
        <p className="text-xs text-[#6B7280] dark:text-[#9CA3AF]">
          Verifying your workspace session and redirecting back to QUANTIS...
        </p>
      </Surface>
    </div>
  );
}
