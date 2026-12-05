import { buildApp } from './app.js';
import { initJwtKeys } from './auth/jwt.js';
import { env } from './config/env.js';
import { adminClient } from './libsql/admin-client.js';
import { clientPool } from './libsql/client-pool.js';

async function start(): Promise<void> {
  await initJwtKeys();

  const app = await buildApp();

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;

    app.log.info({ signal }, 'Received shutdown signal, draining connections...');

    const forceTimer = setTimeout(() => {
      app.log.error('Graceful shutdown timed out; forcing exit');
      process.exit(1);
    }, 10_000);
    forceTimer.unref();

    try {
      await app.close();
      await Promise.allSettled([clientPool.closeAll(), adminClient.close()]);
      clearTimeout(forceTimer);
      app.log.info('Graceful shutdown complete');
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, 'Error during graceful shutdown');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ host: env.HOST, port: env.PORT });
  app.log.info(`sql-gw listening on http://${env.HOST}:${env.PORT}`);
}

start().catch((err: unknown) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
