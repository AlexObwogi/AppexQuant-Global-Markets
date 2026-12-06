import crypto from 'crypto';
import type {
  AttributionParams,
  DerivAccountInfo,
  DerivConnectionStatus,
  SafeDerivConnection,
  UserRole,
} from '../../shared/types.ts';
import {
  generateId,
  generateOpaqueToken,
  sha256Hex,
  timingSafeEqualStrings,
} from '../services/crypto.ts';
import {
  store,
  type StoredAuthUser,
  type StoredOAuthTransaction,
  type StoredSession,
} from '../store/persistence.ts';
import { resolveDerivOAuthScopes } from './scopes.ts';
import {
  parseDerivNicknamePayload,
  parseDerivOptionsAccountsPayload,
} from './schemas.ts';
import { getPrismaClient, reportPrismaError } from '../../lib/db/client.ts';
import {
  findUserIdByDerivAccountsInPrisma,
  findUserIdByDerivSubInPrisma,
  sanitizeStoredUserText,
  saveAttributionToPrisma,
  syncUserToPrisma,
} from '../../lib/db/prismaRepo.ts';
import { getRealExecutionSocketHealth, getRealMarketFeedHealth } from './statusRegistry.ts';
import { logger } from '../services/logger.ts';

export interface DerivOAuthConfig {
  clientId: string;
  tokenEndpointAuthMethod: 'none';
  authUrl: string;
  tokenUrl: string;
  apiRootUrl: string;
  apiBaseUrl: string;
  scopes: string;
  scopeList: string[];
  droppedLegacyScopes: string[];
  redirectUri: string;
  affiliateToken?: string;
  utmMedium?: string;
}

export class DerivOAuthFlowError extends Error {
  public readonly code: string;
  public readonly correlationId: string;

  constructor(code: string, correlationId: string, message: string) {
    super(message);
    this.name = 'DerivOAuthFlowError';
    this.code = code;
    this.correlationId = correlationId;
  }
}

export function normalizeDerivApiRoot(raw?: string): string {
  const clean = (raw || 'https://api.derivws.com').trim().replace(/\/+$/, '');
  return clean.replace(/\/trading\/v1\/options$/i, '');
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

export function getDerivOAuthConfig(requestOrigin?: string): DerivOAuthConfig {
  const clientId = (
    process.env.DERIV_CLIENT_ID ||
    process.env.DERIV_APP_ID ||
    process.env.VITE_DERIV_APP_ID ||
    ''
  ).trim();
  const authUrl = (process.env.DERIV_AUTH_URL || 'https://auth.deriv.com/oauth2/auth').trim();
  const tokenUrl = (process.env.DERIV_TOKEN_URL || 'https://auth.deriv.com/oauth2/token').trim();
  const apiRootUrl = normalizeDerivApiRoot(process.env.DERIV_API_BASE_URL);
  const apiBaseUrl = `${apiRootUrl}/trading/v1/options`;

  // End-user OAuth flows strictly exclude application_read
  const resolvedScopes = resolveDerivOAuthScopes(process.env.DERIV_OAUTH_SCOPES, {
    allowApplicationRead: false,
  });

  const affiliateToken = process.env.DERIV_AFFILIATE_TOKEN?.trim() || undefined;
  const utmMedium = process.env.DERIV_UTM_MEDIUM?.trim() || undefined;

  const configuredRedirect = process.env.DERIV_REDIRECT_URI?.trim() || process.env.VITE_REDIRECT_URI?.trim();
  const fallbackOrigin =
    normalizeOrigin(requestOrigin) ||
    normalizeOrigin(process.env.APP_URL) ||
    normalizeOrigin(process.env.NEXT_PUBLIC_SITE_URL) ||
    'http://localhost:3000';

  const redirectUri = configuredRedirect || `${fallbackOrigin}/api/auth/deriv/callback`;

  return {
    clientId,
    tokenEndpointAuthMethod: 'none',
    authUrl,
    tokenUrl,
    apiRootUrl,
    apiBaseUrl,
    scopes: resolvedScopes.scopeString,
    scopeList: resolvedScopes.scopes,
    droppedLegacyScopes: resolvedScopes.droppedScopes,
    redirectUri,
    affiliateToken,
    utmMedium,
  };
}

export function isDerivOAuthConfigured(): boolean {
  return Boolean(getDerivOAuthConfig().clientId);
}

export function isAllowedRedirectUri(candidate: string): boolean {
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return parsed.pathname.replace(/\/+$/, '') === '/api/auth/deriv/callback';
  } catch {
    return false;
  }
}

function createPkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(48).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

export function sanitizeDestinationPath(raw?: string, fallback = '/app'): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('://')) {
    return trimmed;
  }
  return fallback;
}

function pickSinglePartnerParam(attribution?: AttributionParams): [string, string] | null {
  if (!attribution) return null;
  const order: Array<keyof AttributionParams> = ['affiliate_token', 't', 'sidc', 'sidi', 'ca'];
  for (const key of order) {
    const val = attribution[key]?.trim();
    if (val) return [key, val];
  }
  return null;
}

