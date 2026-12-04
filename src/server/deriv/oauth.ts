import crypto from 'crypto';
import type {
  AttributionParams,
  DerivAccountInfo,
  DerivConnectionStatus,
  SafeDerivConnection,
  UserRole,
} from '../../shared/types.ts';
import { decryptSensitive, encryptSensitive, generateId, hashPassword } from '../services/crypto.ts';
import { store, type StoredAuthUser, type StoredOAuthTransaction } from '../store/persistence.ts';
import { resolveDerivOAuthScopes } from './scopes.ts';

export const REGISTERED_CALLBACK_PATHS = [
  '/api/auth/deriv/callback',
  '/api/deriv/callback',
  '/auth/callback',
  '/auth/deriv/callback',
  '/callback',
] as const;

export interface DerivOAuthConfig {
  clientId: string;
  tokenEndpointAuthMethod: 'none';
  authUrl: string;
  tokenUrl: string;
  apiBaseUrl: string;
  scopes: string;
  scopeList: string[];
  droppedLegacyScopes: string[];
  redirectUri: string;
  registeredCallbacks: string[];
  affiliateToken?: string;
  utmMedium?: string;
}

function normalizeOrigin(raw?: string): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function normalizeCallbackPath(pathname: string): string {
  const cleaned = pathname.replace(/\/+$/, '') || '/';
  return cleaned;
}

export function isAllowedCallbackPath(pathname: string): boolean {
  const norm = normalizeCallbackPath(pathname);
  return (REGISTERED_CALLBACK_PATHS as readonly string[]).includes(norm);
}

export function buildRegisteredCallbacksForOrigin(origin: string): string[] {
  const cleanOrigin = origin.replace(/\/+$/, '');
  return REGISTERED_CALLBACK_PATHS.map((p) => `${cleanOrigin}${p}`);
}

export function isAllowedRedirectUri(candidate: string, requestOrigin?: string): boolean {
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (!isAllowedCallbackPath(parsed.pathname)) return false;

    const allowedOrigins = new Set<string>();
    const pushOrigin = (v?: string) => {
      const o = normalizeOrigin(v);
      if (o) allowedOrigins.add(o);
    };

    pushOrigin(requestOrigin);
    pushOrigin(process.env.APP_URL);
    pushOrigin(process.env.NEXT_PUBLIC_SITE_URL);
    pushOrigin(process.env.VITE_REDIRECT_URI);
    pushOrigin(process.env.DERIV_REDIRECT_URI);

    const extraAllowed = (process.env.DERIV_ALLOWED_REDIRECT_URIS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const item of extraAllowed) {
      if (item === candidate) return true;
      pushOrigin(item);
    }

    if (allowedOrigins.has(parsed.origin)) return true;

    // Allow trusted local or preview runtimes when matching requestOrigin
    if (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname.endsWith('.run.app') ||
      parsed.hostname.endsWith('.vercel.app')
    ) {
      return requestOrigin ? parsed.origin === normalizeOrigin(requestOrigin) : true;
    }

    return false;
  } catch {
    return false;
  }
}

export function getDerivOAuthConfig(requestOrigin?: string, preferredCallbackPath?: string): DerivOAuthConfig {
  const clientId = (
    process.env.DERIV_CLIENT_ID ||
    process.env.DERIV_APP_ID ||
    process.env.VITE_DERIV_APP_ID ||
    ''
  ).trim();
  const authUrl = (process.env.DERIV_AUTH_URL || 'https://auth.deriv.com/oauth2/auth').trim();
  const tokenUrl = (process.env.DERIV_TOKEN_URL || 'https://auth.deriv.com/oauth2/token').trim();
  const apiBaseUrl = (process.env.DERIV_API_BASE_URL || 'https://api.derivws.com/trading/v1/options').trim();
  const resolvedScopes = resolveDerivOAuthScopes();
  const scopes = resolvedScopes.scopeString;
  const affiliateToken = process.env.DERIV_AFFILIATE_TOKEN?.trim() || undefined;
  const utmMedium = process.env.DERIV_UTM_MEDIUM?.trim() || undefined;

  const normalizedRequestOrigin = normalizeOrigin(requestOrigin);
  const appOrigin = normalizeOrigin(process.env.APP_URL) || normalizeOrigin(process.env.NEXT_PUBLIC_SITE_URL);
  const baseOrigin = normalizedRequestOrigin || appOrigin || 'http://localhost:3000';

  const configuredRedirect = process.env.DERIV_REDIRECT_URI?.trim();
  const viteRedirect = process.env.VITE_REDIRECT_URI?.trim();
  let callbackPath = '/api/auth/deriv/callback';

  if (preferredCallbackPath && isAllowedCallbackPath(preferredCallbackPath)) {
    callbackPath = normalizeCallbackPath(preferredCallbackPath);
  } else if (configuredRedirect) {
    try {
      const parsedConfigured = new URL(configuredRedirect);
      if (isAllowedCallbackPath(parsedConfigured.pathname)) {
        callbackPath = normalizeCallbackPath(parsedConfigured.pathname);
      }
    } catch {
      // ignore invalid URL syntax in env
    }
  }

  let redirectUri = `${baseOrigin}${callbackPath}`;

  // If explicit DERIV_REDIRECT_URI shares the active origin (or no requestOrigin provided), use it verbatim
  if (configuredRedirect && !preferredCallbackPath) {
    const cfgOrigin = normalizeOrigin(configuredRedirect);
    if (cfgOrigin && (!normalizedRequestOrigin || cfgOrigin === normalizedRequestOrigin)) {
      redirectUri = configuredRedirect;
    }
  } else if (viteRedirect && !preferredCallbackPath) {
    const vOrigin = normalizeOrigin(viteRedirect);
    if (vOrigin && (!normalizedRequestOrigin || vOrigin === normalizedRequestOrigin)) {
      redirectUri = viteRedirect;
    }
  }

  const registeredCallbacks = buildRegisteredCallbacksForOrigin(baseOrigin);
  if (configuredRedirect && !registeredCallbacks.includes(configuredRedirect)) {
    registeredCallbacks.push(configuredRedirect);
  }

  return {
    clientId,
    tokenEndpointAuthMethod: 'none',
    authUrl,
    tokenUrl,
    apiBaseUrl,
    scopes,
    scopeList: resolvedScopes.scopes,
    droppedLegacyScopes: resolvedScopes.droppedLegacyScopes,
    redirectUri,
    registeredCallbacks,
    affiliateToken,
    utmMedium,
  };
}

