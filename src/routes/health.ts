import type { FastifyPluginAsync } from 'fastify';
import { clientPool } from '../libsql/client-pool.js';

export const healthRoutes: FastifyPluginAsync = async (app) => {
  app.get('/health', async () => {
    return {
      status: 'ok',
      uptimeSeconds: Math.floor(process.uptime()),
      pool: clientPool.stats(),
    };
  });
};