export async function initiateDerivOAuthAsync(params: {
  origin: string;
  userId?: string;
  action?: 'connect' | 'signup';
  destination?: string;
  attribution?: AttributionParams;
}): Promise<{
  configured: boolean;
  authorizationUrl?: string;
  state?: string;
  browserBindSecret?: string;
  correlationId: string;
  redirectUri: string;
  scopes?: string;
  error?: string;
}> {
  const correlationId = generateId('oauth');
  const action: 'connect' | 'signup' = params.action === 'signup' ? 'signup' : 'connect';
  const cfg = getDerivOAuthConfig(params.origin);

  if (!cfg.clientId) {
    store.addOAuthAttempt({
      correlationId,
      userId: params.userId,
      action,
      stage: 'FAILED',
      success: false,
      errorCode: 'DERIV_NOT_CONFIGURED',
      errorMessage: 'DERIV_CLIENT_ID is not configured on the server.',
      redirectUri: cfg.redirectUri,
      createdAt: new Date().toISOString(),
    });
    return {
      configured: false,
      correlationId,
      redirectUri: cfg.redirectUri,
      error: 'DERIV_CLIENT_ID is not configured on the server.',
    };
  }

  if (!isAllowedRedirectUri(cfg.redirectUri)) {
    store.addOAuthAttempt({
      correlationId,
      userId: params.userId,
      action,
      stage: 'FAILED',
      success: false,
      errorCode: 'INVALID_REDIRECT_URI',
      errorMessage: 'Configured redirect URI must point to /api/auth/deriv/callback.',
      redirectUri: cfg.redirectUri,
      createdAt: new Date().toISOString(),
    });
    return {
      configured: true,
      correlationId,
      redirectUri: cfg.redirectUri,
      error: 'Configured redirect URI must point to /api/auth/deriv/callback.',
    };
  }

  const state = crypto.randomBytes(24).toString('base64url');
  const stateHash = sha256Hex(state);
  const browserBindSecret = generateOpaqueToken(24);
  const browserBindHash = sha256Hex(browserBindSecret);
  const { codeVerifier, codeChallenge } = createPkcePair();
  const destination = sanitizeDestinationPath(
    params.destination,
    params.userId ? '/app/connections' : '/app'
  );

  const userAttr = params.userId ? store.getUserAttribution(params.userId)?.firstTouch : undefined;
  const mergedAttribution: AttributionParams | undefined =
    action === 'signup'
      ? {
          affiliate_token:
            params.attribution?.affiliate_token || userAttr?.affiliate_token || cfg.affiliateToken,
          t: params.attribution?.t || userAttr?.t,
          sidc: params.attribution?.sidc || userAttr?.sidc,
          sidi: params.attribution?.sidi || userAttr?.sidi,
          ca: params.attribution?.ca || userAttr?.ca,
          utm_source: params.attribution?.utm_source || userAttr?.utm_source || 'quantis',
          utm_medium:
            params.attribution?.utm_medium || userAttr?.utm_medium || cfg.utmMedium || 'partner_app',
          utm_campaign: params.attribution?.utm_campaign || userAttr?.utm_campaign,
        }
      : params.attribution;

  const now = Date.now();
  const txRecord: StoredOAuthTransaction = {
    stateHash,
    correlationId,
    codeVerifier,
    redirectUri: cfg.redirectUri,
    origin: normalizeOrigin(params.origin) || undefined,
    action,
    destination,
    userId: params.userId,
    browserBindHash,
    status: 'PENDING',
    attribution: mergedAttribution,
    createdAt: now,
    expiresAt: now + 10 * 60 * 1000,
  };

  await store.saveOAuthTransactionAsync(txRecord);

  if (params.userId && action === 'signup') {
    store.updateDerivPartnerReferral(params.userId, {
      initiatedAt: new Date(now).toISOString(),
      status: 'INITIATED',
      affiliateTokenPresent: Boolean(pickSinglePartnerParam(mergedAttribution)),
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

  if (action === 'signup') {
    url.searchParams.set('prompt', 'registration');
    const singlePartner = pickSinglePartnerParam(mergedAttribution);
    if (singlePartner) {
      url.searchParams.set(singlePartner[0], singlePartner[1]);
    }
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
    browserBindSecret,
    correlationId,
    redirectUri: cfg.redirectUri,
    scopes: cfg.scopes,
  };
}

const MAX_CONCURRENT_DERIV_ACCOUNT_FETCHES = 5;
let activeDerivAccountFetches = 0;
const derivAccountFetchWaiters: Array<() => void> = [];

async function runWithDerivAccountConcurrencyCap<T>(fn: () => Promise<T>): Promise<T> {
  if (activeDerivAccountFetches >= MAX_CONCURRENT_DERIV_ACCOUNT_FETCHES) {
    await new Promise<void>((resolve) => derivAccountFetchWaiters.push(resolve));
  }
  activeDerivAccountFetches += 1;
  try {
    return await fn();
  } finally {
    activeDerivAccountFetches -= 1;
    const next = derivAccountFetchWaiters.shift();
    if (next) next();
  }
}

export class DerivApiAuthError extends Error {
  public readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'DerivApiAuthError';
    this.status = status;
  }
}

export async function fetchDerivAccountsFromApi(
  accessToken: string,
  apiBaseUrl: string,
  existingActiveLoginId?: string | null
): Promise<DerivAccountInfo[]> {
  return runWithDerivAccountConcurrencyCap(async () => {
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

        if (resp.status === 401 || resp.status === 403) {
          throw new DerivApiAuthError(
            resp.status,
            `Deriv rejected OAuth token (${resp.status}); reauthorization required.`
          );
        }

        if (resp.status === 429) {
          const retryAfterSec = Number(resp.headers.get('retry-after') || '0');
          const waitMs =
            Number.isFinite(retryAfterSec) && retryAfterSec > 0
              ? Math.min(5000, retryAfterSec * 1000)
              : 1500 * (attempt + 1);
          lastError = new Error('Deriv API rate limit (429) temporarily reached while syncing accounts.');
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, waitMs));
            continue;
          }
          throw lastError;
        }

        if (!resp.ok) {
          const err = new Error(`Deriv account discovery failed (${resp.status}): ${resp.statusText}`);
          if (resp.status >= 500 && attempt === 0) {
            lastError = err;
            await new Promise((r) => setTimeout(r, 400));
            continue;
          }
          throw err;
        }

        const json = (await resp.json()) as unknown;
        const parsed = parseDerivOptionsAccountsPayload(json, existingActiveLoginId);
        return parsed.accounts;
      } catch (err: unknown) {
        if (err instanceof DerivApiAuthError) throw err;
        lastError = err instanceof Error ? err : new Error('Deriv account discovery network error.');
        if (attempt === 0 && !lastError.message.includes('(429)')) {
          await new Promise((r) => setTimeout(r, 400));
          continue;
        }
      }
    }
    throw lastError || new Error('Deriv account discovery failed.');
  });
}