export function isDerivOAuthConfigured(): boolean {
  return Boolean(getDerivOAuthConfig().clientId);
}

function createPkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(48).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

export function sanitizeDestinationPath(raw?: string, fallback = '/app/connections'): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  // Only allow strict relative paths inside QUANTIS (prevent open redirects / protocol-relative URLs)
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('://')) {
    return trimmed;
  }
  return fallback;
}

export function initiateDerivOAuth(params: {
  origin: string;
  userId?: string;
  action?: 'connect' | 'signup';
  destination?: string;
  callbackPath?: string;
  attribution?: AttributionParams;
}): {
  configured: boolean;
  authorizationUrl?: string;
  state?: string;
  txCookieToken?: string;
  correlationId: string;
  redirectUri: string;
  scopes?: string;
  error?: string;
} {
  const correlationId = generateId('oauth');
  const action: 'connect' | 'signup' = params.action === 'signup' ? 'signup' : 'connect';
  const cfg = getDerivOAuthConfig(params.origin, params.callbackPath);

  if (!cfg.clientId) {
    store.addOAuthAttempt({
      correlationId,
      userId: params.userId,
      action,
      stage: 'FAILED',
      success: false,
      errorCode: 'DERIV_NOT_CONFIGURED',
      errorMessage: 'DERIV_CLIENT_ID / DERIV_APP_ID is not configured on the server.',
      redirectUri: cfg.redirectUri,
      createdAt: new Date().toISOString(),
    });
    return {
      configured: false,
      correlationId,
      redirectUri: cfg.redirectUri,
      error: 'DERIV_CLIENT_ID / DERIV_APP_ID is not configured on the server.',
    };
  }

  if (!isAllowedRedirectUri(cfg.redirectUri, params.origin)) {
    store.addOAuthAttempt({
      correlationId,
      userId: params.userId,
      action,
      stage: 'FAILED',
      success: false,
      errorCode: 'INVALID_REDIRECT_URI',
      errorMessage: 'Resolved redirect URI is not on the allowlist.',
      redirectUri: cfg.redirectUri,
      createdAt: new Date().toISOString(),
    });
    return {
      configured: true,
      correlationId,
      redirectUri: cfg.redirectUri,
      error: 'Redirect URI is not allowlisted for Deriv OAuth.',
    };
  }

  const state = crypto.randomBytes(24).toString('base64url');
  const { codeVerifier, codeChallenge } = createPkcePair();
  const destination = sanitizeDestinationPath(params.destination, params.userId ? '/app/connections' : '/app');

  const userAttr = params.userId ? store.getUserAttribution(params.userId)?.firstTouch : undefined;
  const mergedAttribution: AttributionParams | undefined =
    action === 'signup'
      ? {
          affiliate_token: params.attribution?.affiliate_token || userAttr?.affiliate_token || cfg.affiliateToken,
          t: params.attribution?.t || userAttr?.t,
          sidi: params.attribution?.sidi || userAttr?.sidi,
          ca: params.attribution?.ca || userAttr?.ca,
          utm_source: params.attribution?.utm_source || userAttr?.utm_source || 'quantis',
          utm_medium: params.attribution?.utm_medium || userAttr?.utm_medium || cfg.utmMedium || 'partner_app',
          utm_campaign: params.attribution?.utm_campaign || userAttr?.utm_campaign,
        }
      : params.attribution;

  const txRecord: StoredOAuthTransaction = {
    state,
    correlationId,
    codeVerifier,
    redirectUri: cfg.redirectUri,
    origin: normalizeOrigin(params.origin) || undefined,
    action,
    destination,
    userId: params.userId,
    attribution: mergedAttribution,
    createdAt: Date.now(),
  };

  store.saveOAuthTransaction(txRecord);
  const txCookieToken = encryptSensitive(
    JSON.stringify({
      ...txRecord,
      exp: Date.now() + 10 * 60 * 1000,
    })
  );

  if (params.userId && action === 'signup') {
    store.updateDerivPartnerReferral(params.userId, {
      initiatedAt: new Date().toISOString(),
      status: 'INITIATED',
      affiliateTokenPresent: Boolean(mergedAttribution?.affiliate_token || mergedAttribution?.t),
      utmCampaign: mergedAttribution?.utm_campaign,
    });
  }

  const url = new URL(cfg.authUrl);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', cfg.clientId);
  url.searchParams.set('redirect_uri', cfg.redirectUri);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', state);
  url.searchParams.set('scope', cfg.scopes);

  // Strictly apply registration prompt and partner attribution only for new Deriv account registrations
  if (action === 'signup') {
    url.searchParams.set('prompt', 'registration');
    if (mergedAttribution?.affiliate_token) {
      url.searchParams.set('affiliate_token', mergedAttribution.affiliate_token);
    }
    if (mergedAttribution?.t) url.searchParams.set('t', mergedAttribution.t);
    if (mergedAttribution?.sidi) url.searchParams.set('sidi', mergedAttribution.sidi);
    if (mergedAttribution?.ca) url.searchParams.set('ca', mergedAttribution.ca);
    if (mergedAttribution?.utm_source) url.searchParams.set('utm_source', mergedAttribution.utm_source);
    if (mergedAttribution?.utm_medium) url.searchParams.set('utm_medium', mergedAttribution.utm_medium);
    if (mergedAttribution?.utm_campaign) url.searchParams.set('utm_campaign', mergedAttribution.utm_campaign);
  }

  store.addOAuthAttempt({
    correlationId,
    userId: params.userId,
    action,
    stage: 'INITIATED',
    success: true,
    redirectUri: cfg.redirectUri,
    createdAt: new Date().toISOString(),
  });

  return {
    configured: true,
    authorizationUrl: url.toString(),
    state,
    txCookieToken,
    correlationId,
    redirectUri: cfg.redirectUri,
    scopes: cfg.scopes,
  };
}

