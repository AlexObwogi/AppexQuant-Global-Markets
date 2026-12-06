#!/usr/bin/env node
/**
 * QUANTIS — Deriv New API Live Schema Probe
 * Probes live Deriv REST & WebSocket endpoints and logs ONLY HTTP statuses,
 * top-level keys, item keys, and typeof field types.
 * NEVER logs tokens, headers, cookies, OTP URLs, or raw PII values.
 *
 * Usage:
 *   DERIV_ACCESS_TOKEN=... DERIV_OWNER_PAT=... DERIV_CLIENT_ID=... node scripts/deriv-probe.mjs
 */

import WebSocket from 'ws';

const apiRoot = (process.env.DERIV_API_ROOT_URL || 'https://api.derivws.com').replace(/\/+$/, '');
const wsPublicUrl = `${apiRoot.replace(/^http/, 'ws')}/trading/v1/options/ws/public`;
const accessToken = (process.env.DERIV_ACCESS_TOKEN || '').trim();
const ownerPat = (process.env.DERIV_OWNER_PAT || '').trim();
const clientId = (process.env.DERIV_CLIENT_ID || '').trim();

function summarizeSchema(value, depth = 0) {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    if (value.length === 0) return 'array(empty)';
    return {
      _type: `array(len=${value.length})`,
      sampleItem: summarizeSchema(value[0], depth + 1),
    };
  }
  if (typeof value === 'object') {
    if (depth >= 4) return 'object(max_depth)';
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = summarizeSchema(v, depth + 1);
    }
    return out;
  }
  return typeof value;
}

async function probeRest(label, url, headers) {
  try {
    const resp = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...headers,
      },
    });
    const text = await resp.text();
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { nonJsonLength: text.length };
    }
    console.log(`\n[REST] ${label}`);
    console.log(
      JSON.stringify(
        {
          endpoint: new URL(url).pathname,
          status: resp.status,
          ok: resp.ok,
          topLevelKeys: parsed && typeof parsed === 'object' ? Object.keys(parsed) : [],
          schema: summarizeSchema(parsed),
        },
        null,
        2
      )
    );
  } catch (err) {
    console.log(`\n[REST] ${label} FAILED:`, err instanceof Error ? err.message : 'Request failed');
  }
}

function sendWsRpc(ws, payload, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    const reqId = Math.floor(Math.random() * 1_000_000) + 1;
    const timer = setTimeout(() => {
      ws.off('message', onMessage);
      reject(new Error(`WS RPC timeout for keys=${Object.keys(payload).join(',')}`));
    }, timeoutMs);

    const onMessage = (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg.req_id === reqId) {
          clearTimeout(timer);
          ws.off('message', onMessage);
          resolve(msg);
        }
      } catch {
        // ignore parse noise
      }
    };

    ws.on('message', onMessage);
    ws.send(JSON.stringify({ ...payload, req_id: reqId }));
  });
}

async function probePublicWs() {
  console.log(`\n[WS] Probing public Options WS (${wsPublicUrl})`);
  const ws = new WebSocket(wsPublicUrl);
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Public WS connect timeout')), 10_000);
    ws.once('open', () => {
      clearTimeout(t);
      resolve();
    });
    ws.once('error', (err) => {
      clearTimeout(t);
      reject(err);
    });
  });

  try {
    const activeSymbols = await sendWsRpc(ws, { active_symbols: 'brief' });
    console.log('active_symbols schema:', JSON.stringify(summarizeSchema(activeSymbols), null, 2));

    const history = await sendWsRpc(ws, {
      ticks_history: 'R_100',
      style: 'candles',
      granularity: 60,
      count: 5,
      end: 'latest',
    });
    console.log('ticks_history(candles) schema:', JSON.stringify(summarizeSchema(history), null, 2));

    const contracts = await sendWsRpc(ws, { contracts_for: 'R_100' });
    console.log('contracts_for schema:', JSON.stringify(summarizeSchema(contracts), null, 2));

    const publicProposal = await sendWsRpc(ws, {
      proposal: 1,
      underlying_symbol: 'R_100',
      contract_type: 'CALL',
      amount: 10,
      basis: 'stake',
      currency: 'USD',
      duration: 5,
      duration_unit: 't',
    });
    console.log('public proposal schema:', JSON.stringify(summarizeSchema(publicProposal), null, 2));
  } finally {
    ws.close();
  }
}

async function probeOtpWs() {
  if (!accessToken) {
    console.log('\n[WS] Skipping OTP WS probe (DERIV_ACCESS_TOKEN not set).');
    return;
  }

  console.log('\n[REST+WS] Minting OTP WS URL for schema comparison...');
  const resp = await fetch(`${apiRoot}/trading/v1/options/ws/url`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({}),
  });
  const body = await resp.json().catch(() => ({}));
  console.log('OTP mint status:', resp.status, 'topLevelKeys:', Object.keys(body || {}));
  const otpUrl = body?.data?.url || body?.url;
  if (!resp.ok || typeof otpUrl !== 'string') {
    console.log('OTP WS URL unavailable; skipping authenticated WS proposal probe.');
    return;
  }

  const ws = new WebSocket(otpUrl);
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('OTP WS connect timeout')), 10_000);
    ws.once('open', () => {
      clearTimeout(t);
      resolve();
    });
    ws.once('error', (err) => {
      clearTimeout(t);
      reject(err);
    });
  });

  try {
    const authProposal = await sendWsRpc(ws, {
      proposal: 1,
      underlying_symbol: 'R_100',
      contract_type: 'CALL',
      amount: 10,
      basis: 'stake',
      currency: 'USD',
      duration: 5,
      duration_unit: 't',
    });
    console.log('authenticated proposal schema:', JSON.stringify(summarizeSchema(authProposal), null, 2));
  } finally {
    ws.close();
  }
}

async function main() {
  await probePublicWs().catch((err) => {
    console.log('[WS] Public WS probe error:', err instanceof Error ? err.message : String(err));
  });

  if (accessToken) {
    await probeRest('Options Accounts', `${apiRoot}/trading/v1/options/accounts`, {
      Authorization: `Bearer ${accessToken}`,
    });
    await probeRest('Account Nickname', `${apiRoot}/account/v1/nickname`, {
      Authorization: `Bearer ${accessToken}`,
    });
    await probeRest('Wallet Balances', `${apiRoot}/wallet/v1/wallets`, {
      Authorization: `Bearer ${accessToken}`,
    });
    await probeRest('Wallet Main Transactions', `${apiRoot}/wallet/v1/transactions/main`, {
      Authorization: `Bearer ${accessToken}`,
    });
    await probeOtpWs().catch((err) => {
      console.log('[WS] OTP WS probe error:', err instanceof Error ? err.message : String(err));
    });
  } else {
    console.log('\n[REST] Skipping user-scoped endpoints (DERIV_ACCESS_TOKEN not set).');
  }

  if (ownerPat && clientId) {
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    await probeRest(
      'App Markup Statistics',
      `${apiRoot}/applications/v1/markup-statistics?date_from=${yesterday}&date_to=${today}`,
      {
        Authorization: `Bearer ${ownerPat}`,
        'Deriv-App-ID': clientId,
      }
    );
  } else {
    console.log('\n[REST] Skipping /applications/v1/markup-statistics (DERIV_OWNER_PAT or DERIV_CLIENT_ID not set).');
  }
}

main().catch((err) => {
  console.error('Probe failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