export async function fetchDerivNicknameFromApi(
  accessToken: string,
  apiRootUrl: string
): Promise<{ nickname: string | null; externalReferenceId: string | null }> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const resp = await fetch(`${apiRootUrl}/account/v1/nickname`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));

    if (!resp.ok) {
      return { nickname: null, externalReferenceId: null };
    }
    const payload = (await resp.json()) as unknown;
    return parseDerivNicknamePayload(payload);
  } catch {
    return { nickname: null, externalReferenceId: null };
  }
}

interface CachedOidcJwks {
  keys: Array<Record<string, unknown>>;
  issuer?: string;
  fetchedAt: number;
}

let oidcJwksCache: CachedOidcJwks | null = null;

async function verifyIdTokenClaims(
  idToken: string | undefined,
  authUrl: string,
  clientId: string
): Promise<{
  verified: boolean;
  sub: string | null;
  email: string | null;
  country: string | null;
  name: string | null;
}> {
  if (!idToken || typeof idToken !== 'string') {
    return { verified: false, sub: null, email: null, country: null, name: null };
  }
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    return { verified: false, sub: null, email: null, country: null, name: null };
  }

  let header: { alg?: string; kid?: string };
  let payload: Record<string, unknown>;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
  } catch {
    return { verified: false, sub: null, email: null, country: null, name: null };
  }

  // Attempt OIDC JWKS verification (cached 1h)
  let signatureVerified = false;
  if (!process.env.VITEST && process.env.NODE_ENV !== 'test') {
    try {
      if (!oidcJwksCache || Date.now() - oidcJwksCache.fetchedAt > 3600_000) {
        const wellKnownUrl = new URL('/.well-known/openid-configuration', authUrl).toString();
        const cfgResp = await fetch(wellKnownUrl, { signal: AbortSignal.timeout(2000) });
        if (cfgResp.ok) {
          const cfgJson = (await cfgResp.json()) as { jwks_uri?: string; issuer?: string };
          if (cfgJson.jwks_uri) {
            const jwksResp = await fetch(cfgJson.jwks_uri, { signal: AbortSignal.timeout(2000) });
            if (jwksResp.ok) {
              const jwksJson = (await jwksResp.json()) as { keys?: Array<Record<string, unknown>> };
              if (Array.isArray(jwksJson.keys)) {
                oidcJwksCache = {
                  keys: jwksJson.keys,
                  issuer: cfgJson.issuer,
                  fetchedAt: Date.now(),
                };
              }
            }
          }
        }
      }

      if (oidcJwksCache?.keys?.length) {
        const jwk =
          oidcJwksCache.keys.find((k) => !header.kid || k.kid === header.kid) ||
          oidcJwksCache.keys[0];
        if (jwk) {
          const keyObj = crypto.createPublicKey({ key: jwk as crypto.JsonWebKey, format: 'jwk' });
          const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8');
          const signature = Buffer.from(parts[2], 'base64url');
          const alg = header.alg === 'ES256' ? 'sha256' : 'RSA-SHA256';
          signatureVerified = crypto.verify(alg, signingInput, keyObj, signature);
        }
      }
    } catch {
      signatureVerified = false;
    }
  }

  if (!signatureVerified) {
    return { verified: false, sub: null, email: null, country: null, name: null };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp === 'number' && payload.exp < nowSec - 30) {
    return { verified: false, sub: null, email: null, country: null, name: null };
  }
  const aud = payload.aud;
  const audMatches =
    !aud ||
    aud === clientId ||
    (Array.isArray(aud) && aud.includes(clientId));
  if (!audMatches) {
    return { verified: false, sub: null, email: null, country: null, name: null };
  }

  const sub = typeof payload.sub === 'string' && payload.sub.trim() ? payload.sub.trim() : null;
  const rawEmail = typeof payload.email === 'string' && payload.email.includes('@') ? payload.email.trim().toLowerCase() : null;
  const rawCountry = typeof payload.country === 'string' && payload.country.trim() ? payload.country.trim().toUpperCase().slice(0, 8) : null;
  const rawName = typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : null;

  return { verified: true, sub, email: rawEmail, country: rawCountry, name: rawName };
}

function getDerivAdminLoginIdAllowList(): Set<string> {
  return new Set(
    (process.env.DERIV_ADMIN_LOGIN_IDS || '')
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean)
  );
}

function isDerivUserAdmin(loginIds: string[]): boolean {
  const allowList = getDerivAdminLoginIdAllowList();
  if (allowList.size === 0) return false;
  return loginIds.some((id) => allowList.has(id.trim().toUpperCase()));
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
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({}),
  });

  if (resp.status === 401 || resp.status === 403) {
    throw new DerivApiAuthError(resp.status, `Deriv OTP mint unauthorized (${resp.status}).`);
  }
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

export interface ExchangeDerivCallbackResult {
  idempotentReplay: boolean;
  userId: string;
  user: StoredAuthUser;
  session: StoredSession;
  isNewUser: boolean;
  action: 'connect' | 'signup';
  destination: string;
  correlationId: string;
  origin?: string;
  connection: SafeDerivConnection;
}

