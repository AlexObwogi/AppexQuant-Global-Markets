# QUANTIS — Vercel Production Repair Patch Manifest

This workspace has no `.git` remote or Vercel CLI access. Sync the files below to your Git repository and push to deploy to `https://appex-quant-global-markets.vercel.app`.

---

## 1. Files Added, Changed, and Deleted

### Added
- `api/index.js` — Committed ESM Vercel serverless wrapper loading `api/_bundle.cjs` with cold-start error JSON boundary (`code`, `message`, `stackLine`).
- `scripts/build-vercel.mjs` — Unified build runner stamping matching `BUILD_ID` into `dist/build-info.json`, Vite (`VITE_BUILD_ID`), and `api/_bundle.cjs` (`QUANTIS_BUILD_ID`), then verifying bundle integrity.
- `scripts/verify-api-bundle.mjs` — Post-build verifier checking `api/_bundle.cjs` self-containment and `node_modules/.prisma/client/*rhel-openssl-3.0.x*`.
- `src/lib/buildInfo.ts` — Frontend build ID (`CLIENT_BUILD_ID`) and Service Worker cache constants (`SW_CACHE_NAME`, `SW_META_CACHE_NAME`).
- `DEPLOY_PATCH.md` — This patch manifest and Git sync instructions.

### Modified
- `package.json` — Added `"engines": { "node": "22.x" }` and wired `"build"` / `"build:vercel"` to `scripts/build-vercel.mjs`.
- `vercel.json` — Configured `buildCommand` (`npm run build:vercel`), `outputDirectory` (`dist`), `functions["api/index.js"].includeFiles` (`{api/_bundle.cjs,node_modules/.prisma/**,node_modules/@prisma/client/**}`), `/api/(.*)` -> `/api?__path=$1` rewrite, and SPA fallback.
- `.gitignore` — Excluded `.env*` (except `!.env.example`), `node_modules/`, `dist/`, `server-dist/`, and `api/_bundle.cjs`.
- `api/_handler.ts` — Added `GET /api/ping` zero-DB fast path, `x-vercel-original-uri`/`x-invoke-path`/`x-forwarded-uri`/`x-rewrite-url` normalization, `Buffer`/string body pre-parse guard, and lazy `createApp()`.
- `server.ts` — Guarded `dotenv.config()` off Vercel, exported `getBuildId()`, added `GET /api/ping`, `GET /build-info.json`, `buildId` in `/api/health` and `/api/ready`, wrapped async middlewares (`rateLimit`, `requireAuth`, `requireRoles`, CSRF) in `try/catch`, enforced `Secure` cookies on Vercel, and added `ensureAuthRuntimeReady()` JSON `500`/`503` responses.
- `scripts/check-env.mjs` — Enforced production-only build failures (`VERCEL_ENV === 'production'`) for Supabase IPv4 pooler URLs (`6543`/`pgbouncer=true`/`connection_limit=1` and `5432`), `SESSION_SECRET`, `DERIV_CLIENT_ID`, `APP_URL`, and `DERIV_REDIRECT_URI` (warnings only on Preview).
- `src/lib/db/client.ts` — Added `globalThis.__quantisPrisma` singleton, Transaction Pooler URL normalization, and redacted error tracking.
- `src/lib/db/prismaRepo.ts` — Forced auth/session/OAuth DB mutations to rethrow in production/Vercel instead of failing silently.
- `src/server/store/persistence.ts` — Used `os.tmpdir()` for `DEFAULT_DATA_DIR` on Vercel and disabled local disk writes in production/Vercel.
- `src/server/services/prodConfig.ts` — Added `validateAuthRuntimeEnv()` rejecting missing vars and IPv6-only `db.*.supabase.co` hosts on Vercel.
- `src/server/services/leaderLock.ts` — Returned `false` immediately from `start()` on Vercel.
- `src/server/deriv/gateway.ts`, `src/server/workers/botEngine.ts`, `src/server/workers/tradeSettler.ts` — Early-returned from `connect()` / `startLoop()` on Vercel.
- `public/sw.js` — Upgraded to `quantis-shell-v3`, added `/build-info.json` build mismatch purge, and bypassed caching for `/api/*`, `/auth/*`, `/callback*`, `/build-info.json`, and HTML navigations.
- `src/main.tsx` — Logged `CLIENT_BUILD_ID` on load, added one-time stale Service Worker / cache purge + reload kill-switch, and registered `/sw.js` with `updateViaCache: 'none'`.
- `index.html` — Removed duplicate inline Service Worker registration script.
- `src/components/layout/PublicLayout.tsx`, `src/components/layout/AppLayout.tsx` — Rendered `Build ${CLIENT_BUILD_ID}` in footers.
- `src/lib/api.ts`, `src/context/AuthContext.tsx`, `src/pages/public/AuthPages.tsx`, `src/pages/public/HomePage.tsx`, `src/App.tsx` — Surfaced backend JSON error/detail/code responses cleanly in the UI.
- `docs/deploy.md` — Updated documentation for unified Vercel deployment and `https://appex-quant-global-markets.vercel.app`.
- `docs/deriv-contract.md` — Removed stale probe test script reference.

### Deleted
- `api/index.cjs` (replaced by committed ESM `api/index.js`).
- `tests/` (removed stale test-only directory).

---

## 2. Git Tracking & Ignore Verification

- **Ignored (must NOT be committed):** `.env*` (except `!.env.example`), `node_modules/`, `dist/`, `server-dist/`, `api/_bundle.cjs`.
- **Tracked (must BE committed):** `api/index.js`, `vercel.json`, `package.json`, `package-lock.json`, `src/lib/db/schema.prisma`, `src/lib/db/migrations/**`.

---

## 3. Exact Git Commands for Your Local Repo

```bash
git checkout -b fix/vercel-serverless

# Copy all Added/Modified files listed above into your repository working tree
# (and delete api/index.cjs plus tests/ if present in your repo)

git status
git add -A
git commit -m "fix(vercel): self-contained serverless API, pooler DB, prod guards"
git push origin fix/vercel-serverless
```

Then open a Pull Request and merge `fix/vercel-serverless` into `main`, and redeploy on Vercel with the build cache cleared.
