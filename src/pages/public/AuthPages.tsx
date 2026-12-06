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
  const { user, startDerivOAuth } = useAuth();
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
    setBusy(true);
    startDerivOAuth(nextPath, action).catch((err: unknown) => {
      setError(err instanceof Error ? err.message : 'Unable to start Deriv OAuth.');
      setBusy(false);
    });
  };

  return (
    <div className="min-h-[80vh] flex items-center justify-center px-4 py-12">
      <Surface className="w-full max-w-md p-6 sm:p-8">
        <BrandMark />
        <h1 className="mt-5 text-2xl font-bold">Sign in with Deriv</h1>
        <p className="mt-1 text-sm text-[#6B7280] dark:text-[#9CA3AF]">
          Authenticate directly with your Deriv account via OAuth 2.0 PKCE to access live markets, wallets, balances, and automated bots.
        </p>

        {error && (
          <div className="mt-4 rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 p-3 text-xs text-[#EF4444]">
            {error}
          </div>
        )}

        <div className="mt-6 space-y-2.5">
          <PrimaryButton
            type="button"
            disabled={busy}
            onClick={() => handleDerivOAuth('connect')}
            className="w-full py-2.5"
          >
            {busy ? 'Redirecting to Deriv...' : 'Continue with Deriv'}
          </PrimaryButton>
          <button
            type="button"
            disabled={busy}
            onClick={() => handleDerivOAuth('signup')}
            className="w-full rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] hover:border-[#00B894] px-4 py-2.5 text-sm font-semibold text-[#111827] dark:text-[#F5F7FA] transition-colors cursor-pointer disabled:opacity-50"
          >
            Create a New Deriv Account
          </button>
        </div>

        <p className="mt-6 text-center text-xs text-[#6B7280] dark:text-[#9CA3AF]">
          New to QUANTIS?{' '}
          <Link
            to={nextPath !== '/app' ? `/register?next=${encodeURIComponent(nextPath)}` : '/register'}
            className="font-semibold text-[#00B894] hover:underline"
          >
            Create a Deriv account
          </Link>
        </p>
      </Surface>
    </div>
  );
}

export function RegisterPage() {
  const { user, startDerivOAuth } = useAuth();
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
    setBusy(true);
    startDerivOAuth(nextPath, action).catch((err: unknown) => {
      setError(err instanceof Error ? err.message : 'Unable to start Deriv registration.');
      setBusy(false);
    });
  };

  return (
    <div className="min-h-[80vh] flex items-center justify-center px-4 py-12">
      <Surface className="w-full max-w-md p-6 sm:p-8">
        <BrandMark />
        <h1 className="mt-5 text-2xl font-bold">Get started on QUANTIS</h1>
        <p className="mt-1 text-sm text-[#6B7280] dark:text-[#9CA3AF]">
          Register a new Deriv trading account or sign in with your existing Deriv account via OAuth 2.0 PKCE.
        </p>

        {error && (
          <div className="mt-4 rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 p-3 text-xs text-[#EF4444]">
            {error}
          </div>
        )}

        <div className="mt-6 space-y-2.5">
          <PrimaryButton
            type="button"
            disabled={busy}
            onClick={() => handleDerivOAuth('signup')}
            className="w-full py-2.5"
          >
            {busy ? 'Redirecting to Deriv...' : 'Create Deriv Account'}
          </PrimaryButton>
          <button
            type="button"
            disabled={busy}
            onClick={() => handleDerivOAuth('connect')}
            className="w-full rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] hover:border-[#00B894] px-4 py-2.5 text-sm font-semibold text-[#111827] dark:text-[#F5F7FA] transition-colors cursor-pointer disabled:opacity-50"
          >
            Sign in with Existing Deriv Account
          </button>
        </div>

        <p className="mt-6 text-center text-xs text-[#6B7280] dark:text-[#9CA3AF]">
          Already have a Deriv account?{' '}
          <Link
            to={nextPath !== '/app' ? `/login?next=${encodeURIComponent(nextPath)}` : '/login'}
            className="font-semibold text-[#00B894] hover:underline"
          >
            Sign in with Deriv
          </Link>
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
      setRetryErr(err instanceof Error ? err.message : 'Unable to start Deriv sign-in.');
      setRetrying(false);
    });
  };

  return (
    <div className="min-h-[75vh] flex items-center justify-center px-4 py-12">
      <Surface className="w-full max-w-lg p-6 sm:p-8 space-y-4">
        <div className="flex items-center gap-2.5 text-[#EF4444]">
          <AlertTriangle className="w-5 h-5 shrink-0" />
          <h1 className="text-xl font-bold text-[#111827] dark:text-[#F5F7FA]">
            Deriv Authorization Incomplete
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
            {retrying ? 'Redirecting to Deriv...' : 'Retry Sign In with Deriv'}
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