export async function exchangeDerivAuthorizationCode(params: {
  code: string;
  state: string;
  origin: string;
  browserBindSecret?: string;
  existingSessionId?: string;
  fallbackUserId?: string;
  ipHash?: string | null;
  userAgentHash?: string | null;
}): Promise<ExchangeDerivCallbackResult> {
  if (!params.state || !params.code) {
    const cid = generateId('oauth');
    throw new DerivOAuthFlowError(
      'MISSING_PARAMS',
      cid,
      'Missing Deriv authorization code or state parameter.'
    );
  }

  const stateHash = sha256Hex(params.state);
  const claim = await store.claimOAuthTransactionAsync(stateHash);

  if (claim.outcome === 'NOT_FOUND') {
    const cid = generateId('oauth');
    store.addOAuthAttempt({
      correlationId: cid,
      userId: params.fallbackUserId,
      action: 'connect',
      stage: 'FAILED',
      success: false,
      errorCode: 'INVALID_OR_EXPIRED_STATE',
      errorMessage: 'OAuth state hash not found.',
      redirectUri: params.origin,
      createdAt: new Date().toISOString(),
    });
    throw new DerivOAuthFlowError(
      'INVALID_OR_EXPIRED_STATE',
      cid,
      'OAuth state token is invalid or expired. Please restart sign-in.'
    );
  }

  if (claim.outcome === 'EXPIRED') {
    store.addOAuthAttempt({
      correlationId: claim.tx.correlationId,
      userId: claim.tx.userId || params.fallbackUserId,
      action: claim.tx.action,
      stage: 'FAILED',
      success: false,
      errorCode: 'STATE_EXPIRED',
      errorMessage: 'OAuth transaction exceeded the 10-minute TTL.',
      redirectUri: claim.tx.redirectUri,
      createdAt: new Date().toISOString(),
    });
    throw new DerivOAuthFlowError(
      'STATE_EXPIRED',
      claim.tx.correlationId,
      'Sign-in session timed out before completion. Please try again.'
    );
  }

  if (claim.outcome === 'ALREADY_SUCCESS') {
    const tx = claim.tx;
    const withinReplayWindow =
      Boolean(tx.completedAt) && Date.now() - (tx.completedAt || 0) <= 2 * 60 * 1000;
    const sessionMatches =
      Boolean(params.existingSessionId) &&
      Boolean(tx.sessionId) &&
      timingSafeEqualStrings(params.existingSessionId!, tx.sessionId!);

    if (withinReplayWindow && sessionMatches && params.existingSessionId) {
      const validSession = await store.validateSessionAsync(params.existingSessionId);
      if (validSession) {
        await hydrateUserFromPrisma(validSession.userId);
        const existingUser = store.findUserById(validSession.userId);
        if (existingUser) {
          return {
            idempotentReplay: true,
            userId: existingUser.id,
            user: existingUser,
            session: validSession,
            isNewUser: false,
            action: tx.action,
            destination: tx.destination,
            correlationId: tx.correlationId,
            origin: tx.origin,
            connection: getSafeDerivConnection(existingUser.id, params.origin),
          };
        }
      }
    }

    store.addOAuthAttempt({
      correlationId: tx.correlationId,
      userId: tx.userId || params.fallbackUserId,
      action: tx.action,
      stage: 'FAILED',
      success: false,
      errorCode: 'REPLAY_BLOCKED',
      errorMessage: 'OAuth state parameter was already consumed.',
      redirectUri: tx.redirectUri,
      createdAt: new Date().toISOString(),
    });
    throw new DerivOAuthFlowError(
      'REPLAY_BLOCKED',
      tx.correlationId,
      'This authorization callback was already used.'
    );
  }

  if (claim.outcome === 'REPLAY_BLOCKED') {
    store.addOAuthAttempt({
      correlationId: claim.tx.correlationId,
      userId: claim.tx.userId || params.fallbackUserId,
      action: claim.tx.action,
      stage: 'FAILED',
      success: false,
      errorCode: 'REPLAY_BLOCKED',
      errorMessage: 'OAuth state parameter was already consumed or invalidated.',
      redirectUri: claim.tx.redirectUri,
      createdAt: new Date().toISOString(),
    });
    throw new DerivOAuthFlowError(
      'REPLAY_BLOCKED',
      claim.tx.correlationId,
      'OAuth authorization state was already used or cancelled.'
    );
  }

  const tx = claim.tx;

  // Verify pre-login HttpOnly browser-binding cookie
  const presentedBindHash = params.browserBindSecret ? sha256Hex(params.browserBindSecret) : null;
  if (!tx.browserBindHash || !presentedBindHash || !timingSafeEqualStrings(presentedBindHash, tx.browserBindHash)) {
    await store.completeOAuthTransactionAsync(stateHash, { status: 'FAILED' });
    store.addOAuthAttempt({
      correlationId: tx.correlationId,
      userId: tx.userId || params.fallbackUserId,
      action: tx.action,
      stage: 'FAILED',
      success: false,
      errorCode: 'BROWSER_BIND_MISMATCH',
      errorMessage: 'Browser session binding cookie missing or mismatched.',
      redirectUri: tx.redirectUri,
      createdAt: new Date().toISOString(),
    });
    throw new DerivOAuthFlowError(
      'BROWSER_BIND_MISMATCH',
      tx.correlationId,
      'Browser verification failed. Ensure cookies are enabled and start login from the same browser tab.'
    );
  }

  const cfg = getDerivOAuthConfig(params.origin);
  if (!cfg.clientId) {
    await store.completeOAuthTransactionAsync(stateHash, { status: 'FAILED' });
    throw new DerivOAuthFlowError('DERIV_NOT_CONFIGURED', tx.correlationId, 'DERIV_CLIENT_ID is missing.');
  }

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
        safeMessage = `Deriv OAuth rejected authorization (${parsed.error || tokenResp.status}): ${parsed.error_description || 'Verify client_id, PKCE verifier, and registered redirect_uri.'}`;
      }
    } catch {
      if (rawDetail) safeMessage = `Deriv OAuth token exchange failed (${tokenResp.status}).`;
    }
    await store.completeOAuthTransactionAsync(stateHash, { status: 'FAILED' });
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
    throw new DerivOAuthFlowError('TOKEN_EXCHANGE_FAILED', tx.correlationId, safeMessage);
  }

  const tokenJson = (await tokenResp.json()) as {
    access_token?: string;
    refresh_token?: string;
    id_token?: string;
    expires_in?: number;
    token_type?: string;
    scope?: string;
  };

  if (!tokenJson.access_token) {
    await store.completeOAuthTransactionAsync(stateHash, { status: 'FAILED' });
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
    throw new DerivOAuthFlowError(
      'MISSING_ACCESS_TOKEN',
      tx.correlationId,
      'Deriv OAuth token response omitted access_token.'
    );
  }

  const idClaims = await verifyIdTokenClaims(tokenJson.id_token, cfg.authUrl, cfg.clientId);
  logger.info('Deriv OAuth token exchange response flags', {
    correlationId: tx.correlationId,
    hasIdToken: Boolean(tokenJson.id_token),
    hasSub: Boolean(idClaims.sub),
    hasExpiresIn: typeof tokenJson.expires_in === 'number' && Number.isFinite(tokenJson.expires_in),
    hasRefreshToken: Boolean(tokenJson.refresh_token),
  });

  let accounts: DerivAccountInfo[];
  try {
    accounts = await fetchDerivAccountsFromApi(tokenJson.access_token, cfg.apiBaseUrl);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Account discovery failed.';
    await store.completeOAuthTransactionAsync(stateHash, { status: 'FAILED' });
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
    throw new DerivOAuthFlowError('ACCOUNT_DISCOVERY_FAILED', tx.correlationId, msg);
  }

  if (accounts.length === 0) {
    await store.completeOAuthTransactionAsync(stateHash, { status: 'FAILED' });
    store.addOAuthAttempt({
      correlationId: tx.correlationId,
      userId: tx.userId || params.fallbackUserId,
      action: tx.action,
      stage: 'FAILED',
      success: false,
      errorCode: 'ZERO_ACCOUNTS',
      errorMessage: 'Deriv returned zero options trading accounts.',
      redirectUri: tx.redirectUri,
      createdAt: new Date().toISOString(),
    });
    throw new DerivOAuthFlowError(
      'ZERO_ACCOUNTS',
      tx.correlationId,
      'Deriv returned zero options trading accounts for this authorization.'
    );
  }

  const nicknameResult = await fetchDerivNicknameFromApi(tokenJson.access_token, cfg.apiRootUrl);

  const sortedAccounts = [...accounts].sort((a, b) => {
    if (a.accountType === 'real' && b.accountType !== 'real') return -1;
    if (b.accountType === 'real' && a.accountType !== 'real') return 1;
    if (a.status === 'ACTIVE' && b.status !== 'ACTIVE') return -1;
    if (b.status === 'ACTIVE' && a.status !== 'ACTIVE') return 1;
    return 0;
  });

  const preferred =
    sortedAccounts.find((a) => a.accountType === 'real' && a.status === 'ACTIVE') ||
    sortedAccounts.find((a) => a.accountType === 'real') ||
    sortedAccounts[0];
  const mappedAccounts = sortedAccounts.map((a) => ({
    ...a,
    isActive: a.loginId === preferred.loginId,
  }));
  const allLoginIds = mappedAccounts.map((a) => a.loginId);
  const adminMatched = isDerivUserAdmin(allLoginIds);

  // Match authenticated QUANTIS user -> derivSub -> overlapping Deriv account_id -> new Profile
  let targetUserId = tx.userId || params.fallbackUserId;
  let user = targetUserId ? store.findUserById(targetUserId) : undefined;
  if (!user && targetUserId) {
    await hydrateUserFromPrisma(targetUserId);
    user = store.findUserById(targetUserId);
  }
  let isNewUser = false;

  if (!user && idClaims.sub) {
    const matchedBySub = await store.findUserByDerivSubAsync(idClaims.sub);
    if (matchedBySub) {
      user = matchedBySub;
      targetUserId = matchedBySub.id;
    }
  }

  if (!user) {
    const matchedUserId =
      store.findUserIdByDerivAccounts(allLoginIds) ||
      (await findUserIdByDerivAccountsInPrisma(allLoginIds));
    if (matchedUserId) {
      await hydrateUserFromPrisma(matchedUserId);
      user = store.findUserById(matchedUserId);
      targetUserId = matchedUserId;
    }
  }

  const displayName = nicknameResult.nickname || idClaims.name || preferred.loginId;

  if (!user) {
    isNewUser = true;
    const now = new Date().toISOString();
    const newId = generateId('usr');
    const role: UserRole = adminMatched ? 'SUPER_ADMIN' : 'USER';

    user = await store.upsertUserAsync({
      id: newId,
      derivSub: idClaims.sub ?? null,
      email: idClaims.email ?? null,
      fullName: displayName,
      role,
      status: 'ACTIVE',
      country: idClaims.country ?? null,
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
    const cleanedExistingName = sanitizeStoredUserText(user.fullName, 'fullName');
    const cleanedExistingEmail = sanitizeStoredUserText(user.email, 'email');
    const cleanedExistingCountry = sanitizeStoredUserText(user.country, 'country');
    const nextRole: UserRole =
      adminMatched && user.role === 'USER' ? 'SUPER_ADMIN' : user.role;

    user = await store.upsertUserAsync({
      ...user,
      derivSub: user.derivSub || idClaims.sub || null,
      email: cleanedExistingEmail || idClaims.email || null,
      fullName: nicknameResult.nickname || idClaims.name || cleanedExistingName || preferred.loginId,
      country: cleanedExistingCountry || idClaims.country || null,
      role: nextRole,
      lastLoginAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }

  const expiresInSeconds =
    typeof tokenJson.expires_in === 'number' &&
    Number.isFinite(tokenJson.expires_in) &&
    tokenJson.expires_in > 0
      ? tokenJson.expires_in
      : null;
  const expiresAt = expiresInSeconds
    ? new Date(Date.now() + expiresInSeconds * 1000).toISOString()
    : null;

  const scopes = tokenJson.scope
    ? resolveDerivOAuthScopes(tokenJson.scope, { allowApplicationRead: true }).scopes
    : cfg.scopeList;

  store.setDerivConnection({
    userId: targetUserId,
    primaryLoginId: mappedAccounts[0].loginId,
    activeLoginId: preferred.loginId,
    accessToken: tokenJson.access_token,
    refreshToken: null,
    scopes,
    status: 'CONNECTED',
    expiresAt,
    lastSyncedAt: new Date().toISOString(),
    lastError: null,
    lastCorrelationId: tx.correlationId,
    redirectUri: tx.redirectUri,
    accounts: mappedAccounts,
  });

  await syncDerivToPrisma(targetUserId);

  // Rotate any prior session and create a fresh Postgres-backed opaque session capped by Deriv expires_in
  if (params.existingSessionId) {
    await store.revokeSessionAsync(params.existingSessionId);
  }
  const nowMs = Date.now();
  const maxSessionTtlMs = 24 * 60 * 60 * 1000;
  const sessionTtlMs = expiresInSeconds
    ? Math.min(maxSessionTtlMs, Math.max(60_000, expiresInSeconds * 1000))
    : 12 * 60 * 60 * 1000;

  const session: StoredSession = {
    id: generateOpaqueToken(32),
    userId: targetUserId,
    csrfToken: generateOpaqueToken(24),
    createdAt: new Date(nowMs).toISOString(),
    lastSeenAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + sessionTtlMs).toISOString(),
    ipHash: params.ipHash ?? null,
    userAgentHash: params.userAgentHash ?? null,
    revokedAt: null,
  };
  await store.createSessionAsync(session);

  await store.completeOAuthTransactionAsync(stateHash, {
    status: 'SUCCESS',
    sessionId: session.id,
    userId: targetUserId,
  });

  if (tx.action === 'signup') {
    store.updateDerivPartnerReferral(targetUserId, {
      initiatedAt: new Date(tx.createdAt).toISOString(),
      completedAt: new Date().toISOString(),
      loginId: preferred.loginId,
      status: 'CONNECTED',
      affiliateTokenPresent: Boolean(pickSinglePartnerParam(tx.attribution)),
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
    idempotentReplay: false,
    userId: targetUserId,
    user,
    session,
    isNewUser,
    action: tx.action,
    destination: tx.destination,
    correlationId: tx.correlationId,
    origin: tx.origin,
    connection: getSafeDerivConnection(targetUserId, params.origin),
  };
}

const lastDerivPrismaSyncAt = new Map<string, number>();

export async function syncDerivToPrisma(userId: string): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    const user = store.findUserById(userId);
    const conn = store.getDerivConnection(userId);
    if (!user || !conn) return;

    await syncUserToPrisma(user);

    const activeLoginIds = conn.accounts.map((a) => a.loginId);
    await prisma.$transaction(async (trx) => {
      await trx.derivConnection.upsert({
        where: {
          userId_primaryLoginId: {
            userId: user.id,
            primaryLoginId: conn.primaryLoginId,
          },
        },
        create: {
          userId: user.id,
          primaryLoginId: conn.primaryLoginId,
          activeLoginId: conn.activeLoginId,
          encryptedToken: conn.encryptedAccessToken,
          encryptedRefresh: conn.encryptedRefreshToken ?? null,
          scopes: conn.scopes,
          status: conn.status,
          expiresAt: conn.expiresAt ? new Date(conn.expiresAt) : null,
          lastSyncedAt: new Date(conn.lastSyncedAt),
          lastError: conn.lastError ?? null,
          lastCorrelationId: conn.lastCorrelationId ?? null,
          redirectUri: conn.redirectUri ?? null,
        },
        update: {
          activeLoginId: conn.activeLoginId,
          encryptedToken: conn.encryptedAccessToken,
          ...(conn.encryptedRefreshToken !== undefined
            ? { encryptedRefresh: conn.encryptedRefreshToken }
            : {}),
          scopes: conn.scopes,
          status: conn.status,
          expiresAt: conn.expiresAt ? new Date(conn.expiresAt) : null,
          lastSyncedAt: new Date(conn.lastSyncedAt),
          lastError: conn.lastError ?? null,
          lastCorrelationId: conn.lastCorrelationId ?? null,
          redirectUri: conn.redirectUri ?? null,
        },
      });

      await trx.derivConnection.deleteMany({
        where: {
          userId: user.id,
          primaryLoginId: { not: conn.primaryLoginId },
        },
      });

      if (activeLoginIds.length === 0) {
        await trx.derivAccount.deleteMany({
          where: { userId: user.id },
        });
      } else {
        await trx.derivAccount.deleteMany({
          where: {
            userId: user.id,
            loginId: { notIn: activeLoginIds },
          },
        });
      }

      for (const acc of conn.accounts) {
        await trx.derivAccount.upsert({
          where: {
            userId_loginId: {
              userId: user.id,
              loginId: acc.loginId,
            },
          },
          create: {
            userId: user.id,
            loginId: acc.loginId,
            accountType: acc.accountType,
            currency: acc.currency,
            balance: acc.balance,
            isActive: acc.isActive,
            status: acc.status,
            landingCompany: acc.landingCompany,
            lastSyncedAt: acc.lastSyncedAt ? new Date(acc.lastSyncedAt) : new Date(),
          },
          update: {
            accountType: acc.accountType,
            currency: acc.currency,
            balance: acc.balance,
            isActive: acc.isActive,
            status: acc.status,
            landingCompany: acc.landingCompany,
            lastSyncedAt: acc.lastSyncedAt ? new Date(acc.lastSyncedAt) : new Date(),
          },
        });
      }
    });

    lastDerivPrismaSyncAt.set(userId, Date.now());

    const attr = store.getUserAttribution(userId);
    if (attr) {
      await saveAttributionToPrisma(attr);
    }
  } catch (err: unknown) {
    reportPrismaError('Failed to sync Deriv connection to Prisma', err, { userId });
  }
}

export async function hydrateUserFromPrisma(userId: string): Promise<boolean> {
  if (!userId) return false;
  if (store.findUserById(userId) && store.getDerivConnection(userId)) return true;
  const hydratedWorkspace = await store.hydrateWorkspaceFromPrisma(userId);
  const prisma = getPrismaClient();
  if (!prisma) return hydratedWorkspace;
  try {
    const profile = await prisma.profile.findUnique({
      where: { id: userId },
      include: {
        derivConnections: {
          orderBy: { lastSyncedAt: 'desc' },
          take: 1,
        },
        derivAccounts: true,
      },
    });
    if (!profile || profile.status === 'DELETED') return false;

    const latestConn = profile.derivConnections[0];
    const mappedAccounts: DerivAccountInfo[] = profile.derivAccounts.map((acc) => ({
      loginId: acc.loginId,
      accountType:
        acc.accountType === 'real' || acc.accountType === 'demo' ? acc.accountType : null,
      currency: acc.currency ?? null,
      balance: acc.balance !== null && acc.balance !== undefined ? Number(acc.balance) : null,
      landingCompany: acc.landingCompany ?? null,
      status:
        acc.status === 'ACTIVE' || acc.status === 'INACTIVE' || acc.status === 'DISABLED'
          ? acc.status
          : null,
      isActive: acc.isActive,
      lastSyncedAt:
        acc.lastSyncedAt?.toISOString() ||
        latestConn?.lastSyncedAt?.toISOString() ||
        new Date().toISOString(),
    }));
    const activeAccount = mappedAccounts.find((a) => a.isActive) || mappedAccounts[0];

    store.upsertUser({
      id: profile.id,
      derivSub: profile.derivSub ?? null,
      email: sanitizeStoredUserText(profile.email, 'email'),
      fullName: sanitizeStoredUserText(profile.fullName, 'fullName'),
      role: profile.role as UserRole,
      status: profile.status as 'ACTIVE' | 'SUSPENDED' | 'PENDING_VERIFICATION' | 'DELETED',
      country: sanitizeStoredUserText(profile.country, 'country'),
      createdAt: profile.createdAt.toISOString(),
      updatedAt: profile.updatedAt.toISOString(),
      lastLoginAt: profile.lastLoginAt?.toISOString(),
    });

    if (latestConn) {
      store.hydrateDerivConnection({
        userId: profile.id,
        primaryLoginId: latestConn.primaryLoginId,
        activeLoginId:
          latestConn.activeLoginId || activeAccount?.loginId || latestConn.primaryLoginId,
        encryptedAccessToken: latestConn.encryptedToken,
        encryptedRefreshToken: latestConn.encryptedRefresh ?? null,
        scopes: latestConn.scopes,
        status: latestConn.status as DerivConnectionStatus,
        expiresAt: latestConn.expiresAt ? latestConn.expiresAt.toISOString() : null,
        lastSyncedAt: latestConn.lastSyncedAt
          ? latestConn.lastSyncedAt.toISOString()
          : new Date().toISOString(),
        lastError: latestConn.lastError ?? null,
        lastCorrelationId: latestConn.lastCorrelationId ?? null,
        redirectUri: latestConn.redirectUri ?? undefined,
        accounts: mappedAccounts,
      });
    }
    return true;
  } catch (err: unknown) {
    reportPrismaError('Failed to hydrate user from Prisma', err, { userId });
    return hydratedWorkspace;
  }
}

export async function deleteDerivFromPrisma(userId: string): Promise<void> {
  const prisma = getPrismaClient();
  if (!prisma) return;
  try {
    await prisma.derivAccount.deleteMany({ where: { userId } });
    await prisma.derivConnection.deleteMany({ where: { userId } });
  } catch (err: unknown) {
    reportPrismaError('Failed to delete Deriv connection from Prisma', err, { userId });
  }
}

export async function ensureValidDerivAccessToken(userId: string): Promise<string> {
  const conn = store.getDerivConnection(userId);
  if (!conn || !conn.accessToken) {
    throw new Error('No Deriv connection found for this account.');
  }
  if (
    conn.status === 'REQUIRES_REAUTHORIZATION' ||
    conn.status === 'EXPIRED' ||
    conn.status === 'DISCONNECTED'
  ) {
    throw new DerivApiAuthError(401, 'Deriv OAuth authorization expired. Please reconnect Deriv.');
  }
  const expMs = conn.expiresAt ? new Date(conn.expiresAt).getTime() : null;
  if (expMs !== null && Date.now() >= expMs) {
    handleDerivTokenExpired(userId, 'Deriv OAuth token expired; reconnect Deriv to continue.');
    throw new DerivApiAuthError(401, 'Deriv OAuth token expired. Please reconnect Deriv.');
  }
  return conn.accessToken;
}

export function handleDerivTokenExpired(
  userId: string,
  reason = 'Deriv OAuth authorization expired; reconnect via Deriv to continue.'
): void {
  store.updateDerivStatus(userId, 'REQUIRES_REAUTHORIZATION', reason);
  pauseUserBotsForReauth(userId, 'Deriv authorization expired; reconnect to resume automation.');
  void syncDerivToPrisma(userId);
  store.addNotification(
    userId,
    'TOKEN_EXPIRY',
    'Deriv Reauthorization Required',
    'Your Deriv authorization expired or was revoked. Reconnect via Deriv to resume trading and wallet updates.'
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
  const marketFeedHealth = getRealMarketFeedHealth();
  if (!conn) {
    return {
      connected: false,
      status: 'DISCONNECTED',
      scopes: [],
      accounts: [],
      redirectUri: cfg.redirectUri,
      subsystems: {
        oauth: 'DISCONNECTED',
        accountDiscovery: 'DISCONNECTED',
        executionSocket: 'DISCONNECTED',
        marketFeed: marketFeedHealth,
      },
    };
  }

  const active = conn.accounts.find((a) => a.loginId === conn.activeLoginId) || conn.accounts[0];
  const isExpired = conn.expiresAt ? Date.now() >= new Date(conn.expiresAt).getTime() : false;
  let effectiveStatus: DerivConnectionStatus = conn.status;
  if (isExpired && conn.status === 'CONNECTED') {
    effectiveStatus = 'REQUIRES_REAUTHORIZATION';
  }

  const connected = effectiveStatus === 'CONNECTED';
  const oauthSubsystem =
    connected
      ? 'HEALTHY'
      : effectiveStatus === 'EXPIRED' ||
          effectiveStatus === 'REQUIRES_REAUTHORIZATION' ||
          effectiveStatus === 'RECONNECT_REQUIRED'
        ? 'ACTION_REQUIRED'
        : effectiveStatus === 'FAILED'
          ? 'DEGRADED'
          : 'DISCONNECTED';

  return {
    connected,
    status: effectiveStatus,
    primaryLoginId: conn.primaryLoginId,
    activeLoginId: active?.loginId || conn.activeLoginId,
    accountType: active?.accountType ?? null,
    currency: active?.currency ?? null,
    balance: active?.balance ?? null,
    scopes: conn.scopes,
    accounts: conn.accounts,
    lastSyncedAt: conn.lastSyncedAt,
    expiresAt: conn.expiresAt,
    lastError: conn.lastError ?? null,
    lastCorrelationId: conn.lastCorrelationId ?? null,
    redirectUri: conn.redirectUri || cfg.redirectUri,
    subsystems: {
      oauth: oauthSubsystem,
      accountDiscovery:
        connected && conn.accounts.length > 0 ? 'HEALTHY' : connected ? 'DEGRADED' : 'DISCONNECTED',
      executionSocket: getRealExecutionSocketHealth(
        connected,
        !isExpired && Boolean(conn.accessToken)
      ),
      marketFeed: marketFeedHealth,
    },
  };
}

const inFlightAccountSyncs = new Map<string, Promise<SafeDerivConnection>>();

function didDerivAccountsOrStatusChange(
  prevAccounts: DerivAccountInfo[],
  nextAccounts: DerivAccountInfo[],
  prevActive: string,
  nextActive: string,
  prevStatus: DerivConnectionStatus
): boolean {
  if (prevStatus !== 'CONNECTED') return true;
  if (prevActive !== nextActive) return true;
  if (prevAccounts.length !== nextAccounts.length) return true;
  const prevById = new Map(prevAccounts.map((a) => [a.loginId, a]));
  for (const nextAcc of nextAccounts) {
    const prevAcc = prevById.get(nextAcc.loginId);
    if (!prevAcc) return true;
    if (
      prevAcc.accountType !== nextAcc.accountType ||
      prevAcc.currency !== nextAcc.currency ||
      prevAcc.balance !== nextAcc.balance ||
      prevAcc.status !== nextAcc.status ||
      Boolean(prevAcc.isActive) !== Boolean(nextAcc.isActive)
    ) {
      return true;
    }
  }
  return false;
}

export async function syncDerivConnectionAccounts(userId: string): Promise<SafeDerivConnection> {
  const pending = inFlightAccountSyncs.get(userId);
  if (pending) return pending;

  const flight = (async () => {
    const conn = store.getDerivConnection(userId);
    if (!conn || !conn.accessToken) {
      throw new Error('No Deriv connection found for this account.');
    }
    const cfg = getDerivOAuthConfig();
    if (!cfg.clientId) {
      throw new Error('DERIV_CLIENT_ID is not configured on the server.');
    }

    const validAccessToken = await ensureValidDerivAccessToken(userId);

    try {
      const freshAccounts = await fetchDerivAccountsFromApi(
        validAccessToken,
        cfg.apiBaseUrl,
        conn.activeLoginId
      );
      if (freshAccounts.length > 0) {
        const sortedFresh = [...freshAccounts].sort((a, b) => {
          if (a.accountType === 'real' && b.accountType !== 'real') return -1;
          if (b.accountType === 'real' && a.accountType !== 'real') return 1;
          return 0;
        });
        const preferredReal =
          sortedFresh.find((a) => a.accountType === 'real' && a.status === 'ACTIVE') ||
          sortedFresh.find((a) => a.accountType === 'real') ||
          sortedFresh[0];
        const latestConn = store.getDerivConnection(userId) || conn;
        const preserveExisting =
          latestConn.activeLoginId &&
          sortedFresh.some((a) => a.loginId === latestConn.activeLoginId);

        const nextActive = preserveExisting
          ? latestConn.activeLoginId
          : preferredReal.loginId;

        const mapped = sortedFresh.map((a) => ({ ...a, isActive: a.loginId === nextActive }));
        const changed = didDerivAccountsOrStatusChange(
          latestConn.accounts,
          mapped,
          latestConn.activeLoginId,
          nextActive,
          latestConn.status
        );

        store.updateDerivAccounts(userId, mapped, nextActive);
        store.updateDerivStatus(userId, 'CONNECTED', null);

        const lastDbSync = lastDerivPrismaSyncAt.get(userId) ?? 0;
        if (changed || Date.now() - lastDbSync >= 60_000) {
          await syncDerivToPrisma(userId);
        }
      }
    } catch (err: unknown) {
      if (err instanceof DerivApiAuthError || (err instanceof Error && (err.message.includes('401') || err.message.includes('403')))) {
        handleDerivTokenExpired(userId, 'Deriv token rejected or expired; reconnect to resume.');
      } else if (!(err instanceof Error && err.message.includes('(429)'))) {
        store.updateDerivStatus(userId, conn.status, err instanceof Error ? err.message : 'Sync failed');
      }
      throw err;
    }
    return getSafeDerivConnection(userId);
  })().finally(() => {
    inFlightAccountSyncs.delete(userId);
  });

  inFlightAccountSyncs.set(userId, flight);
  return flight;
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
  syncDerivToPrisma(userId).catch(() => {});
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
