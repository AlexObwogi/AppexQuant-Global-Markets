import crypto from 'crypto';
import type { DerivAccountInfo, SafeDerivConnection } from '../../shared/types.ts';
import { store } from '../store/persistence.ts';

export interface DerivOAuthConfig {
  clientId: string;
  authUrl: string;
  tokenUrl: string;
  apiBaseUrl: string;
  redirectUri?: string;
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
  const apiBaseUrl = (process.env.DERIV_API_BASE_URL || 'https://api.derivws.com/trading/v1/options').trim();

  const configuredRedirect = process.env.DERIV_REDIRECT_URI?.trim();
  const appUrl = process.env.APP_URL?.trim();
  const baseOrigin = requestOrigin || appUrl || 'http://localhost:3000';
  const normalizedBase = baseOrigin.replace(/\/+$/, '');
  const redirectUri = configuredRedirect || `${normalizedBase}/api/deriv/callback`;

  return {
    clientId,
    authUrl,
    tokenUrl,
    apiBaseUrl,
    redirectUri,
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

export function initiateDerivOAuth(params: {
  origin: string;
  userId?: string;
  action?: 'connect' | 'signup';
  destination?: string;
}): { configured: boolean; authorizationUrl?: string; state?: string; redirectUri: string; error?: string } {
  const cfg = getDerivOAuthConfig(params.origin);
  if (!cfg.clientId) {
    return {
      configured: false,
      redirectUri: cfg.redirectUri || '',
      error: 'DERIV_CLIENT_ID / DERIV_APP_ID is not configured on the server.',
    };
  }

  const state = crypto.randomBytes(24).toString('base64url');
  const { codeVerifier, codeChallenge } = createPkcePair();
  const destination = params.destination && params.destination.startsWith('/') ? params.destination : '/app/connections';

  store.saveOAuthTransaction({
    state,
    codeVerifier,
    redirectUri: cfg.redirectUri!,
    action: params.action || 'connect',
    destination,
    userId: params.userId,
    createdAt: Date.now(),
  });

  const url = new URL(cfg.authUrl);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', cfg.clientId);
  url.searchParams.set('redirect_uri', cfg.redirectUri!);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', state);
  url.searchParams.set('scope', 'read trade trading_information payments admin');

  return {
    configured: true,
    authorizationUrl: url.toString(),
    state,
    redirectUri: cfg.redirectUri!,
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

export async function fetchDerivAccountsFromApi(accessToken: string, clientId: string, apiBaseUrl: string): Promise<DerivAccountInfo[]> {
  const resp = await fetch(`${apiBaseUrl}/accounts`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Deriv-App-ID': clientId,
      Accept: 'application/json',
    },
  });

  if (!resp.ok) {
    const bodyText = await resp.text().catch(() => '');
    throw new Error(`Deriv account discovery failed (${resp.status}): ${bodyText || resp.statusText}`);
  }

  const json = (await resp.json()) as {
    data?: Array<{
      account_id?: string;
      loginid?: string;
      account_type?: string;
      currency?: string;
      balance?: number | string;
      landing_company?: string;
      status?: string;
      is_virtual?: boolean | number;
    }>;
  };

  const rows = Array.isArray(json?.data) ? json.data : [];
  return rows.map((row, idx) => {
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
      'Deriv-App-ID': cfg.clientId,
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

export async function exchangeDerivAuthorizationCode(params: {
  code: string;
  state: string;
  origin: string;
  fallbackUserId?: string;
}): Promise<{
  userId: string;
  destination: string;
  connection: SafeDerivConnection;
}> {
  const tx = store.consumeOAuthTransaction(params.state);
  if (!tx) {
    throw new Error('OAuth state token is invalid, already used, or expired. Please restart authorization.');
  }

  const targetUserId = tx.userId || params.fallbackUserId;
  if (!targetUserId) {
    throw new Error('No authenticated QUANTIS account was associated with this OAuth authorization.');
  }

  const cfg = getDerivOAuthConfig(params.origin);
  if (!cfg.clientId) {
    throw new Error('DERIV_CLIENT_ID is not configured on the server.');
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
    const detail = await tokenResp.text().catch(() => '');
    throw new Error(`Deriv OAuth token exchange failed (${tokenResp.status}): ${detail || tokenResp.statusText}`);
  }

  const tokenJson = (await tokenResp.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
  };

  if (!tokenJson.access_token) {
    throw new Error('Deriv OAuth token response missing access_token.');
  }

  const accounts = await fetchDerivAccountsFromApi(tokenJson.access_token, cfg.clientId, cfg.apiBaseUrl);
  if (accounts.length === 0) {
    throw new Error('Deriv returned zero trading accounts for this authorization.');
  }

  const preferred = accounts.find((a) => a.accountType === 'real' && a.status === 'ACTIVE') || accounts[0];
  const mappedAccounts = accounts.map((a) => ({ ...a, isActive: a.loginId === preferred.loginId }));
  const expiresAt = tokenJson.expires_in ? new Date(Date.now() + tokenJson.expires_in * 1000).toISOString() : null;
  const scopes = tokenJson.scope ? tokenJson.scope.split(/\s+/).filter(Boolean) : ['read', 'trade', 'payments'];

  store.setDerivConnection({
    userId: targetUserId,
    primaryLoginId: mappedAccounts[0].loginId,
    activeLoginId: preferred.loginId,
    accessToken: tokenJson.access_token,
    refreshToken: tokenJson.refresh_token,
    scopes,
    status: 'CONNECTED',
    expiresAt,
    lastSyncedAt: new Date().toISOString(),
    accounts: mappedAccounts,
  });

  store.addAuditLog({
    userId: targetUserId,
    actorId: targetUserId,
    action: 'DERIV_OAUTH_CONNECTED',
    resourceType: 'deriv_connection',
    resourceId: preferred.loginId,
    metadata: { accountCount: mappedAccounts.length, activeAccountType: preferred.accountType },
  });

  return {
    userId: targetUserId,
    destination: tx.destination,
    connection: getSafeDerivConnection(targetUserId),
  };
}

export function getSafeDerivConnection(userId: string): SafeDerivConnection {
  const conn = store.getDerivConnection(userId);
  if (!conn) {
    return {
      connected: false,
      status: 'DISCONNECTED',
      scopes: [],
      accounts: [],
    };
  }

  const active = conn.accounts.find((a) => a.loginId === conn.activeLoginId) || conn.accounts[0];
  const isExpired = conn.expiresAt ? Date.now() > new Date(conn.expiresAt).getTime() : false;
  const effectiveStatus = isExpired && conn.status === 'CONNECTED' ? 'EXPIRED' : conn.status;

  return {
    connected: effectiveStatus === 'CONNECTED',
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
  try {
    const freshAccounts = await fetchDerivAccountsFromApi(conn.accessToken, cfg.clientId, cfg.apiBaseUrl);
    if (freshAccounts.length > 0) {
      const activeStillExists = freshAccounts.some((a) => a.loginId === conn.activeLoginId);
      const nextActive = activeStillExists ? conn.activeLoginId : freshAccounts[0].loginId;
      const mapped = freshAccounts.map((a) => ({ ...a, isActive: a.loginId === nextActive }));
      store.updateDerivAccounts(userId, mapped, nextActive);
      store.updateDerivStatus(userId, 'CONNECTED');
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('401') || msg.includes('403')) {
      store.updateDerivStatus(userId, 'RECONNECT_REQUIRED');
      store.addNotification(
        userId,
        'TOKEN_EXPIRY',
        'Deriv Authorization Expired',
        'Your Deriv authorization requires reconnection before further trading or sync.'
      );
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
  const bots = store.listBots(userId);
  for (const bot of bots) {
    if (bot.state === 'RUNNING' || bot.state === 'READY') {
      store.saveBot({
        ...bot,
        state: 'REQUIRES_REAUTHORIZATION',
        haltReason: 'Deriv connection disconnected by user.',
        updatedAt: new Date().toISOString(),
      });
    }
  }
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
}): string {
  const safePayload = JSON.stringify({
    type: params.success ? 'OAUTH_AUTH_SUCCESS' : 'OAUTH_AUTH_ERROR',
    provider: 'deriv',
    success: params.success,
    message: params.message,
    destination: params.destination,
    activeLoginId: params.activeLoginId || null,
  });
  const safeDest = JSON.stringify(params.destination || '/app/connections');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>QUANTIS — Deriv Authorization</title>
  <style>
    body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#0B0E11; color:#F5F7FA; display:flex; align-items:center; justify-content:center; min-height:100vh; }
    .card { max-width:420px; width:90%; background:#12161C; border:1px solid #222834; border-radius:12px; padding:28px; text-align:center; }
    h1 { margin:0 0 8px; font-size:18px; font-weight:600; }
    p { margin:0 0 20px; font-size:14px; color:#9CA3AF; line-height:1.5; }
    .btn { display:inline-block; background:#00B894; color:#0B0E11; text-decoration:none; font-weight:600; font-size:14px; padding:10px 18px; border-radius:8px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${params.success ? 'Deriv Account Connected' : 'Authorization Incomplete'}</h1>
    <p>${params.message.replace(/[<>&"]/g, '')}</p>
    <a class="btn" href=${safeDest}>Return to QUANTIS</a>
  </div>
  <script>
    (function () {
      try {
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage(${safePayload}, '*');
          setTimeout(function () { window.close(); }, 350);
          return;
        }
      } catch (e) {}
      setTimeout(function () { window.location.replace(${safeDest}); }, 900);
    })();
  </script>
</body>
</html>`;
}