export function classifyDerivAccountType(loginId: string, rawType?: string): 'demo' | 'real' {
  const normalizedType = (rawType || '').toLowerCase();
  if (normalizedType === 'demo' || normalizedType === 'virtual') return 'demo';
  if (normalizedType === 'real') return 'real';
  const upper = loginId.toUpperCase();
  if (upper.startsWith('VRTC') || upper.startsWith('VRW')) return 'demo';
  return 'real';
}

export interface DerivAccountDiscoveryResult {
  accounts: DerivAccountInfo[];
  identity: {
    fullName?: string;
    email?: string;
    country?: string;
  };
}

function decodeJwtPayloadUnsafe(token?: string): Record<string, unknown> | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf8');
    const parsed = JSON.parse(json) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function pickNonEmptyString(...candidates: unknown[]): string | undefined {
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0) {
      return c.trim();
    }
  }
  return undefined;
}

function extractIdentityFromRecord(record: Record<string, unknown> | null | undefined): {
  fullName?: string;
  email?: string;
  country?: string;
} {
  if (!record) return {};
  const firstName = pickNonEmptyString(record.first_name, record.given_name);
  const lastName = pickNonEmptyString(record.last_name, record.family_name);
  const combinedName = firstName && lastName ? `${firstName} ${lastName}` : firstName || lastName;
  const fullName = pickNonEmptyString(
    record.fullname,
    record.full_name,
    record.name,
    combinedName,
    record.nickname,
    record.account_nickname,
    record.preferred_username
  );
  const email = pickNonEmptyString(record.email);
  const country = pickNonEmptyString(record.country, record.residence, record.country_code);
  return {
    ...(fullName ? { fullName } : {}),
    ...(email && email.includes('@') ? { email: email.toLowerCase() } : {}),
    ...(country ? { country: country.toUpperCase().slice(0, 6) } : {}),
  };
}

