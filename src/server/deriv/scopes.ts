/**
 * QUANTIS — Authoritative Deriv OAuth 2.0 Scope Configuration
 *
 * Official Deriv OAuth 2.0 scopes (https://auth.deriv.com/oauth2/auth):
 * - "trade": Trading operations (reading options accounts, minting WebSocket OTPs, buying/selling contracts)
 * - "account_manage": Account creation and management
 * - "application_read": Read-only access to registered applications
 * - "payment": Payment-agent deposit and withdrawal operations
 *
 * Legacy API v3 scopes such as "read", "admin", and "payments" are NOT valid
 * in Deriv OAuth 2.0 and must never be sent to https://auth.deriv.com/oauth2/auth.
 */

export const OFFICIAL_DERIV_OAUTH2_SCOPES = [
  'trade',
  'account_manage',
  'application_read',
  'payment',
] as const;

export type OfficialDerivScope = (typeof OFFICIAL_DERIV_OAUTH2_SCOPES)[number];

/**
 * Minimal scopes actually required by QUANTIS Deriv API operations:
 * - GET /trading/v1/options/accounts -> "trade"
 * - POST /trading/v1/options/accounts/{id}/otp -> "trade"
 * - Authenticated OTP WebSocket execution (buy/sell) -> "trade"
 */
export const DEFAULT_QUANTIS_DERIV_SCOPES: readonly OfficialDerivScope[] = ['trade'];

const OFFICIAL_SCOPE_SET = new Set<string>(OFFICIAL_DERIV_OAUTH2_SCOPES);

export interface ResolvedDerivScopes {
  scopes: OfficialDerivScope[];
  scopeString: string;
  droppedLegacyScopes: string[];
}

export function resolveDerivOAuthScopes(rawEnvOverride?: string): ResolvedDerivScopes {
  const raw =
    rawEnvOverride !== undefined
      ? rawEnvOverride
      : process.env.DERIV_OAUTH_SCOPES || process.env.DERIV_OAUTH_SCOPE || '';

  const tokens = raw
    .split(/[\s,+]+/)
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);

  const valid: OfficialDerivScope[] = [];
  const droppedLegacyScopes: string[] = [];

  for (const token of tokens) {
    if (OFFICIAL_SCOPE_SET.has(token)) {
      const typed = token as OfficialDerivScope;
      if (!valid.includes(typed)) {
        valid.push(typed);
      }
    } else if (!droppedLegacyScopes.includes(token)) {
      // Never convert legacy "read" into "application_read" or pass legacy "read"/"admin"/"payments".
      droppedLegacyScopes.push(token);
    }
  }

  const scopes: OfficialDerivScope[] =
    valid.length > 0 ? valid : [...DEFAULT_QUANTIS_DERIV_SCOPES];

  return {
    scopes,
    scopeString: scopes.join(' '),
    droppedLegacyScopes,
  };
}
