import { PrismaClient } from '@prisma/client';
import { logger } from '../../server/services/logger.ts';

type PrismaDbStatus = 'UNKNOWN' | 'HEALTHY' | 'UNREACHABLE';

const CONNECTIVITY_COOLDOWN_MS = 15_000;

const globalForPrisma = globalThis as unknown as {
  __quantisPrisma?: PrismaClient;
  __quantisPrismaUrl?: string;
};

let dbStatus: PrismaDbStatus = 'UNKNOWN';
let nextProbeAt = 0;
let lastWarnAt = 0;
let lastDbErrorMessage: string | null = null;
let inFlightProbe: Promise<boolean> | null = null;

function sanitizeDbErrorMessage(errOrMessage: unknown): string {
  const raw =
    typeof errOrMessage === 'string'
      ? errOrMessage
      : errOrMessage instanceof Error
        ? errOrMessage.message
        : String(errOrMessage || 'Unknown database error');
  // Redact any embedded credentials in connection URLs
  const redacted = raw.replace(/postgres(?:ql)?:\/\/([^:@\s]+):([^@\s]+)@/gi, 'postgresql://$1:***@');
  const lastLine = redacted.split('\n').map((s) => s.trim()).filter(Boolean).pop() || redacted;
  return lastLine.slice(0, 260);
}

export function getLastDbErrorMessage(): string | null {
  return lastDbErrorMessage;
}

export function classifyDatabaseError(errOrMessage: unknown): {
  summary: string;
  code: string;
  hint: string;
} {
  const summary = sanitizeDbErrorMessage(errOrMessage);
  const lower = summary.toLowerCase();

  if (
    lower.includes('database_url is not configured') ||
    lower.includes('not configured')
  ) {
    return {
      summary,
      code: 'DB_URL_MISSING',
      hint: 'Set DATABASE_URL (Supabase IPv4 Transaction Pooler port 6543 with ?pgbouncer=true&connection_limit=1) in Vercel Environment Variables.',
    };
  }

  if (
    /db\.[a-z0-9-]+\.supabase\.co/i.test(summary) &&
    (lower.includes('enotfound') ||
      lower.includes('can\'t reach') ||
      lower.includes('enetunreach') ||
      lower.includes('getaddrinfo') ||
      lower.includes('please make sure your database server is running'))
  ) {
    return {
      summary,
      code: 'DB_DIRECT_HOST_UNREACHABLE',
      hint: 'DATABASE_URL uses the IPv6-only direct Supabase host (db.*.supabase.co). Switch DATABASE_URL to the Supabase IPv4 Transaction Pooler (*.pooler.supabase.com:6543?pgbouncer=true&connection_limit=1) and DIRECT_URL to Session Pooler port 5432.',
    };
  }

  if (lower.includes('enotfound') || lower.includes('eai_again') || lower.includes('getaddrinfo')) {
    return {
      summary,
      code: 'DB_HOST_NOT_FOUND',
      hint: 'Database hostname could not be resolved. Verify DATABASE_URL uses the exact Supabase IPv4 Transaction Pooler host (*.pooler.supabase.com:6543).',
    };
  }

  if (
    lower.includes('password authentication failed') ||
    lower.includes('tenant or user not found') ||
    lower.includes('28p01') ||
    lower.includes('sasl')
  ) {
    return {
      summary,
      code: 'DB_AUTH_FAILED',
      hint: 'PostgreSQL authentication failed. For Supabase pooler URLs, use username postgres.<project-ref> (not bare postgres) and URL-encode any special characters in the password.',
    };
  }

  if (
    (lower.includes('relation') && lower.includes('does not exist')) ||
    lower.includes('p2021') ||
    (lower.includes('table') && lower.includes('does not exist'))
  ) {
    return {
      summary,
      code: 'DB_MIGRATIONS_MISSING',
      hint: 'Required database tables are missing. Run: npx prisma migrate deploy --schema=./src/lib/db/schema.prisma',
    };
  }

  if (lower.includes('ssl') || lower.includes('certificate')) {
    return {
      summary,
      code: 'DB_SSL_ERROR',
      hint: 'PostgreSQL SSL negotiation failed. Verify your Supabase pooler connection string and ?sslmode=require parameter.',
    };
  }

  if (
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('etimedout') ||
    lower.includes('econnrefused') ||
    lower.includes('enetunreach') ||
    lower.includes('p1001') ||
    lower.includes('p1002') ||
    lower.includes('can\'t reach database server') ||
    lower.includes('please make sure your database server is running')
  ) {
    return {
      summary,
      code: 'DB_CONNECTION_TIMEOUT',
      hint: 'Unable to reach PostgreSQL. Confirm DATABASE_URL points to Supabase Transaction Pooler (*.pooler.supabase.com:6543?pgbouncer=true&connection_limit=1) and that the Supabase project is active (not paused).',
    };
  }

  return {
    summary,
    code: 'DATABASE_UNAVAILABLE',
    hint: 'Verify DATABASE_URL (Supabase IPv4 Transaction Pooler port 6543 with ?pgbouncer=true&connection_limit=1) and confirm Prisma migrations are applied.',
  };
}

