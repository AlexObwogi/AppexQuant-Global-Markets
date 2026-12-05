import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  connect: vi.fn(),
  end: vi.fn(),
  query: vi.fn(),
  on: vi.fn(),
  probe: vi.fn(),
  readiness: vi.fn(),
  signals: vi.fn(),
  users: vi.fn(),
  hydrate: vi.fn(),
}));

vi.mock('pg', () => ({ default: { Client: class {
  connect = mocks.connect;
  end = mocks.end;
  query = mocks.query;
  on = mocks.on;
} } }));
vi.mock('../src/lib/db/client.ts', () => ({ probePrismaConnectivity: mocks.probe }));
vi.mock('../src/lib/db/prismaRepo.ts', () => ({ listActiveBootUserIdsFromPrisma: mocks.users }));
vi.mock('../src/server/store/persistence.ts', () => ({
  checkDatabaseReadiness: mocks.readiness,
  store: { hydrateSignalsFromPrisma: mocks.signals },
}));
vi.mock('../src/server/deriv/oauth.ts', () => ({ hydrateUserFromPrisma: mocks.hydrate }));

import { prepareWorkerRuntime } from '../src/server/workers/runtimeSafety.ts';

describe('production worker startup', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('SESSION_SECRET', 'a'.repeat(32));
    vi.stubEnv('DATABASE_URL', 'postgresql://test:test@pool.example/test');
    vi.stubEnv('DIRECT_URL', 'postgresql://test:test@db.example/test');
    mocks.connect.mockResolvedValue(undefined);
    mocks.end.mockResolvedValue(undefined);
    mocks.query.mockResolvedValue({ rows: [{ acquired: true }] });
    mocks.probe.mockResolvedValue(true);
    mocks.readiness.mockResolvedValue({ connected: true });
    mocks.signals.mockResolvedValue(undefined);
    mocks.users.mockResolvedValue(['active-user']);
    mocks.hydrate.mockResolvedValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('rejects an unsafe secret and missing direct connection before starting', async () => {
    vi.stubEnv('SESSION_SECRET', 'short');
    await expect(prepareWorkerRuntime(vi.fn())).rejects.toThrow(/SESSION_SECRET/);
    vi.stubEnv('SESSION_SECRET', 'a'.repeat(32));
    vi.stubEnv('DIRECT_URL', '');
    await expect(prepareWorkerRuntime(vi.fn())).rejects.toThrow(/DIRECT_URL/);
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it('refuses startup on database failure or if another worker holds the lock', async () => {
    mocks.readiness.mockResolvedValueOnce({ connected: false });
    await expect(prepareWorkerRuntime(vi.fn())).rejects.toThrow(/unavailable/);
    expect(mocks.connect).not.toHaveBeenCalled();
    mocks.query.mockResolvedValueOnce({ rows: [{ acquired: false }] });
    await expect(prepareWorkerRuntime(vi.fn())).rejects.toThrow(/already holds/);
    expect(mocks.end).toHaveBeenCalledOnce();
    expect(mocks.signals).not.toHaveBeenCalled();
  });

  it('aborts and releases the lock when hydration fails', async () => {
    mocks.hydrate.mockResolvedValueOnce(false);
    await expect(prepareWorkerRuntime(vi.fn())).rejects.toThrow(/hydrate/);
    expect(mocks.users).toHaveBeenCalledWith(true);
    expect(mocks.hydrate).toHaveBeenCalledWith('active-user', true);
    expect(mocks.end).toHaveBeenCalledOnce();
  });

  it('hydrates before running and terminates on lost leadership', async () => {
    vi.useFakeTimers();
    const lost = vi.fn();
    await prepareWorkerRuntime(lost);
    expect(mocks.signals).toHaveBeenCalledWith(true);
    expect(mocks.hydrate).toHaveBeenCalledWith('active-user', true);
    const onError = mocks.on.mock.calls.find(([event]) => event === 'error')?.[1];
    expect(onError).toBeTypeOf('function');
    onError();
    onError();
    expect(lost).toHaveBeenCalledOnce();
  });
});
