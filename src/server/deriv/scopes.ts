/**
 * QUANTIS — Authoritative Deriv OAuth 2.0 Scope Configuration
 *
 * Official Deriv OAuth 2.0 scopes (https://auth.deriv.com/oauth2/auth):
 * - "trade": Options trading (accounts, OTP WS minting, proposals, buy/sell, contract status)
 * - "payment": Wallet balances, wallet transactions, transfers (/wallet/v1/*)
 * - "account_manage": Account creation, management & nickname (/account/v1/nickname)
 * - "application_read": App owner analytics/markup statistics (admin/PAT only; NEVER sent on user login)
 */

export const OFFICIAL_DERIV_OAUTH2_SCOPES = [
  'trade',
  'payment',
  'account_manage',
  'application_read',
] as const;

export type OfficialDerivScope = (typeof OFFICIAL_DERIV_OAUTH2_SCOPES)[number];

export const END_USER_DEFAULT_DERIV_SCOPES: readonly OfficialDerivScope[] = [
  'trade',
  'payment',
  'account_manage',
];

const OFFICIAL_SCOPE_SET = new Set<string>(OFFICIAL_DERIV_OAUTH2_SCOPES);

export interface ResolvedDerivScopes {
  scopes: OfficialDerivScope[];
  scopeString: string;
  droppedScopes: string[];
}

export function resolveDerivOAuthScopes(
  rawEnvOverride?: string,
  options?: { allowApplicationRead?: boolean }
): ResolvedDerivScopes {
  const allowApplicationRead = Boolean(options?.allowApplicationRead);
  const raw =
    rawEnvOverride !== undefined
      ? rawEnvOverride
      : process.env.DERIV_OAUTH_SCOPES || process.env.DERIV_OAUTH_SCOPE || '';

  const tokens = raw
    .split(/[\s,+]+/)
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);

  const valid: OfficialDerivScope[] = [];
  const droppedScopes: string[] = [];

  for (const token of tokens) {
    if (!OFFICIAL_SCOPE_SET.has(token)) {
      if (!droppedScopes.includes(token)) {
        droppedScopes.push(token);
      }
      continue;
    }
    const typed = token as OfficialDerivScope;
    if (typed === 'application_read' && !allowApplicationRead) {
      if (!droppedScopes.includes(typed)) {
        droppedScopes.push(typed);
      }
      continue;
    }
    if (!valid.includes(typed)) {
      valid.push(typed);
    }
  }

  const scopes: OfficialDerivScope[] =
    valid.length > 0 ? valid : [...END_USER_DEFAULT_DERIV_SCOPES];

  return {
    scopes,
    scopeString: scopes.join(' '),
    droppedScopes,
  };
}
