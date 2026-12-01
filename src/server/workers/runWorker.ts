import 'dotenv/config';
import { derivGateway } from '../deriv/gateway.ts';
import { botEngine } from './botEngine.ts';
import { store, checkDatabaseReadiness } from '../store/persistence.ts';

async function main() {
  const dbStatus = await checkDatabaseReadiness();
  console.log(`[QUANTIS Worker] Starting background worker (${dbStatus.mode})...`);

  await derivGateway.connect().catch((err) => {
    console.warn('[QUANTIS Worker] Initial Deriv feed connection pending:', err?.message || err);
  });

  botEngine.startLoop(5000);

  const shutdown = () => {
    console.log('[QUANTIS Worker] Graceful shutdown initiated...');
    botEngine.stopLoop();
    derivGateway.disconnect();
    store.flushSync();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[QUANTIS Worker] Fatal startup error:', err);
  process.exit(1);
});
