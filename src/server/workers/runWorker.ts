import 'dotenv/config';
import { fetchActiveWorkspacesFromPrisma, verifyMigrationsAppliedInPrisma } from '../../lib/db/prismaRepo.ts';
import { derivGateway } from '../deriv/gateway.ts';
import { leaderLock } from '../services/leaderLock.ts';
import { logger } from '../services/logger.ts';
import { assertProductionEnvValidOrExit } from '../services/prodConfig.ts';
import { checkDatabaseReadiness, store } from '../store/persistence.ts';
import { botEngine } from './botEngine.ts';
import { tradeSettler } from './tradeSettler.ts';

async function main() {
  assertProductionEnvValidOrExit();

  const dbStatus = await checkDatabaseReadiness();
  if (!dbStatus.connected) {
    if (process.env.NODE_ENV === 'production') {
      logger.error('Worker failed database readiness check', { detail: dbStatus.detail });
      process.exit(1);
    }
    logger.info('Worker PostgreSQL unavailable in non-production mode; starting local loops', { detail: dbStatus.detail });
  } else {
    const mig = await verifyMigrationsAppliedInPrisma();
    if (!mig.applied) {
      if (process.env.NODE_ENV === 'production') {
        logger.error('Worker failed Prisma migration verification', { reason: mig.reason });
        process.exit(1);
      }
      logger.info('Worker Prisma migration check skipped in non-production mode', { reason: mig.reason });
    }
    const hydrated = await fetchActiveWorkspacesFromPrisma();
    store.hydrateActiveWorkspacesFromPersistence(hydrated.workspaces, hydrated.derivConnections);
    await store.hydrateSignalsFromPrisma();
    logger.info('Worker hydrated active workspaces from PostgreSQL', hydrated.counts);
  }

  const startActiveLoops = () => {
    derivGateway.connect().catch(() => {});
    botEngine.startLoop(8000);
    tradeSettler.startLoop(2500);
  };

  const stopActiveLoops = () => {
    botEngine.stopLoop();
    tradeSettler.stopLoop();
    derivGateway.disconnect();
  };

  const useLeaderLock =
    leaderLock.hasConnectionUrl() && (process.env.NODE_ENV === 'production' || dbStatus.connected);
  if (useLeaderLock) {
    await leaderLock.start({
      onAcquire: () => startActiveLoops(),
      onLose: () => stopActiveLoops(),
    });
  } else {
    startActiveLoops();
  }

  const shutdown = async () => {
    stopActiveLoops();
    await leaderLock.stop();
    store.flushSync();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  logger.error('Worker fatal startup error', {
    error: err instanceof Error ? err.message : 'Unknown worker startup error',
  });
  process.exit(1);
});
