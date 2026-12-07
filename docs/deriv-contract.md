# QUANTIS — Deriv API Contract Reference

This document catalogs every Deriv API endpoint, WebSocket message, and external handoff URL used by QUANTIS against the **New Deriv API** (`https://auth.deriv.com`, `https://api.derivws.com`).  
Nothing in production is guessed or inferred outside these documented contracts.

References inspected:
- `https://developers.deriv.com/llms/authentication.md`
- `https://developers.deriv.com/llms/oauth.md`
- `https://developers.deriv.com/docs/intro/oauth/`
- `https://developers.deriv.com/docs/intro/markup/`
- `https://developers.deriv.com/docs/partners/`
- `https://developers.deriv.com/docs/` (Wallet REST, Options REST, Options WebSocket, Account & Partner endpoints)

---

## 1. Authentication & OAuth 2.0 (PKCE Public Client)

### 1.1 Authorization Endpoint — `VERIFIED-FROM-DOCS`
- **Method & URL**: `GET https://auth.deriv.com/oauth2/auth`
- **Required Scope**: End-user scope requested by QUANTIS is strictly `'trade'` (`DERIV_OAUTH_SCOPES=trade`; `application_read` is never sent on end-user login).
- **Headers**: Browser navigation (top-level 302 / `window.location.assign`).
- **Query Parameters Sent**:
  - `response_type`: `"code"`
  - `client_id`: Registered Deriv App ID (`DERIV_CLIENT_ID`)
  - `redirect_uri`: Single canonical registered URL (`DERIV_REDIRECT_URI`)
  - `scope`: `"trade"`
  - `state`: CSPRNG random hex/base64url value (hashed via SHA-256 in Postgres `oauth_transactions.state_hash`)
  - `code_challenge`: Base64URL(`SHA256(code_verifier)`)
  - `code_challenge_method`: `"S256"`
  - Sign-up flow (`action === 'signup'`):
    - `prompt`: `"registration"`
    - Exactly one partner referral parameter (`DERIV_AFFILIATE_PARAM`: `t` | `affiliate_token` | `sidi` | `ca`) + `utm_source`, `utm_medium=affiliate`, `utm_campaign`. Plain login sends no attribution params.
- **Response**: 302 redirect back to `redirect_uri` with `code` and `state`, or `error` and `error_description`.

### 1.2 Token Exchange Endpoint — `VERIFIED-FROM-DOCS`
- **Method & URL**: `POST https://auth.deriv.com/oauth2/token` (Backend only)
- **Required Scope**: N/A (authorization code grant, `token_endpoint_auth_method=none`)
- **Headers**:
  - `Content-Type: application/x-www-form-urlencoded`
  - No `Authorization` header, no `client_secret`, no `Deriv-App-ID`
- **Request Fields (Form-URL-Encoded)**:
  - `grant_type`: `"authorization_code"`
  - `client_id`: `DERIV_CLIENT_ID`
  - `code`: Authorization code from callback
  - `redirect_uri`: Exact canonical `DERIV_REDIRECT_URI`
  - `code_verifier`: Stored PKCE verifier from `oauth_transactions`
- **Response Fields Relied On**:
  - `access_token` (`string`, required)
  - `expires_in` (`number`, seconds, optional/expected)
  - `token_type` (`string`, e.g. `"Bearer"`)
  - `id_token` (`string`, optional JWT; if present, verified/decoded for `sub` subject and optional claims; never requires email/name to exist)
  - **Note**: Deriv OAuth2 does **not** issue `refresh_token`. Session expiry is capped by `expires_in`; expiration sets `REQUIRES_REAUTHORIZATION`.

---

## 2. REST API Endpoints (`https://api.derivws.com`)

> Header rule: OAuth access tokens identify the app and MUST send **only** `Authorization: Bearer <access_token>` (NO `Deriv-App-ID`). Personal Access Tokens (`DERIV_OWNER_PAT`) MUST send both `Authorization: Bearer <pat>` and `Deriv-App-ID: <DERIV_CLIENT_ID>`.

### 2.1 List Options Accounts — `VERIFIED-FROM-DOCS`
- **Method & URL**: `GET https://api.derivws.com/trading/v1/options/accounts`
- **Required Scope**: `trade`
- **Headers**: `Authorization: Bearer <access_token>`
- **Response Fields Relied On** (Strict Zod validated; supports single object or array under `data`; rejects `account_type` outside `'demo' | 'real'`):
  - `data` / `data[]`:
    - `account_id`: `string`
    - `account_type`: `"demo" | "real"` (required; never inferred from loginId prefixes)
    - `currency`: `string | null`
    - `balance`: `number | null`
    - `group`: `string | null`
    - `status`: `"active" | "inactive" | "disabled" | string | null`
  - `meta`: optional object

