import pg from 'pg';
import { getSessionSigningKey } from '../services/crypto.ts';
import { logger } from '../services/logger.ts';
import { checkDatabaseReadiness, store } from '../store/persistence.ts';
import { probePrismaConnectivity } from '../../lib/db/client.ts';
import { listActiveBootUserIdsFromPrisma } from '../../lib/db/prismaRepo.ts';
import { hydrateUserFromPrisma } from '../deriv/oauth.ts';

export function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
}

export async function hydratePersistentRuntimeState(): Promise<void> {
  const reachable = await probePrismaConnectivity();
  if (!reachable) {
    if (isProductionRuntime()) throw new Error('PostgreSQL is unavailable; refusing to start workers.');
    return;
  }
  await store.hydrateSignalsFromPrisma(true);
  const userIds = await listActiveBootUserIdsFromPrisma(true);
  for (const userId of userIds) {
    if (!(await hydrateUserFromPrisma(userId, true))) {
      throw new Error(`Failed to hydrate an active worker workspace: ${userId}`);
    }
  }
  logger.info('Hydrated active worker workspaces from PostgreSQL', { count: userIds.length });
}

export async function prepareWorkerRuntime(onLockLost: () => void): Promise<void> {
  if (!isProductionRuntime()) {
    await hydratePersistentRuntimeState();
    return;
  }
  getSessionSigningKey();
  const databaseUrl = process.env.DATABASE_URL?.trim();
  const directUrl = process.env.DIRECT_URL?.trim();
  if (!databaseUrl || !directUrl) {
    throw new Error('DATABASE_URL and a session-direct DIRECT_URL to the same PostgreSQL database are required in production.');
  }
  const db = new URL(databaseUrl);
  const direct = new URL(directUrl);
  if (!['postgres:', 'postgresql:'].includes(direct.protocol) || db.pathname !== direct.pathname) {
    throw new Error('DIRECT_URL must point directly to the same PostgreSQL database as DATABASE_URL.');
  }
  if (direct.searchParams.get('pgbouncer') === 'true' || direct.hostname.includes('pooler') || direct.port === '6543') {
    throw new Error('DIRECT_URL must use a direct or session-pooled connection, not a transaction pooler.');
  }
  const dbStatus = await checkDatabaseReadiness();
  if (!dbStatus.connected || !(await probePrismaConnectivity())) {
    throw new Error('PostgreSQL is unavailable; refusing to start in production.');
  }
  for (const option of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'ssl']) {
    direct.searchParams.delete(option);
  }
  const client = new pg.Client({
    connectionString: direct.toString(),
    connectionTimeoutMillis: 3000,
    query_timeout: 5000,
    keepAlive: true,
    ssl: { rejectUnauthorized: true, ...(process.env.PG_CA_CERT || process.env.POSTGRES_CA_CERT ? { ca: process.env.PG_CA_CERT || process.env.POSTGRES_CA_CERT } : {}) },
  });
  let active = false;
  let lost = false;
  const fail = () => {
    if (!active || lost) return;
    lost = true;
    logger.error('Worker leadership connection lost; terminating to prevent overlapping workers.');
    onLockLost();
  };
  client.on('error', fail);
  client.on('end', fail);
  try {
    await client.connect();
    const result = await client.query<{ acquired: boolean }>('SELECT pg_try_advisory_lock($1, $2) AS acquired', [20821, 19028]);
    if (!result.rows[0]?.acquired) throw new Error('Another QUANTIS backend or worker already holds the production worker lock.');
    active = true;
    await hydratePersistentRuntimeState();
    if (lost) throw new Error('Worker leadership was lost during hydration.');
    const heartbeat = setInterval(() => {
      void Promise.all([client.query('SELECT 1'), probePrismaConnectivity()])
        .then(([, reachable]) => { if (!reachable) fail(); })
        .catch(fail);
    }, 5000);
    heartbeat.unref();
  } catch (err) {
    active = false;
    await client.end().catch(() => {});
    throw err;
  }
}
