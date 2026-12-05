# 13. Deriv Broker Integration

AppExQuant integrates natively with Deriv via OAuth 2.0 PKCE and WebSocket market data feeds.

## Authentication Flow (OAuth 2.0 PKCE)

1. **User Initiation**: User clicks "Connect Deriv" in `AuthGate.tsx`.
2. **Server Login Route**: `/api/auth/deriv/login` generates cryptographic `code_verifier`, `code_challenge`, and `state`, storing state in PostgreSQL and an encrypted HttpOnly cookie and redirecting to Deriv OAuth.
3. **Authorization Callback**: `https://<MY_PRODUCTION_DOMAIN>/api/auth/deriv/callback` (exact canonical URI registered in Deriv App Settings with **no trailing slash**) validates the state, exchanges the authorization code via server-to-server POST request (`token_endpoint_auth_method=none` + PKCE verifier), and establishes the application session cookie (`SameSite=Lax; HttpOnly; Secure`).

> **Canonical Deriv Registration**: Register `https://<MY_PRODUCTION_DOMAIN>/api/auth/deriv/callback` in the Deriv Developer Portal with exact path parity (no trailing `/`) and set `DERIV_REDIRECT_URI=https://<MY_PRODUCTION_DOMAIN>/api/auth/deriv/callback` on the backend.
> **Proxy Configuration**: Set `TRUST_PROXY_HOPS=2` (default) when deploying Express behind Vercel rewrites plus a managed Node host proxy so `req.ip` resolves the real client IP for anonymous rate limits.

```mermaid
sequenceDiagram
    participant User
    participant AppClient as AppClient (AuthGate)
    participant Server as Express Server (/api/auth/deriv)
    participant Deriv as Deriv OAuth & API

    User->>AppClient: Click Connect Deriv
    AppClient->>Server: GET /api/auth/deriv/login
    Server->>Server: Generate PKCE & State Cookie
    Server-->>AppClient: Redirect to Deriv OAuth Auth URL
    AppClient->>Deriv: User authorizes App (DERIV_CLIENT_ID)
    Deriv-->>Server: GET /api/auth/deriv/callback?code=...&state=...
    Server->>Server: Validate state cookie & retrieve code_verifier
    Server->>Deriv: POST token exchange with code & code_verifier
    Deriv-->>Server: Access token & account details
    Server->>Server: Issue signed session cookie (HttpOnly)
    Server-->>AppClient: Redirect to /dashboard
```