### 2.2 Mint Authenticated Options WebSocket OTP — `VERIFIED-FROM-DOCS`
- **Method & URL**: `POST https://api.derivws.com/trading/v1/options/accounts/{account_id}/otp` (Minted via authenticated backend proxy `POST /api/deriv/accounts/:accountId/otp` after verifying ownership)
- **Required Scope**: `trade`
- **Headers**: `Authorization: Bearer <access_token>`, `Content-Type: application/json`
- **Request Fields**: empty JSON object `{}` (path param `account_id`)
- **Response Fields Relied On**:
  - `data.url`: `string` (`wss://api.derivws.com/trading/v1/options/ws/{real|demo}?otp=...`)

### 2.3 Profile Privacy Boundary — `VERIFIED-FROM-DOCS`
- QUANTIS does not fetch `/account/v1/nickname` or read/store `fullName`, `email`, or `country` from Deriv OAuth tokens. Users are identified strictly by `account_id` (`demo`/`real`) and optional `id_token.sub`.

### 2.4 List User Wallets — `VERIFIED-FROM-DOCS`
- **Method & URL**: `GET https://api.derivws.com/wallet/v1/wallets`
- **Required Scope**: `payment`
- **Headers**: `Authorization: Bearer <access_token>`
- **Response Fields Relied On** (Strict Zod validated; balances are decimal strings):
  - `data[]`: array of wallets:
    - `wallet_id`: `string` (UUID)
    - `type`: `string` (e.g. `"main"`, `"p2p"`, `"partner"`, `"payment_agent"`)
    - `balances`: `Record<string, { balance: string; input: string; output: string }>` (keyed by ISO3/crypto currency)
    - `total_balance`: `string | number | undefined`

### 2.5 Wallet Transactions Ledger — `VERIFIED-FROM-DOCS`
- **Method & URL**: `GET https://api.derivws.com/wallet/v1/transactions/{wallet_type}` (`main` | `p2p` | `partner` | `payment_agent`)
- **Required Scope**: `payment`
- **Headers**: `Authorization: Bearer <access_token>`
- **Query Params**:
  - `request_id` (optional UUID)
  - `transaction_currency` (optional string)
  - `start_date_time` (optional ISO/epoch)
  - `end_date_time` (optional ISO/epoch)
  - `per_page` (optional integer; Deriv enforces `100 <= per_page <= 1000` when supplied)
  - `page_cursor` (optional pagination cursor)
- **Response Fields Relied On** (`data` array + `meta` pagination cursor; strict Zod schema with `null` on malformed optional fields)

### 2.6 Wallet Exchange Rate & Own-Account Transfers (Feature-Flagged `ENABLE_WALLET_TRANSFERS=true`) — `VERIFIED-FROM-DOCS`
- **Exchange Rate**:
  - `GET https://api.derivws.com/wallet/v1/exchange-rate?source_currency=<ISO>&destination_currency=<ISO>`
  - Scope: `payment`
  - Response: `data.exchange_rate`, `data.rate_token` (plus expiry if supplied)
- **Validate Transfer**:
  - `POST https://api.derivws.com/wallet/v1/transfers/validate`
  - Scope: `payment`
  - Body: validated transfer payload (`from_account`/`to_account` or wallet/account IDs, `amount`, `currency`, `request_id`)
- **Same-Currency Wallet/Account Transfer**:
  - `POST https://api.derivws.com/wallet/v1/transfers`
  - Scope: `payment`
  - Body: `request_id` (UUID idempotency key), source, destination, amount, currency
- **Cross-Currency Exchange Transfer**:
  - `POST https://api.derivws.com/wallet/v1/transfers/exchange`
  - Scope: `payment`
  - Body: `request_id` (UUID), `rate_token`, source, destination, amount
- **Transfer Platforms**:
  - `POST https://api.derivws.com/wallet/v1/transfers/platforms`
  - Scope: `payment`

### 2.7 Partner & App Markup Owner Endpoints — `VERIFIED-FROM-DOCS` (Schema fields verified dynamically via `scripts/deriv-probe.mjs`)
- **App Markup Statistics**:
  - `GET https://api.derivws.com/applications/v1/markup-statistics?date_from=YYYY-MM-DD&date_to=YYYY-MM-DD`
  - Required Scope: `application_read`
  - Headers: `Authorization: Bearer <DERIV_OWNER_PAT>` + `Deriv-App-ID: <DERIV_CLIENT_ID>` (or admin OAuth token with `application_read`)
  - Response Fields Relied On: `data` (parsed dynamically via tolerant Zod schema extracting per-currency/daily totals and raw JSON snapshot; exact nested field names marked `UNVERIFIED` until live PAT probe confirms via `scripts/deriv-probe.mjs`).
