import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, ArrowRight } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { apiFetch } from '../../lib/api.ts';
import { sanitizeNextPath } from '../../lib/attribution.ts';
import { BrandMark } from '../../components/BrandMark.tsx';
import { FieldInput, PrimaryButton, Surface } from '../../components/ui/Primitives.tsx';

export function LoginPage() {
  const { login, user, startDerivOAuth } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const nextPath = sanitizeNextPath(params.get('next') || params.get('redirect'), '/app');

  const [showWorkspaceLogin, setShowWorkspaceLogin] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [needsMfa, setNeedsMfa] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (user) {
      navigate(nextPath, { replace: true });
    }
  }, [user, navigate, nextPath]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await login(email, password, needsMfa ? mfaCode : undefined);
      if (res.requiresMfa) {
        setNeedsMfa(true);
        setBusy(false);
        return;
      }
      navigate(nextPath, { replace: true });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
      setBusy(false);
    }
  };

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
        <h1 className="mt-5 text-2xl font-bold">Sign in to QUANTIS</h1>
        <p className="mt-1 text-sm text-[#6B7280] dark:text-[#9CA3AF]">
          Authenticate directly with your Deriv account via OAuth 2.0 PKCE to access live trading, balances, and bots.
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
            {busy ? 'Redirecting to Deriv...' : 'Continue with Deriv OAuth'}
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

        <div className="mt-5">
          <div className="relative flex py-2 items-center">
            <div className="flex-grow border-t border-[#E5E7EB] dark:border-[#222834]" />
            <button
              type="button"
              onClick={() => setShowWorkspaceLogin((v) => !v)}
              className="shrink mx-3 text-[11px] uppercase tracking-wider text-[#6B7280] hover:text-[#00B894] cursor-pointer"
            >
              {showWorkspaceLogin ? 'Hide workspace email sign-in' : 'Workspace / Admin email sign-in'}
            </button>
            <div className="flex-grow border-t border-[#E5E7EB] dark:border-[#222834]" />
          </div>

          {showWorkspaceLogin && (
            <form onSubmit={handleSubmit} className="mt-3 space-y-4">
              <div>
                <label htmlFor="login-email" className="block text-xs font-medium mb-1.5">Email Address</label>
                <FieldInput
                  id="login-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="trader@example.com"
                  required
                  autoComplete="email"
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="login-password" className="text-xs font-medium">Password</label>
                  <Link to="/forgot-password" className="text-xs text-[#00B894] hover:underline">
                    Forgot password?
                  </Link>
                </div>
                <FieldInput
                  id="login-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                />
              </div>

              {needsMfa && (
                <div>
                  <label htmlFor="login-mfa-code" className="block text-xs font-medium mb-1.5">Authenticator 6-Digit Code</label>
                  <FieldInput
                    id="login-mfa-code"
                    type="text"
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value)}
                    placeholder="123456"
                    required
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] hover:border-[#00B894] px-4 py-2.5 text-sm font-semibold text-[#111827] dark:text-[#F5F7FA] transition-colors cursor-pointer disabled:opacity-50"
              >
                {busy ? 'Authenticating...' : needsMfa ? 'Verify & Sign In' : 'Sign In with Email'}
              </button>
            </form>
          )}
        </div>

        <p className="mt-6 text-center text-xs text-[#6B7280] dark:text-[#9CA3AF]">
          New to QUANTIS?{' '}
          <Link
            to={nextPath !== '/app' ? `/register?next=${encodeURIComponent(nextPath)}` : '/register'}
            className="font-semibold text-[#00B894] hover:underline"
          >
            Create an account
          </Link>
        </p>
      </Surface>
    </div>
  );
}

