# 13. Deriv Broker Integration

AppExQuant integrates natively with Deriv via OAuth 2.0 PKCE and WebSocket market data feeds.

## Authentication Flow (OAuth 2.0 PKCE)

1. **User Initiation**: User clicks "Connect Deriv" in `AuthGate.tsx`.
2. **Server Login Route**: `/api/auth/deriv/login` generates cryptographic `code_verifier`, `code_challenge`, and `state`, storing state in PostgreSQL and an encrypted HttpOnly cookie and redirecting to Deriv OAuth.
3. **Authorization Callback**: `https://<MY_PRODUCTION_DOMAIN>/api/auth/deriv/callback` (exact canonical URI registered in Deriv App Settings with **no trailing slash**) validates the state, exchanges the authorization code via server-to-server POST request (`token_endpoint_auth_method=none` + PKCE verifier), and establishes the application session cookie (`SameSite=Lax; HttpOnly; Secure`).

> **Canonical Deriv Registration**: Register `https://<MY_PRODUCTION_DOMAIN>/api/auth/deriv/callback` in the Deriv Developer Portal with exact path parity (no trailing `/`) and set `DERIV_REDIRECT_URI=https://<MY_PRODUCTION_DOMAIN>/api/auth/deriv/callback` on the backend.
> **Proxy Configuration**: Set `TRUST_PROXY_HOPS=2` (default) when deploying Express behind Vercel rewrites plus a managed Node host proxy so `req.ip` resolves the real client IP for anonymous rate limits.

## Render backend deployment

The root `render.yaml` prepares a paid, single-instance Render web service. Connect this repository in Render using a Blueprint and select the branch containing the Blueprint. Supply the requested environment variables in Render's setup screen; Vercel environment variables are not automatically copied to Render. Use the existing production `DATABASE_URL`, `SESSION_SECRET`, `DERIV_CLIENT_ID`, and `DERIV_REDIRECT_URI` values. The same `SESSION_SECRET` is required to decrypt existing data and preserve sessions. `DIRECT_URL` must be a direct or session-pooled PostgreSQL connection to the same database, not a transaction pooler. Ensure the database schema is already provisioned and the database is reachable from Render before deploying.

The Blueprint includes a 1 GB paid disk solely to make Render stop the old instance before starting a replacement. Render's normal zero-downtime deploys overlap instances, which conflicts with the backend's exclusive worker lock. This causes downtime during deploys and restarts; the disk does not replace PostgreSQL. Automatic deploys are disabled. Do not scale this service to multiple instances or run another production worker against the same database.

After Render reports the service healthy, replace the example backend origin in all four `vercel.json` rewrites with the service's actual HTTPS origin and deploy the Vercel frontend. Keep paths unchanged. Verify `/api/health`, `/api/auth/session`, and the OAuth start and callback routes through the public frontend domain, then test a real Deriv sign-in. Register the exact frontend callback URI with Deriv; the Render hostname is not the callback domain. Configure any needed optional settings, such as `DERIV_OAUTH_SCOPES` and partner attribution variables, separately in Render.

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
