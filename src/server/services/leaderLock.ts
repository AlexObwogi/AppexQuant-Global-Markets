import pkg from 'pg';
import { logger } from './logger.ts';

const { Client } = pkg;

// Fixed 2x int32 PostgreSQL advisory lock key pair for QUANTIS single-leader worker lock
const LEADER_LOCK_KEY_1 = 1364541774;
const LEADER_LOCK_KEY_2 = 1414091521;

export interface LeaderLockCallbacks {
  onAcquire?: () => void | Promise<void>;
  onLose?: () => void | Promise<void>;
}

function buildDirectSslConfig(conn: string) {
  const isProduction = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
  const isRemote = !conn.includes('localhost') && !conn.includes('127.0.0.1');
  if (!isRemote && !conn.includes('supabase') && !conn.includes('neon') && !isProduction) {
    return undefined;
  }
  const caCert = process.env.PG_CA_CERT || process.env.POSTGRES_CA_CERT;
  return {
    rejectUnauthorized: isProduction ? true : process.env.PG_REJECT_UNAUTHORIZED === 'false' ? false : true,
    ...(caCert ? { ca: caCert } : {}),
  };
}

class PostgresLeaderLock {
  private client: pkg.Client | null = null;
  private leader = false;
  private running = false;
  private checking = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastWarnAt = 0;
  private callbacks: LeaderLockCallbacks = {};

  public isLeader(): boolean {
    return this.leader;
  }

  public hasConnectionUrl(): boolean {
    return Boolean((process.env.DIRECT_URL || process.env.DATABASE_URL || '').trim());
  }

  public async start(callbacks: LeaderLockCallbacks = {}, pollIntervalMs = 10_000): Promise<boolean> {
    if (process.env.VERCEL) {
      return false;
    }
    this.callbacks = callbacks;
    if (this.running) {
      return this.leader;
    }
    this.running = true;

    await this.checkOrAcquire();

    this.timer = setInterval(() => {
      void this.checkOrAcquire();
    }, pollIntervalMs);
    this.timer.unref?.();

    return this.leader;
  }

  public async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }

    const wasLeader = this.leader;
    this.leader = false;

    if (wasLeader && this.callbacks.onLose) {
      try {
        await this.callbacks.onLose();
      } catch {
        // ignore callback cleanup error on shutdown
      }
    }

    await this.teardownClient(wasLeader);
  }

  private async handleUnexpectedLoss(reason: string): Promise<void> {
    const wasLeader = this.leader;
    this.leader = false;
    await this.teardownClient(false);
    if (wasLeader) {
      logger.warn('PostgreSQL leader advisory lock lost; stepping down', { reason });
      if (this.callbacks.onLose) {
        try {
          await this.callbacks.onLose();
        } catch {
          // ignore callback failure
        }
      }
    }
  }

  private async teardownClient(tryUnlock: boolean): Promise<void> {
    const activeClient = this.client;
    this.client = null;
    if (!activeClient) return;

    try {
      if (tryUnlock) {
        await activeClient.query('SELECT pg_advisory_unlock($1, $2)', [LEADER_LOCK_KEY_1, LEADER_LOCK_KEY_2]);
      }
    } catch {
      // ignore unlock error if socket already closed
    }
    try {
      await activeClient.end();
    } catch {
      // ignore close error
    }
  }

  private async ensureClientConnected(): Promise<pkg.Client | null> {
    if (this.client) return this.client;
    const conn = (process.env.DIRECT_URL || process.env.DATABASE_URL || '').trim();
    if (!conn) return null;

    const client = new Client({
      connectionString: conn,
      ssl: buildDirectSslConfig(conn),
      connectionTimeoutMillis: 4000,
    });

    client.on('error', (err: Error) => {
      if (this.client === client) {
        void this.handleUnexpectedLoss(err.message || 'pg client error');
      }
    });

    client.on('end', () => {
      if (this.client === client) {
        void this.handleUnexpectedLoss('pg client connection ended');
      }
    });

    await client.connect();
    this.client = client;
    return client;
  }

  public async checkOrAcquire(): Promise<boolean> {
    if (!this.running || this.checking) return this.leader;
    this.checking = true;

    try {
      const client = await this.ensureClientConnected();
      if (!client) {
        return false;
      }

      if (this.leader) {
        await client.query('SELECT 1');
        return true;
      }

      const res = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock($1, $2) AS locked',
        [LEADER_LOCK_KEY_1, LEADER_LOCK_KEY_2]
      );
      const acquired = Boolean(res.rows?.[0]?.locked);
      if (acquired) {
        this.leader = true;
        logger.info('Acquired PostgreSQL worker leader advisory lock');
        if (this.callbacks.onAcquire) {
          await this.callbacks.onAcquire();
        }
      }
      return this.leader;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unknown leader lock error';
      if (this.leader) {
        await this.handleUnexpectedLoss(msg);
      } else {
        await this.teardownClient(false);
        const now = Date.now();
        if (now - this.lastWarnAt >= 60_000) {
          this.lastWarnAt = now;
          if (process.env.NODE_ENV === 'production') {
            logger.warn('Standby instance failed checking PostgreSQL leader advisory lock', { error: msg });
          } else {
            logger.info('PostgreSQL leader advisory lock unavailable in non-production environment', { error: msg });
          }
        }
      }
      return false;
    } finally {
      this.checking = false;
    }
  }
}

export const leaderLock = new PostgresLeaderLock();
