# QUANTIS Production Deployment Guide

QUANTIS deploys to **Vercel** (`https://appex-quant-global-markets.vercel.app`) as a unified Vite SPA + Serverless API (`dist/` + `api/index.js` loading the self-contained `api/_bundle.cjs` bundle), backed by **Supabase PostgreSQL** via Prisma.

> **Background Workers & Upstream WebSockets:** Serverless functions on Vercel are stateless request/response handlers (`botEngine`, `tradeSettler`, `leaderLock`, and `derivGateway.connect()` are automatically disabled when `VERCEL` is set). If you run continuous server-side automated trading loops, also deploy the persistent worker entrypoint (`npm run build && npm run worker` or `npm start`) on a long-lived Node host (Railway, Fly.io, Render, or Cloud Run `min-instances=1`) connected to the same PostgreSQL database with `DIRECT_URL` for the single-leader advisory lock.

---

## 1. Vercel Serverless & Region Alignment (`vercel.json`)

- `vercel.json` builds with `npm run build:vercel`, outputs static assets to `dist/`, packages `api/index.js` with `includeFiles: "{api/_bundle.cjs,node_modules/.prisma/**,node_modules/@prisma/client/**}"`, and rewrites `/api/(.*)` -> `/api?__path=$1` (with SPA fallback to `/index.html`).
- **Recommended Region Pinning:** To minimize database round-trip latency and cold-start overhead, optionally add `"regions": ["<your-region>"]` (for example `"iad1"` or `"fra1"`) to `vercel.json` matching your Supabase project's region.

---

## 2. Database Schema & Migrations (Supabase + Prisma)

1. Use the **Supabase IPv4 Transaction Pooler** (port `6543`, `*.pooler.supabase.com`, with `?pgbouncer=true&connection_limit=1`) for `DATABASE_URL`. Direct `db.<ref>.supabase.co` hosts are IPv6-only and unreachable from Vercel serverless functions.
2. Use the **Supabase IPv4 Session Pooler** (port `5432`, `*.pooler.supabase.com`) for `DIRECT_URL` (used by Prisma CLI migrations and advisory locks).
3. Apply committed migrations before or during release:
   ```bash
   npx prisma migrate deploy --schema=./src/lib/db/schema.prisma
   ```

---

## 3. Required Production Environment Variables

Configure these in **Vercel -> Project Settings -> Environment Variables** (Production & Preview):

| Variable | Description |
| :--- | :--- |
| `DATABASE_URL` | Supabase Transaction Pooler URL (`postgresql://postgres.<ref>:<pass>@aws-0-<region>.pooler.supabase.com:6543/postgres?pgbouncer=true&connection_limit=1`) |
| `DIRECT_URL` | Supabase Session Pooler URL (`postgresql://postgres.<ref>:<pass>@aws-0-<region>.pooler.supabase.com:5432/postgres`) |
| `SESSION_SECRET` | Cryptographically random secret, minimum **32 characters** |
| `DERIV_CLIENT_ID` | Registered Deriv OAuth App ID |
| `DERIV_REDIRECT_URI` | `https://appex-quant-global-markets.vercel.app/api/auth/deriv/callback` |
| `APP_URL` | `https://appex-quant-global-markets.vercel.app` |

Optional / Conditional:
- `DERIV_CLIENT_SECRET` (only if your Deriv app uses `client_secret_post`; PKCE public clients omit it)
- `TOKEN_ENCRYPTION_KEY` (64-hex AES-256-GCM key for encrypting stored Deriv tokens; falls back to a key derived from `SESSION_SECRET` if unset)
- `ALLOWED_CORS_ORIGINS`, `NEXT_PUBLIC_SITE_URL`, `FRONTEND_ORIGIN`
- `DERIV_AFFILIATE_TOKEN`, `DERIV_UTM_MEDIUM`, `DERIV_OAUTH_SCOPES=trade`, `DERIV_PUBLIC_WS_URL`
- `ENABLE_REAL_TRADING=false`, `AUTOMATION_FOR_REFERRED_USERS=false`, `ENABLE_IFRAME_COOKIES=false`
- `GEMINI_API_KEY`, `STRIPE_SECRET_KEY`, `RESEND_API_KEY`

---

## 4. Health & Readiness Verification

- `GET /api/ping` returns `{ ok: true, buildId, node, vercel, region }` with HTTP `200` and zero DB/env dependencies.
- `GET /api/health` returns `{ status, buildId, database: { mode, connected, detail }, env: { missing, invalid }, migrationsVerified, ... }` with HTTP `200`.
- `GET /api/ready` returns `200` when the database is connected and workspace readiness checks succeed (`503` otherwise).

Run automated post-deploy smoke checks:
```bash
PROD_URL=https://appex-quant-global-markets.vercel.app node scripts/smoke-prod.mjs
```