export async function fetchDerivAccountsWithIdentityFromApi(
  accessToken: string,
  apiBaseUrl: string
): Promise<DerivAccountDiscoveryResult> {
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await fetch(`${apiBaseUrl}/accounts`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
      });

      if (!resp.ok) {
        const bodyText = await resp.text().catch(() => '');
        const err = new Error(`Deriv account discovery failed (${resp.status}): ${bodyText || resp.statusText}`);
        if (resp.status >= 500 && attempt === 0) {
          lastError = err;
          await new Promise((r) => setTimeout(r, 400));
          continue;
        }
        throw err;
      }

      const json = (await resp.json()) as Record<string, unknown> & {
        data?: Array<
          Record<string, unknown> & {
            account_id?: string;
            loginid?: string;
            account_type?: string;
            currency?: string;
            balance?: number | string;
            landing_company?: string;
            status?: string;
            is_virtual?: boolean | number;
          }
        >;
      };

      const rows = Array.isArray(json?.data) ? json.data : [];
      const accounts: DerivAccountInfo[] = rows.map((row, idx) => {
        const loginId = String(row.account_id || row.loginid || '');
        const inferredType = row.is_virtual ? 'demo' : classifyDerivAccountType(loginId, row.account_type);
        return {
          loginId,
          accountType: inferredType,
          currency: String(row.currency || 'USD').toUpperCase(),
          balance: Number(row.balance || 0),
          landingCompany: String(row.landing_company || 'svg'),
          status: String(row.status || 'ACTIVE').toUpperCase() === 'DISABLED' ? 'DISABLED' : 'ACTIVE',
          isActive: idx === 0,
          lastSyncedAt: new Date().toISOString(),
        };
      });

      const rootId = extractIdentityFromRecord(json);
      let rowId: { fullName?: string; email?: string; country?: string } = {};
      for (const r of rows) {
        const candidate = extractIdentityFromRecord(r);
        if (!rowId.fullName && candidate.fullName) rowId.fullName = candidate.fullName;
        if (!rowId.email && candidate.email) rowId.email = candidate.email;
        if (!rowId.country && candidate.country) rowId.country = candidate.country;
      }

      return {
        accounts,
        identity: {
          fullName: rootId.fullName || rowId.fullName,
          email: rootId.email || rowId.email,
          country: rootId.country || rowId.country,
        },
      };
    } catch (err: unknown) {
      lastError = err instanceof Error ? err : new Error('Deriv account discovery network error.');
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
    }
  }
  throw lastError || new Error('Deriv account discovery failed.');
}

export async function fetchDerivAccountsFromApi(
  accessToken: string,
  apiBaseUrl: string
): Promise<DerivAccountInfo[]> {
  const result = await fetchDerivAccountsWithIdentityFromApi(accessToken, apiBaseUrl);
  return result.accounts;
}

async function fetchDerivUserInfoBestEffort(
  accessToken: string,
  authUrl: string
): Promise<{ fullName?: string; email?: string; country?: string }> {
  if (process.env.VITEST || process.env.NODE_ENV === 'test') {
    return {};
  }
  try {
    const userinfoUrl = new URL('/oauth2/userinfo', authUrl).toString();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1800);
    const resp = await fetch(userinfoUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
    if (!resp.ok) return {};
    const payload = (await resp.json()) as Record<string, unknown>;
    return extractIdentityFromRecord(payload);
  } catch {
    return {};
  }
}