- **Partner Analytics Overview**:
  - `GET https://api.derivws.com/partners/analytics/v1/overview?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD`
  - Required Scope: Owner PAT / partner credentials (`Authorization: Bearer <DERIV_OWNER_PAT>` + `Deriv-App-ID`)
- **Partner Client Tags Check**:
  - `POST https://api.derivws.com/partners/client-tags/check`
  - Required Scope: Owner PAT / partner credentials (`Authorization: Bearer <DERIV_OWNER_PAT>` + `Deriv-App-ID`)

---

## 3. WebSocket Endpoints

### 3.1 Public Options Market Data WebSocket — `VERIFIED-FROM-DOCS`
- **URL**: `wss://api.derivws.com/trading/v1/options/ws/public`
- **Required Scope**: None (unauthenticated public market stream)
- **Messages Sent & Response Fields**:
  - `active_symbols`: `{ active_symbols: "brief", product_type: "basic", req_id }` -> `active_symbols[].{ underlying_symbol, underlying_symbol_name, market, submarket, pip_size, market_display_name, exchange_is_open, is_trading_suspended }`
  - `ticks_history` (streaming ticks for digit analytics): `{ ticks_history: "<symbol>", end: "latest", style: "ticks", count: 1000, subscribe: 1, req_id }` -> `history.{ prices, times }`, subsequent `tick.{ symbol, quote, epoch, pip_size }`, `subscription.id`
  - `ticks`: `{ ticks: "<symbol>", subscribe: 1, req_id }` -> `tick.{ symbol, quote, bid, ask, epoch, id }`, `subscription.id`
  - `forget` / `forget_all`: `{ forget: "<subscription_id>" }` / `{ forget_all: "ticks" }`
  - `ticks_history` (candles): `{ ticks_history: "<symbol>", adjust_start_time: 1, count, end: "latest", granularity, style: "candles", req_id }` -> `candles[].{ epoch, open, high, low, close }`
  - `contracts_for`: `{ contracts_for: "<symbol>", req_id }` -> `contracts_for.available[]`
  - `ping`: `{ ping: 1, req_id }` -> `pong`

### 3.2 Authenticated Options Trading & Live Balance WebSocket (via Per-Account OTP URL) — `VERIFIED-FROM-DOCS`
- **URL**: `wss://api.derivws.com/trading/v1/options/ws/{real|demo}?otp=<single_use_otp>` (minted via `POST /trading/v1/options/accounts/{account_id}/otp`)
- **Required Scope**: `trade`
- **Messages Sent & Response Fields**:
  - `balance` subscription: `{ balance: 1, subscribe: 1, req_id }` -> `balance.{ balance, currency, loginid }`
  - `ping`: `{ ping: 1, req_id }` -> `pong`
  - `proposal`: `{ proposal: 1, amount, basis: "stake", contract_type, currency, duration, duration_unit, underlying_symbol, barrier?, req_id }` (`CALL`, `PUT`, `DIGITOVER`, `DIGITUNDER`, `DIGITMATCH`, `DIGITDIFF`, `DIGITEVEN`, `DIGITODD`) -> `proposal.{ id, ask_price, payout, spot, longcode, contract_details?: { app_markup_amount?: number|string } }`
  - `buy`: `{ buy: "<proposal_id>", price: <ask_price>, req_id }` -> `buy.{ contract_id, transaction_id, buy_price, payout, spot }`
  - `sell`: `{ sell: <contract_id>, price: <price>, req_id }` -> `sell.{ sold_for, transaction_id }`
  - `proposal_open_contract`: `{ proposal_open_contract: 1, contract_id, req_id }` -> `proposal_open_contract.{ contract_id, is_sold, status, sell_price, payout, profit, buy_price, currency, exit_spot, exit_tick, current_spot, contract_details }`
  - `profit_table`: `{ profit_table: 1, description: 1, limit: 50, sort: "DESC", date_from?, req_id }` -> `profit_table.transactions[].{ contract_id, buy_price, sell_price, payout, sell_time }`
  - `statement`: `{ statement: 1, description: 1, limit: 50, date_from?, req_id }` -> `statement.transactions[].{ action_type, contract_id, amount, transaction_time }`

---

## 4. External Deriv Cashier Handoff Links — `UNVERIFIED`
- **URLs**: Configured via `VITE_DERIV_DEPOSIT_URL` / `VITE_DERIV_WITHDRAW_URL` / `VITE_DERIV_TRANSFER_URL` (default base `https://app.deriv.com` or `https://home.deriv.com`).
- **Status**: `UNVERIFIED` — Deriv's new developer documentation covers Wallet REST APIs (`/wallet/v1/*`) rather than deep-link query conventions for the new Cashier web UI. Opened externally in a new tab (`target="_blank" rel="noopener noreferrer"`) with no secrets or tokens attached (`scripts/check-env.mjs` enforces clean base URLs without query parameters or token substrings).
