import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeOAuthStateCookie, initiateDerivOAuth } from '../src/services/deriv/oauthServerService';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('Deriv OAuth initiation', () => {
  it('uses the configured client ID and signs a verifiable state cookie', () => {
    vi.stubEnv('CLIENT_ID', '');
    vi.stubEnv('DERIV_CLIENT_ID', 'test-client-id');
    vi.stubEnv('SESSION_SECRET', 'test-only-session-secret');
    vi.stubEnv('OAUTH_REDIRECT_URI', '');
    vi.stubEnv('REDIRECT_URI', '');
    vi.stubEnv('VITE_REDIRECT_URI', '');
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', '');

    const result = initiateDerivOAuth({ requestHost: 'localhost:3000', requestProtocol: 'http' });
    const url = new URL(result.authUrl);
    const transaction = decodeOAuthStateCookie(result.cookieValue);

    expect(url.searchParams.get('client_id')).toBe('test-client-id');
    expect(url.searchParams.get('state')).toBe(result.state);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(transaction?.state).toBe(result.state);
    expect(transaction?.redirectUri).toBe('http://localhost:3000/api/auth/deriv/callback');
  });

  it('fails closed when no state-signing secret is configured', () => {
    vi.stubEnv('SESSION_SECRET', '');
    vi.stubEnv('JWT_SECRET', '');

    expect(() => initiateDerivOAuth({ requestHost: 'localhost:3000' })).toThrow('SESSION_SECRET is required');
  });
});
