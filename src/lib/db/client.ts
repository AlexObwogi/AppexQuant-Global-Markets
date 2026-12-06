import { PrismaClient } from '@prisma/client';
import { logger } from '../../server/services/logger.ts';

type PrismaDbStatus = 'UNKNOWN' | 'HEALTHY' | 'UNREACHABLE';

const CONNECTIVITY_COOLDOWN_MS = 60_000;

let globalPrisma: PrismaClient | null = null;
let dbStatus: PrismaDbStatus = 'UNKNOWN';
let nextProbeAt = 0;
let lastWarnAt = 0;
let inFlightProbe: Promise<boolean> | null = null;

export function isPrismaConnectivityError(errOrMessage: unknown): boolean {
  const msg =
    typeof errOrMessage === 'string'
      ? errOrMessage
      : errOrMessage instanceof Error
        ? errOrMessage.message
        : String(errOrMessage || '');
  const code =
    typeof errOrMessage === 'object' && errOrMessage !== null && 'code' in errOrMessage
      ? String((errOrMessage as { code?: unknown }).code || '')
      : '';

  if (code === 'P1001' || code === 'P1002' || code === 'P1008' || code === 'P1017') {
    return true;
  }
  return /Can't reach database server|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|ENOTFOUND|Connection terminated|Server has closed the connection|Timed out fetching a new connection/i.test(
    msg
  );
}

function tripConnectivityBreaker(reason: string): void {
  const now = Date.now();
  dbStatus = 'UNREACHABLE';
  nextProbeAt = now + CONNECTIVITY_COOLDOWN_MS;
  if (now - lastWarnAt >= CONNECTIVITY_COOLDOWN_MS) {
    lastWarnAt = now;
    const isProduction = process.env.NODE_ENV === 'production' && !process.env.VITEST;
    logger.warn(
      isProduction
        ? 'PostgreSQL database unreachable in production; DB calls gated until reconnect probe succeeds'
        : 'PostgreSQL database unreachable; using local transactional persistence until next health probe',
      {
        retryInSeconds: Math.round(CONNECTIVITY_COOLDOWN_MS / 1000),
        reason: reason.split('\n').pop()?.trim() || reason.slice(0, 180),
      }
    );
  }
}

function ensureRawPrismaInstance(): PrismaClient | null {
  if (globalPrisma) return globalPrisma;
  const dbUrl = process.env.DATABASE_URL?.trim();
  if (!dbUrl) return null;
  try {
    const client = new PrismaClient({
      datasources: {
        db: { url: dbUrl },
      },
      log: [{ level: 'error', emit: 'event' }],
    });
    client.$on('error', (event) => {
      if (isPrismaConnectivityError(event.message)) {
        tripConnectivityBreaker(event.message);
        return;
      }
      logger.error('Prisma engine error', { error: event.message });
    });
    globalPrisma = client;
    return globalPrisma;
  } catch (err) {
    logger.error('Failed to instantiate Prisma client', {
      error: err instanceof Error ? err.message : 'Unknown error',
    });
    return null;
  }
}

export async function probePrismaConnectivity(): Promise<boolean> {
  const client = ensureRawPrismaInstance();
  if (!client) {
    dbStatus = 'UNREACHABLE';
    return false;
  }
  if (inFlightProbe) return inFlightProbe;

  inFlightProbe = (async () => {
    try {
      await Promise.race([
        client.$queryRaw`SELECT 1`,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Can't reach database server (probe timeout)")), 2500)
        ),
      ]);
      dbStatus = 'HEALTHY';
      nextProbeAt = 0;
      return true;
    } catch (err: unknown) {
      if (isPrismaConnectivityError(err)) {
        tripConnectivityBreaker(err instanceof Error ? err.message : 'Connectivity probe failed');
      } else {
        logger.warn('PostgreSQL connectivity probe failed', {
          error: err instanceof Error ? err.message : 'Unknown DB probe error',
        });
        dbStatus = 'UNREACHABLE';
        nextProbeAt = Date.now() + CONNECTIVITY_COOLDOWN_MS;
      }
      return false;
    } finally {
      inFlightProbe = null;
    }
  })();

  return inFlightProbe;
}

export function reportPrismaError(message: string, err: unknown, meta: Record<string, unknown> = {}): void {
  if (isPrismaConnectivityError(err)) {
    tripConnectivityBreaker(err instanceof Error ? err.message : String(err));
    return;
  }
  logger.error(message, {
    ...meta,
    error: err instanceof Error ? err.message : 'Unknown DB error',
  });
}

export function getPrismaClient(): PrismaClient | null {
  const client = ensureRawPrismaInstance();
  if (!client) return null;

  if (dbStatus === 'UNREACHABLE') {
    if (Date.now() >= nextProbeAt) {
      // Trigger a single background reconnect probe without flooding callers
      nextProbeAt = Date.now() + CONNECTIVITY_COOLDOWN_MS;
      void probePrismaConnectivity();
    }
    return null;
  }

  return client;
}

export function resetPrismaBreakerForTests(): void {
  dbStatus = 'UNKNOWN';
  nextProbeAt = 0;
  lastWarnAt = 0;
  inFlightProbe = null;
}