export function RegisterPage() {
  const { register, user, startDerivOAuth } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const nextPath = sanitizeNextPath(params.get('next') || params.get('redirect'), '/app');

  const [showEmailSignup, setShowEmailSignup] = useState(false);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [country, setCountry] = useState('KE');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (user) {
      navigate(nextPath, { replace: true });
    }
  }, [user, navigate, nextPath]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await register({ fullName, email, password, country });
      navigate(nextPath, { replace: true });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Registration failed.');
      setBusy(false);
    }
  };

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
          Create a new Deriv trading account or connect an existing Deriv account to enter your QUANTIS workspace.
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
            {busy ? 'Opening Deriv...' : 'Create Deriv Account'}
          </PrimaryButton>
          <button
            type="button"
            disabled={busy}
            onClick={() => handleDerivOAuth('connect')}
            className="w-full rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] hover:border-[#00B894] px-4 py-2.5 text-sm font-semibold text-[#111827] dark:text-[#F5F7FA] transition-colors cursor-pointer disabled:opacity-50"
          >
            Connect Existing Deriv Account
          </button>
        </div>

        <div className="mt-5">
          <div className="relative flex py-2 items-center">
            <div className="flex-grow border-t border-[#E5E7EB] dark:border-[#222834]" />
            <button
              type="button"
              onClick={() => setShowEmailSignup((v) => !v)}
              className="shrink mx-3 text-[11px] uppercase tracking-wider text-[#6B7280] hover:text-[#00B894] cursor-pointer"
            >
              {showEmailSignup ? 'Hide workspace email signup' : 'Workspace email signup'}
            </button>
            <div className="flex-grow border-t border-[#E5E7EB] dark:border-[#222834]" />
          </div>

          {showEmailSignup && (
            <form onSubmit={handleSubmit} className="mt-3 space-y-4">
              <div>
                <label className="block text-xs font-medium mb-1.5">Full Name</label>
                <FieldInput
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Alex Mercer"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1.5">Email Address</label>
                <FieldInput
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="trader@example.com"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1.5">Country</label>
                <select
                  value={country}
                  onChange={(e) => setCountry(e.target.value)}
                  className="w-full rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-white dark:bg-[#0B0E11] px-3 py-2 text-sm"
                >
                  <option value="KE">Kenya (KE)</option>
                  <option value="ZA">South Africa (ZA)</option>
                  <option value="NG">Nigeria (NG)</option>
                  <option value="GB">United Kingdom (GB)</option>
                  <option value="EU">European Union (EU)</option>
                  <option value="AE">United Arab Emirates (AE)</option>
                  <option value="GLOBAL">Other / Global</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1.5">Password (8+ chars, letters & numbers)</label>
                <FieldInput
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={8}
                />
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] hover:border-[#00B894] px-4 py-2.5 text-sm font-semibold text-[#111827] dark:text-[#F5F7FA] transition-colors cursor-pointer disabled:opacity-50"
              >
                {busy ? 'Creating Account...' : 'Create Workspace Account'}
              </button>
            </form>
          )}
        </div>

        <p className="mt-6 text-center text-xs text-[#6B7280] dark:text-[#9CA3AF]">
          Already registered?{' '}
          <Link
            to={nextPath !== '/app' ? `/login?next=${encodeURIComponent(nextPath)}` : '/login'}
            className="font-semibold text-[#00B894] hover:underline"
          >
            Sign in
          </Link>
        </p>
      </Surface>
    </div>
  );
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [resetToken, setResetToken] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await apiFetch<{ message: string; resetToken?: string }>('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
    setMessage(res.message);
    if (res.resetToken) setResetToken(res.resetToken);
  };

  return (
    <div className="min-h-[75vh] flex items-center justify-center px-4 py-12">
      <Surface className="w-full max-w-md p-6 sm:p-8">
        <h1 className="text-xl font-bold">Reset your password</h1>
        <form onSubmit={submit} className="mt-5 space-y-4">
          <FieldInput
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Registered email"
            required
          />
          <PrimaryButton type="submit" className="w-full">Send Reset Instructions</PrimaryButton>
        </form>
        {message && <p className="mt-4 text-xs text-[#00B894]">{message}</p>}
        {resetToken && (
          <Link
            to={`/reset-password?token=${encodeURIComponent(resetToken)}`}
            className="mt-2 inline-block text-xs underline text-[#00B894]"
          >
            Continue to password reset
          </Link>
        )}
      </Surface>
    </div>
  );
}

export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [token, setToken] = useState(params.get('token') || '');
  const [newPassword, setNewPassword] = useState('');
  const [status, setStatus] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token, newPassword }),
      });
      navigate('/login');
    } catch (err: unknown) {
      setStatus(err instanceof Error ? err.message : 'Unable to reset password.');
    }
  };

  return (
    <div className="min-h-[75vh] flex items-center justify-center px-4 py-12">
      <Surface className="w-full max-w-md p-6 sm:p-8">
        <h1 className="text-xl font-bold">Set New Password</h1>
        <form onSubmit={submit} className="mt-5 space-y-4">
          <FieldInput value={token} onChange={(e) => setToken(e.target.value)} placeholder="Reset token" required />
          <FieldInput
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="New password"
            required
          />
          {status && <p className="text-xs text-[#EF4444]">{status}</p>}
          <PrimaryButton type="submit" className="w-full">Update Password</PrimaryButton>
        </form>
      </Surface>
    </div>
  );
}

export function VerifyEmailPage() {
  const [params] = useSearchParams();
  const [token, setToken] = useState(params.get('token') || '');
  const [msg, setMsg] = useState('');

  const verify = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/auth/verify-email', { method: 'POST', body: JSON.stringify({ token }) });
      setMsg('Email verified successfully.');
    } catch (err: unknown) {
      setMsg(err instanceof Error ? err.message : 'Verification failed.');
    }
  };

  return (
    <div className="min-h-[75vh] flex items-center justify-center px-4 py-12">
      <Surface className="w-full max-w-md p-6 sm:p-8">
        <h1 className="text-xl font-bold">Verify Email Address</h1>
        <form onSubmit={verify} className="mt-4 space-y-3">
          <FieldInput value={token} onChange={(e) => setToken(e.target.value)} placeholder="Verification token" required />
          <PrimaryButton type="submit" className="w-full">Verify Email</PrimaryButton>
        </form>
        {msg && <p className="mt-3 text-xs text-[#00B894]">{msg}</p>}
      </Surface>
    </div>
  );
}

export function AuthErrorPage() {
  const [params] = useSearchParams();
  const { user } = useAuth();
  const message =
    params.get('message') ||
    'Authorization was cancelled or could not be verified. Your QUANTIS account remains safe.';
  const cid = params.get('cid');
  const nextPath = sanitizeNextPath(params.get('next'), user ? '/app/connections' : '/login');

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
        {cid && (
          <div className="rounded-lg border border-[#E5E7EB] dark:border-[#222834] bg-[#F7F8FA] dark:bg-[#0B0E11] px-3 py-2 text-xs font-mono text-[#6B7280]">
            Diagnostic Reference: {cid}
          </div>
        )}
        <div className="flex flex-wrap gap-3 pt-2">
          <Link
            to={nextPath}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#00B894] px-4 py-2 text-sm font-semibold text-white dark:text-[#0B0E11]"
          >
            {user ? 'Return to Connections' : 'Sign In to QUANTIS'}
            <ArrowRight className="w-4 h-4" />
          </Link>
          <Link
            to="/app"
            className="inline-flex items-center rounded-lg border border-[#E5E7EB] dark:border-[#222834] px-4 py-2 text-sm font-medium"
          >
            Workspace Overview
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