export function getNormalizedDatabaseUrl(): string | null {
  const raw = process.env.DATABASE_URL?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    const isSupabasePooler =
      parsed.port === '6543' || parsed.hostname.toLowerCase().includes('pooler.supabase.com');
    if (isSupabasePooler) {
      if (!parsed.searchParams.has('pgbouncer')) {
        parsed.searchParams.set('pgbouncer', 'true');
      }
      if (process.env.VERCEL && !parsed.searchParams.has('connection_limit')) {
        parsed.searchParams.set('connection_limit', '1');
      }
    }
    return parsed.toString();
  } catch {
    return raw;
  }
}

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
  const cleanReason = sanitizeDbErrorMessage(reason);
  lastDbErrorMessage = cleanReason;
  dbStatus = 'UNREACHABLE';
  nextProbeAt = now + CONNECTIVITY_COOLDOWN_MS;
  if (now - lastWarnAt >= CONNECTIVITY_COOLDOWN_MS) {
    lastWarnAt = now;
    const isProduction = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
    if (isProduction) {
      console.error('database error:', cleanReason);
    }
    logger.warn(
      isProduction
        ? 'PostgreSQL database unreachable in production; DB calls gated until reconnect probe succeeds'
        : 'PostgreSQL database unreachable; using local transactional persistence until next health probe',
      {
        retryInSeconds: Math.round(CONNECTIVITY_COOLDOWN_MS / 1000),
        reason: cleanReason,
      }
    );
  }
}

function ensureRawPrismaInstance(): PrismaClient | null {
  const dbUrl = getNormalizedDatabaseUrl();
  if (!dbUrl) {
    lastDbErrorMessage = 'DATABASE_URL is not configured.';
    return null;
  }
  if (globalForPrisma.__quantisPrisma && globalForPrisma.__quantisPrismaUrl === dbUrl) {
    return globalForPrisma.__quantisPrisma;
  }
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
      const cleanErr = sanitizeDbErrorMessage(event.message);
      lastDbErrorMessage = cleanErr;
      logger.error('Prisma engine error', { error: cleanErr });
    });
    globalForPrisma.__quantisPrisma = client;
    globalForPrisma.__quantisPrismaUrl = dbUrl;
    return client;
  } catch (err) {
    const cleanErr = sanitizeDbErrorMessage(err);
    lastDbErrorMessage = cleanErr;
    console.error('database error: Failed to instantiate Prisma client:', cleanErr);
    logger.error('Failed to instantiate Prisma client', { error: cleanErr });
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
          setTimeout(() => reject(new Error("Can't reach database server (probe timeout)")), 3500)
        ),
      ]);
      dbStatus = 'HEALTHY';
      lastDbErrorMessage = null;
      nextProbeAt = 0;
      return true;
    } catch (err: unknown) {
      const cleanErr = sanitizeDbErrorMessage(err);
      lastDbErrorMessage = cleanErr;
      if (isPrismaConnectivityError(err)) {
        tripConnectivityBreaker(cleanErr);
      } else {
        console.error('database error:', cleanErr);
        logger.warn('PostgreSQL connectivity probe failed', { error: cleanErr });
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
  const cleanErr = sanitizeDbErrorMessage(err);
  if (isPrismaConnectivityError(err)) {
    tripConnectivityBreaker(cleanErr);
    return;
  }
  lastDbErrorMessage = cleanErr;
  logger.error(message, {
    ...meta,
    error: cleanErr,
  });
}

export function getPrismaClient(): PrismaClient | null {
  const client = ensureRawPrismaInstance();
  if (!client) return null;

  if (dbStatus === 'UNREACHABLE') {
    if (Date.now() >= nextProbeAt) {
      nextProbeAt = Date.now() + CONNECTIVITY_COOLDOWN_MS;
      void probePrismaConnectivity();
    }
    return null;
  }

  return client;
}
