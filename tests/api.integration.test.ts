import http from 'http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server.ts';
import { store } from '../src/server/store/persistence.ts';

let server: http.Server;
let baseUrl = '';

async function reqJson(
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {}
) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, text };
}

describe('QUANTIS API Integration & Security Boundaries', () => {
  beforeAll(async () => {
    const app = await createApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    store.resetForTests();
  });

  it('registers, authenticates, isolates user data, enforces RBAC, and revokes sessions on logout', async () => {
    const regA = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'usera@quantis.test', password: 'Password123', fullName: 'Trader A', country: 'KE' },
    });
    expect(regA.status).toBe(201);
    const tokenA = String(regA.json.accessToken);

    const regB = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'userb@quantis.test', password: 'Password123', fullName: 'Trader B', country: 'ZA' },
    });
    expect(regB.status).toBe(201);
    const tokenB = String(regB.json.accessToken);

    // User A creates a strategy
    const createdStr = await reqJson('/api/strategies', {
      method: 'POST',
      token: tokenA,
      body: {
        name: 'Alpha Private Strategy',
        templateKey: 'RSI_REVERSAL',
        description: 'Private',
        dsl: {
          combinator: 'AND',
          timeframe: '60',
          contractDirection: 'CALL',
          duration: 5,
          durationUnit: 't',
          entryConditions: [
            { id: '1', leftIndicator: 'RSI', leftPeriod: 14, operator: 'LT', rightType: 'VALUE', rightValue: 30 },
          ],
          exitConditions: [],
        },
      },
    });
    expect(createdStr.status).toBe(201);
    const strategyId = String((createdStr.json.strategy as { id: string }).id);

    // User B cannot delete User A's strategy
    const crossDelete = await reqJson(`/api/strategies/${strategyId}`, {
      method: 'DELETE',
      token: tokenB,
    });
    expect(crossDelete.status).toBe(404);

    // Non-admin user cannot access admin endpoints
    const forbiddenAdmin = await reqJson('/api/admin/overview', { token: tokenA });
    expect(forbiddenAdmin.status).toBe(403);

    // Logout revokes session token immediately
    const out = await reqJson('/api/auth/logout', { method: 'POST', token: tokenA });
    expect(out.status).toBe(200);

    const afterLogout = await reqJson('/api/auth/me', { token: tokenA });
    expect(afterLogout.status).toBe(401);
  });

  it('handles Deriv OAuth callback edge cases cleanly without raw HTTP 400/500 failures', async () => {
    const missingParams = await reqJson('/api/deriv/callback');
    expect(missingParams.status).toBe(200);
    expect(missingParams.text).toContain('OAUTH_AUTH_ERROR');

    const cancelled = await reqJson('/api/deriv/callback?error=access_denied&error_description=User+cancelled');
    expect(cancelled.status).toBe(200);
    expect(cancelled.text).toContain('User cancelled');
  });

  it('rejects martingale bots and executes simulated lab backtest cleanly', async () => {
    const reg = await reqJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'quant@quantis.test', password: 'Password123', fullName: 'Quant Ops' },
    });
    const token = String(reg.json.accessToken);

    const badBot = await reqJson('/api/bots', {
      method: 'POST',
      token,
      body: {
        name: 'Unsafe Bot',
        symbol: 'R_100',
        accountLoginId: 'VRTC100',
        accountMode: 'demo',
        contractType: 'CALL',
        templateKey: 'RSI_REVERSAL',
        stake: 10,
        martingaleMultiplier: 2,
      },
    });
    expect(badBot.status).toBe(400);

    const candles = Array.from({ length: 60 }, (_, i) => ({
      time: 1700000000 + i * 60,
      open: 100 + Math.sin(i * 0.4),
      high: 102 + Math.sin(i * 0.4),
      low: 98 + Math.sin(i * 0.4),
      close: 100.5 + Math.cos(i * 0.4),
    }));

    const backtest = await reqJson('/api/lab/backtest', {
      method: 'POST',
      token,
      body: {
        symbol: 'R_100',
        stake: 10,
        candles,
        dsl: {
          combinator: 'AND',
          timeframe: '60',
          contractDirection: 'CALL',
          duration: 5,
          durationUnit: 't',
          entryConditions: [
            { id: 'r1', leftIndicator: 'RSI', leftPeriod: 14, operator: 'LT', rightType: 'VALUE', rightValue: 55 },
          ],
          exitConditions: [],
        },
      },
    });
    expect(backtest.status).toBe(200);
    expect((backtest.json.report as { isSimulated: boolean }).isSimulated).toBe(true);
  });
});