export async function mintDerivOtpWebSocketUrl(params: {
  accessToken: string;
  accountLoginId: string;
  origin?: string;
}): Promise<string> {
  const cfg = getDerivOAuthConfig(params.origin);
  if (!cfg.clientId) {
    throw new Error('DERIV_CLIENT_ID is missing.');
  }
  const resp = await fetch(`${cfg.apiBaseUrl}/accounts/${encodeURIComponent(params.accountLoginId)}/otp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      Accept: 'application/json',
    },
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`Failed to mint Deriv OTP WebSocket URL (${resp.status}): ${errText}`);
  }
  const payload = (await resp.json()) as { data?: { url?: string } };
  if (!payload?.data?.url) {
    throw new Error('Deriv OTP endpoint did not return a WebSocket URL.');
  }
  return payload.data.url;
}

function verifyCookieTransaction(cookieToken: string | undefined, expectedState: string): StoredOAuthTransaction | null {
  if (!cookieToken || !expectedState) return null;
  try {
    const raw = decryptSensitive(cookieToken);
    const parsed = JSON.parse(raw) as StoredOAuthTransaction & { exp?: number };
    if (!parsed || typeof parsed.state !== 'string' || typeof parsed.codeVerifier !== 'string') {
      return null;
    }
    const a = Buffer.from(parsed.state);
    const b = Buffer.from(expectedState);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }
    const exp = parsed.exp || parsed.createdAt + 10 * 60 * 1000;
    if (Date.now() > exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function exchangeDerivAuthorizationCode(params: {
  code: string;
  state: string;
  origin: string;
  fallbackUserId?: string;
  cookieTxToken?: string;
}): Promise<{
  userId: string;
  user: StoredAuthUser;
  isNewUser: boolean;
  action: 'connect' | 'signup';
  destination: string;
  correlationId: string;
  origin?: string;
  connection: SafeDerivConnection;
}> {
  if (!params.state || !params.code) {
    throw new Error('Missing Deriv authorization code or state parameter.');
  }

  // Enforce single-use replay protection even across stateless serverless requests
  if (store.isOAuthNonceConsumed(params.state)) {
    const cid = generateId('oauth');
    store.addOAuthAttempt({
      correlationId: cid,
      userId: params.fallbackUserId,
      action: 'connect',
      stage: 'FAILED',
      success: false,
      errorCode: 'REPLAY_BLOCKED',
      errorMessage: 'OAuth state parameter was already consumed.',
      redirectUri: params.origin,
      createdAt: new Date().toISOString(),
    });
    throw new Error('OAuth state token is invalid, already used, or expired. Please restart authorization.');
  }

  let tx = store.consumeOAuthTransaction(params.state);
  if (!tx) {
    tx = verifyCookieTransaction(params.cookieTxToken, params.state);
  }

  if (!tx) {
    const cid = generateId('oauth');
    store.addOAuthAttempt({
      correlationId: cid,
      userId: params.fallbackUserId,
      action: 'connect',
      stage: 'FAILED',
      success: false,
      errorCode: 'INVALID_OR_EXPIRED_STATE',
      errorMessage: 'OAuth state token is invalid, already used, or expired.',
      redirectUri: params.origin,
      createdAt: new Date().toISOString(),
    });
    throw new Error('OAuth state token is invalid, already used, or expired. Please restart authorization.');
  }

  store.markOAuthNonceConsumed(params.state);

  const cfg = getDerivOAuthConfig(params.origin);
  if (!cfg.clientId) {
    throw new Error('DERIV_CLIENT_ID is not configured on the server.');
  }

  // Public-client OAuth 2.0 PKCE token exchange (token_endpoint_auth_method=none):
  // Never send client_secret, client_secret_post, or Authorization Basic headers.
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: cfg.clientId,
    code: params.code,
    redirect_uri: tx.redirectUri,
    code_verifier: tx.codeVerifier,
  });

  const tokenResp = await fetch(cfg.tokenUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: form.toString(),
  });

  if (!tokenResp.ok) {
    const rawDetail = await tokenResp.text().catch(() => '');
    let safeMessage = `Deriv token exchange failed (${tokenResp.status}).`;
    try {
      const parsed = JSON.parse(rawDetail) as { error?: string; error_description?: string };
      if (parsed.error_description || parsed.error) {
        safeMessage = `Deriv OAuth rejected authorization (${parsed.error || tokenResp.status}): ${parsed.error_description || 'Verify client_id, token_endpoint_auth_method=none, PKCE verifier, and allowlisted redirect_uri.'}`;
      }
    } catch {
      if (rawDetail) safeMessage = `Deriv OAuth token exchange failed (${tokenResp.status}): ${rawDetail.slice(0, 180)}`;
    }
    store.addOAuthAttempt({
      correlationId: tx.correlationId,
      userId: tx.userId || params.fallbackUserId,
      action: tx.action,
      stage: 'FAILED',
      success: false,
      errorCode: `TOKEN_EXCHANGE_${tokenResp.status}`,
      errorMessage: safeMessage,
      redirectUri: tx.redirectUri,
      createdAt: new Date().toISOString(),
    });
    if (tx.userId || params.fallbackUserId) {
      store.updateDerivStatus((tx.userId || params.fallbackUserId)!, 'FAILED', safeMessage, tx.correlationId);
    }
    throw new Error(`${safeMessage} [Ref: ${tx.correlationId}]`);
  }

  const tokenJson = (await tokenResp.json()) as {
    access_token?: string;
    id_token?: string;
    expires_in?: number;
    token_type?: string;
    scope?: string;
  };

  if (!tokenJson.access_token) {
    store.addOAuthAttempt({
      correlationId: tx.correlationId,
      userId: tx.userId || params.fallbackUserId,
      action: tx.action,
      stage: 'FAILED',
      success: false,
      errorCode: 'MISSING_ACCESS_TOKEN',
      errorMessage: 'Token response omitted access_token.',
      redirectUri: tx.redirectUri,
      createdAt: new Date().toISOString(),
    });
    throw new Error(`Deriv OAuth token response missing access_token. [Ref: ${tx.correlationId}]`);
  }

  let discovery: DerivAccountDiscoveryResult;
  try {
    discovery = await fetchDerivAccountsWithIdentityFromApi(tokenJson.access_token, cfg.apiBaseUrl);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Account discovery failed.';
    store.addOAuthAttempt({
      correlationId: tx.correlationId,
      userId: tx.userId || params.fallbackUserId,
      action: tx.action,
      stage: 'FAILED',
      success: false,
      errorCode: 'ACCOUNT_DISCOVERY_FAILED',
      errorMessage: msg,
      redirectUri: tx.redirectUri,
      createdAt: new Date().toISOString(),
    });
    throw new Error(`${msg} [Ref: ${tx.correlationId}]`);
  }

  const accounts = discovery.accounts;
  if (accounts.length === 0) {
    throw new Error(`Deriv returned zero trading accounts for this authorization. [Ref: ${tx.correlationId}]`);
  }

  const jwtIdentity = {
    ...extractIdentityFromRecord(decodeJwtPayloadUnsafe(tokenJson.access_token)),
    ...extractIdentityFromRecord(decodeJwtPayloadUnsafe(tokenJson.id_token)),
  };
  let resolvedIdentity = {
    fullName: discovery.identity.fullName || jwtIdentity.fullName,
    email: discovery.identity.email || jwtIdentity.email,
    country: discovery.identity.country || jwtIdentity.country,
  };
  if (!resolvedIdentity.fullName) {
    const userInfo = await fetchDerivUserInfoBestEffort(tokenJson.access_token, cfg.authUrl);
    resolvedIdentity = {
      fullName: resolvedIdentity.fullName || userInfo.fullName,
      email: resolvedIdentity.email || userInfo.email,
      country: resolvedIdentity.country || userInfo.country,
    };
  }

  const sortedAccounts = [...accounts].sort((a, b) => {
    if (a.accountType === 'real' && b.accountType !== 'real') return -1;
    if (b.accountType === 'real' && a.accountType !== 'real') return 1;
    return 0;
  });
  const preferred = sortedAccounts.find((a) => a.accountType === 'real' && a.status === 'ACTIVE') || sortedAccounts[0];
  const mappedAccounts = sortedAccounts.map((a) => ({ ...a, isActive: a.loginId === preferred.loginId }));

  // Match authenticated QUANTIS user, OR match existing user via stable Deriv loginId, OR create new profile cleanly
  let targetUserId = tx.userId || params.fallbackUserId;
  let user = targetUserId ? store.findUserById(targetUserId) : undefined;
  let isNewUser = false;

  if (!user) {
    const matchedUserId = store.findUserIdByDerivAccounts(accounts.map((a) => a.loginId));
    if (matchedUserId) {
      user = store.findUserById(matchedUserId);
      targetUserId = matchedUserId;
    }
  }

  if (!user) {
    isNewUser = true;
    const now = new Date().toISOString();
    const newId = generateId('usr');
    const normalizedLogin = preferred.loginId.toLowerCase().replace(/[^a-z0-9_-]/g, '');
    const accountEmail = resolvedIdentity.email || `deriv_${normalizedLogin || newId}@deriv.quantis.app`;
    const adminAllowList = (process.env.ADMIN_EMAILS || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const role: UserRole = adminAllowList.includes(accountEmail) ? 'SUPER_ADMIN' : 'USER';

    user = store.upsertUser({
      id: newId,
      email: accountEmail,
      fullName: resolvedIdentity.fullName || 'Trader',
      role,
      status: 'ACTIVE',
      emailVerified: true,
      mfaEnabled: false,
      country: resolvedIdentity.country || 'GLOBAL',
      passwordHash: hashPassword(crypto.randomBytes(24).toString('hex')),
      createdAt: now,
      updatedAt: now,
      lastLoginAt: now,
    });
    targetUserId = user.id;
    store.ensureUserAttribution(targetUserId, tx.attribution);
    store.addAuditLog({
      userId: targetUserId,
      actorId: targetUserId,
      action: 'USER_REGISTERED_DERIV_OAUTH',
      resourceType: 'user',
      resourceId: targetUserId,
      metadata: { primaryDerivLoginId: preferred.loginId, action: tx.action },
    });
  } else {
    targetUserId = user.id;
    const isGenericFallback =
      user.fullName === 'Trader' || user.fullName.startsWith('Deriv Trader (');
    user = store.upsertUser({
      ...user,
      fullName: isGenericFallback && resolvedIdentity.fullName ? resolvedIdentity.fullName : user.fullName,
      country: user.country === 'GLOBAL' && resolvedIdentity.country ? resolvedIdentity.country : user.country,
      lastLoginAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }

  const expiresInSeconds =
    typeof tokenJson.expires_in === 'number' && Number.isFinite(tokenJson.expires_in) && tokenJson.expires_in > 0
      ? tokenJson.expires_in
      : null;
  const expiresAt = expiresInSeconds ? new Date(Date.now() + expiresInSeconds * 1000).toISOString() : null;
  const scopes = tokenJson.scope
    ? resolveDerivOAuthScopes(tokenJson.scope).scopes
    : cfg.scopeList;

  store.setDerivConnection({
    userId: targetUserId,
    primaryLoginId: mappedAccounts[0].loginId,
    activeLoginId: preferred.loginId,
    accessToken: tokenJson.access_token,
    scopes,
    status: 'CONNECTED',
    expiresAt,
    lastSyncedAt: new Date().toISOString(),
    lastError: null,
    lastCorrelationId: tx.correlationId,
    redirectUri: tx.redirectUri,
    accounts: mappedAccounts,
  });

  if (tx.action === 'signup') {
    store.updateDerivPartnerReferral(targetUserId, {
      initiatedAt: new Date(tx.createdAt).toISOString(),
      completedAt: new Date().toISOString(),
      loginId: preferred.loginId,
      status: 'CONNECTED',
      affiliateTokenPresent: Boolean(tx.attribution?.affiliate_token || tx.attribution?.t),
      utmCampaign: tx.attribution?.utm_campaign,
    });
  }

  store.addOAuthAttempt({
    correlationId: tx.correlationId,
    userId: targetUserId,
    action: tx.action,
    stage: 'COMPLETED',
    success: true,
    redirectUri: tx.redirectUri,
    createdAt: new Date().toISOString(),
  });

  store.addAuditLog({
    userId: targetUserId,
    actorId: targetUserId,
    action: 'DERIV_OAUTH_CONNECTED',
    resourceType: 'deriv_connection',
    resourceId: preferred.loginId,
    metadata: {
      accountCount: mappedAccounts.length,
      activeAccountType: preferred.accountType,
      correlationId: tx.correlationId,
      action: tx.action,
      isNewUser,
    },
  });

  return {
    userId: targetUserId,
    user,
    isNewUser,
    action: tx.action,
    destination: tx.destination,
    correlationId: tx.correlationId,
    origin: tx.origin,
    connection: getSafeDerivConnection(targetUserId, params.origin),
  };
}

export function handleDerivTokenExpired(
  userId: string,
  reason = 'Deriv OAuth token expired; initiate a fresh Authorization Code + PKCE login to continue.'
): void {
  store.updateDerivStatus(userId, 'REQUIRES_REAUTHORIZATION', reason);
  pauseUserBotsForReauth(userId, 'Deriv authorization expired; reconnect to resume automation.');
  store.addNotification(
    userId,
    'TOKEN_EXPIRY',
    'Deriv Reauthorization Required',
    'Your Deriv OAuth authorization expired. Reconnect via Deriv OAuth to continue live sync and trading. Your QUANTIS workspace stays signed in.'
  );
}

export function pauseUserBotsForReauth(userId: string, reason: string): void {
  const bots = store.listBots(userId);
  for (const bot of bots) {
    if (bot.state === 'RUNNING' || bot.state === 'READY') {
      store.saveBot({
        ...bot,
        state: 'REQUIRES_REAUTHORIZATION',
        haltReason: reason,
        updatedAt: new Date().toISOString(),
      });
    }
  }
}

export function getSafeDerivConnection(userId: string, requestOrigin?: string): SafeDerivConnection {
  const cfg = getDerivOAuthConfig(requestOrigin);
  const conn = store.getDerivConnection(userId);
  if (!conn) {
    return {
      connected: false,
      status: 'DISCONNECTED',
      scopes: [],
      accounts: [],
      redirectUri: cfg.redirectUri,
      registeredCallbacks: cfg.registeredCallbacks,
      subsystems: {
        oauth: 'DISCONNECTED',
        accountDiscovery: 'DISCONNECTED',
        executionSocket: 'DISCONNECTED',
        marketFeed: 'HEALTHY',
      },
    };
  }

  const active = conn.accounts.find((a) => a.loginId === conn.activeLoginId) || conn.accounts[0];
  const isExpired = conn.expiresAt ? Date.now() > new Date(conn.expiresAt).getTime() : false;
  let effectiveStatus: DerivConnectionStatus = conn.status;
  if (isExpired && conn.status === 'CONNECTED') {
    effectiveStatus = 'EXPIRED';
  }

  const connected = effectiveStatus === 'CONNECTED';
  const oauthSubsystem =
    connected
      ? 'HEALTHY'
      : effectiveStatus === 'EXPIRED' || effectiveStatus === 'REQUIRES_REAUTHORIZATION' || effectiveStatus === 'RECONNECT_REQUIRED'
        ? 'ACTION_REQUIRED'
        : effectiveStatus === 'FAILED'
          ? 'DEGRADED'
          : 'DISCONNECTED';

  return {
    connected,
    status: effectiveStatus,
    primaryLoginId: conn.primaryLoginId,
    activeLoginId: active?.loginId || conn.activeLoginId,
    accountType: active?.accountType,
    currency: active?.currency,
    balance: active?.balance,
    scopes: conn.scopes,
    accounts: conn.accounts,
    lastSyncedAt: conn.lastSyncedAt,
    expiresAt: conn.expiresAt,
    lastError: conn.lastError ?? null,
    lastCorrelationId: conn.lastCorrelationId ?? null,
    redirectUri: conn.redirectUri || cfg.redirectUri,
    registeredCallbacks: cfg.registeredCallbacks,
    subsystems: {
      oauth: oauthSubsystem,
      accountDiscovery: connected && conn.accounts.length > 0 ? 'HEALTHY' : connected ? 'DEGRADED' : 'DISCONNECTED',
      executionSocket: connected ? 'HEALTHY' : 'DISCONNECTED',
      marketFeed: 'HEALTHY',
    },
  };
}

export async function syncDerivConnectionAccounts(userId: string): Promise<SafeDerivConnection> {
  const conn = store.getDerivConnection(userId);
  if (!conn || !conn.accessToken) {
    throw new Error('No Deriv connection found for this account.');
  }
  const cfg = getDerivOAuthConfig();
  if (!cfg.clientId) {
    throw new Error('DERIV_CLIENT_ID is not configured on the server.');
  }

  if (conn.expiresAt && Date.now() >= new Date(conn.expiresAt).getTime()) {
    handleDerivTokenExpired(userId, 'Deriv OAuth token expired; initiate fresh PKCE authorization.');
    throw new Error('Deriv OAuth token expired. Please reauthorize your Deriv account.');
  }

  try {
    const freshAccounts = await fetchDerivAccountsFromApi(conn.accessToken, cfg.apiBaseUrl);
    if (freshAccounts.length > 0) {
      const sortedFresh = [...freshAccounts].sort((a, b) => {
        if (a.accountType === 'real' && b.accountType !== 'real') return -1;
        if (b.accountType === 'real' && a.accountType !== 'real') return 1;
        return 0;
      });
      const preferredReal = sortedFresh.find((a) => a.accountType === 'real' && a.status === 'ACTIVE') || sortedFresh[0];
      const currentActiveObj = conn.accounts.find((a) => a.loginId === conn.activeLoginId);
      const userExplicitDemo = currentActiveObj?.accountType === 'demo';

      const nextActive = userExplicitDemo && sortedFresh.some((a) => a.loginId === conn.activeLoginId)
        ? conn.activeLoginId
        : preferredReal.loginId;

      const mapped = sortedFresh.map((a) => ({ ...a, isActive: a.loginId === nextActive }));
      store.updateDerivAccounts(userId, mapped, nextActive);
      store.updateDerivStatus(userId, 'CONNECTED', null);
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('401') || msg.includes('403')) {
      handleDerivTokenExpired(userId, 'Deriv token rejected or expired; reauthorize to resume.');
    } else {
      store.updateDerivStatus(userId, conn.status, msg);
    }
    throw err;
  }
  return getSafeDerivConnection(userId);
}

export function switchDerivActiveAccount(userId: string, targetLoginId: string): SafeDerivConnection {
  const conn = store.getDerivConnection(userId);
  if (!conn || conn.status !== 'CONNECTED') {
    throw new Error('Deriv account is not connected.');
  }
  const exists = conn.accounts.find((a) => a.loginId === targetLoginId);
  if (!exists) {
    throw new Error('Target Deriv login ID does not belong to this connection.');
  }
  const updatedAccounts = conn.accounts.map((a) => ({
    ...a,
    isActive: a.loginId === targetLoginId,
  }));
  store.updateDerivAccounts(userId, updatedAccounts, targetLoginId);
  store.addAuditLog({
    userId,
    actorId: userId,
    action: 'DERIV_ACCOUNT_SWITCHED',
    resourceType: 'deriv_connection',
    resourceId: targetLoginId,
    metadata: { accountType: exists.accountType, currency: exists.currency },
  });
  return getSafeDerivConnection(userId);
}

export function disconnectDerivConnection(userId: string): void {
  const conn = store.getDerivConnection(userId);
  if (!conn) return;
  store.removeDerivConnection(userId);
  pauseUserBotsForReauth(userId, 'Deriv connection disconnected by user.');
  store.addNotification(
    userId,
    'ACCOUNT_DISCONNECTION',
    'Deriv Disconnected',
    'Your Deriv account connection was removed. Active automation has been paused safely.'
  );
  store.addAuditLog({
    userId,
    actorId: userId,
    action: 'DERIV_DISCONNECTED',
    resourceType: 'deriv_connection',
    resourceId: conn.primaryLoginId,
  });
}

export function renderOAuthPopupHtml(params: {
  success: boolean;
  message: string;
  destination: string;
  activeLoginId?: string;
  correlationId?: string;
  targetOrigin?: string;
}): string {
  const cleanDest = sanitizeDestinationPath(params.destination, '/app/connections');
  const redirectTarget = params.success
    ? `${cleanDest}${cleanDest.includes('?') ? '&' : '?'}oauth=success`
    : `/auth/error?message=${encodeURIComponent(params.message)}${params.correlationId ? `&cid=${encodeURIComponent(params.correlationId)}` : ''}&next=${encodeURIComponent(cleanDest)}`;

  const safePayload = JSON.stringify({
    type: params.success ? 'OAUTH_AUTH_SUCCESS' : 'OAUTH_AUTH_ERROR',
    provider: 'deriv',
    success: params.success,
    message: params.message,
    destination: cleanDest,
    activeLoginId: params.activeLoginId || null,
    correlationId: params.correlationId || null,
  });
  const safeRedirectTarget = JSON.stringify(redirectTarget);
  const safeTargetOrigin = JSON.stringify(params.targetOrigin || '*');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>QUANTIS — Deriv Authorization</title>
  <style>
    body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#0B0E11; color:#F5F7FA; display:flex; align-items:center; justify-content:center; min-height:100vh; }
    .card { max-width:440px; width:90%; background:#12161C; border:1px solid #222834; border-radius:12px; padding:28px; text-align:center; }
    h1 { margin:0 0 8px; font-size:18px; font-weight:600; }
    p { margin:0 0 16px; font-size:14px; color:#9CA3AF; line-height:1.5; }
    .cid { font-family: monospace; font-size:11px; color:#6B7280; margin-bottom:18px; }
    .btn { display:inline-block; background:#00B894; color:#0B0E11; text-decoration:none; font-weight:600; font-size:14px; padding:10px 18px; border-radius:8px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${params.success ? 'Deriv Account Connected' : 'Authorization Incomplete'}</h1>
    <p>${params.message.replace(/[<>&"]/g, '')}</p>
    ${params.correlationId ? `<div class="cid">Reference: ${params.correlationId.replace(/[^a-zA-Z0-9_-]/g, '')}</div>` : ''}
    <a class="btn" href=${safeRedirectTarget}>Return to QUANTIS</a>
  </div>
  <script>
    (function () {
      var payload = ${safePayload};
      try {
        if (window.opener && !window.opener.closed) {
          try {
            window.opener.postMessage(payload, ${safeTargetOrigin});
          } catch (inner) {
            window.opener.postMessage(payload, '*');
          }
          setTimeout(function () { window.close(); }, 300);
          return;
        }
      } catch (e) {}
      setTimeout(function () { window.location.replace(${safeRedirectTarget}); }, 650);
    })();
  </script>
</body>
</html>`;
}
