# QUANTIS Production Deployment Guide

QUANTIS uses a **split-deployment architecture**:
- **Vercel** serves the Vite React SPA (`dist/`) and proxies `/api/*`, `/auth/deriv/*`, `/auth/callback`, and `/callback` to the persistent backend API/worker host (see `vercel.json`).
- **Persistent Node.js Host** (Railway, Fly.io, Render, or Cloud Run min-instances=1 / VPS Docker) runs `server-dist/server.cjs` built via `Dockerfile` (`npm run build && npm start`).

> **Why persistent Node + PostgreSQL?** Background workers (`botEngine`, `tradeSettler`, `signalTimer`, `alertTimer`) and the upstream Deriv public WebSocket gateway cannot run on stateless serverless functions. Startup hydrates active workspaces (`RUNNING`/`READY`/`REQUIRES_REAUTHORIZATION` bots, `OPEN`/`UNCERTAIN` trades, `CONNECTED` Deriv connections, and active alerts) in a single batched PostgreSQL query before opening HTTP traffic.

---

## 1. Single-Leader Advisory Lock Architecture

- On boot, `server-dist/server.cjs` validates all required production environment variables (`assertProductionEnvValidOrExit()`), verifies PostgreSQL connectivity and applied Prisma migrations (`_prisma_migrations`), and runs `hydrateActiveWorkspacesFromPrisma()`. If any check fails in `NODE_ENV=production`, the process logs the failed variable name or error and exits with code `1`.
- After binding port `3000`, the process opens a dedicated long-lived `pg.Client` on `DIRECT_URL` (non-pooled connection; advisory locks are session-scoped) and requests `pg_try_advisory_lock(1364541774, 1414091521)`.
- **Only the lock-holding leader** starts `botEngine`, `tradeSettler`, `signalTimer`, `alertTimer`, cleanup loops, and `derivGateway.connect()`.
- Standby instances remain online serving HTTP read/API traffic, return `503` on `GET /api/ready`, and retry acquiring the advisory lock every 10 seconds if the primary steps down.
- If running a separate worker process (`npm run worker`), deploy **either** `server.ts` alone (default all-in-one container) or split HTTP + `runWorker.ts` knowing only one instance holds the advisory lock at any time.

---

## 2. Database Schema & Migrations

1. Ensure `DATABASE_URL` (pooled/PgBouncer OK for Prisma queries) and `DIRECT_URL` (direct PostgreSQL port 5432 session connection for migrations & advisory lock) are configured.
2. Before rolling out a new backend release, apply committed migrations:
   ```bash
   npx prisma migrate deploy --schema=./src/lib/db/schema.prisma
   ```
3. Verify applied migrations in `_prisma_migrations` (`verifyMigrationsAppliedInPrisma()` runs automatically at startup and refuses to boot if unapplied or failed migrations exist).

---

## 3. Required Production Environment Variables

| Variable | Description |
| :--- | :--- |
| `NODE_ENV` | Must be `production` |
| `PORT` | HTTP listen port (default `3000`) |
| `SESSION_SECRET` | Cryptographically random secret, minimum **32 characters** |
| `DATABASE_URL` | PostgreSQL connection URL (`postgres://` or `postgresql://`) |
| `DIRECT_URL` | Direct non-pooled PostgreSQL URL (`postgres://` or `postgresql://`) |
| `DERIV_CLIENT_ID` | Registered Deriv OAuth App ID |
| `DERIV_REDIRECT_URI` | Exact HTTPS canonical callback URL ending in `/api/auth/deriv/callback` |
| `APP_URL` | Canonical HTTPS production web origin (`https://your-production-domain.com`) |
| `TRUST_PROXY_HOPS` | Integer reverse-proxy hop count (e.g. `2` for Vercel + host proxy) |

Optional / Conditional:
- `ALLOWED_CORS_ORIGINS`, `NEXT_PUBLIC_SITE_URL`, `FRONTEND_ORIGIN`: Additional allowed HTTPS origins.
- `DERIV_AFFILIATE_TOKEN`, `DERIV_UTM_MEDIUM`, `DERIV_OAUTH_SCOPES=trade`, `DERIV_PUBLIC_WS_URL`
- `ENABLE_IFRAME_COOKIES=false` (leave `false` unless intentionally embedding in a cross-site iframe)
- `DEBUG_PROXY_HEADERS=false` (set `true` only temporarily when diagnosing proxy IP headers)
- `GEMINI_API_KEY`, `STRIPE_SECRET_KEY`, `RESEND_API_KEY`
- Note: Setting `VITEST` or `ENABLE_RATE_LIMIT_TEST` in `NODE_ENV=production` is rejected at startup.

---

## 4. Vercel Rewrites (`vercel.json`)

Update `vercel.json` to replace `https://api.your-quantis-backend.example.com` with your live persistent backend HTTPS hostname before deploying to Vercel:
- `/api/(.*)` -> `https://<backend-host>/api/$1`
- `/auth/deriv/(.*)` -> `https://<backend-host>/auth/deriv/$1`
- `/auth/callback` -> `https://<backend-host>/auth/callback`
- `/callback` -> `https://<backend-host>/callback`
- `/((?!api/|auth/deriv/|auth/callback|callback).*)` -> `/index.html`

---

## 5. Container Build, Health Probes & Smoke Verification

```bash
# Build & run locally with Docker
docker build -t quantis-backend .
docker run --rm -p 3000:3000 --env-file .env.production quantis-backend
```

Configure platform health/readiness probes:
- **Liveness**: `GET /api/health` (returns `200`, `hydratedUsers`, `openTrades`, `runningBots`, `leader`, `migrationsVerified`)
- **Readiness**: `GET /api/ready` (returns `200` ONLY when DB connected + startup hydrated + leader lock acquired; `503` otherwise)

Run automated post-deploy smoke checks:
```bash
PROD_URL=https://your-production-domain.com node scripts/smoke-prod.mjs
```
