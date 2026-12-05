import { createHash } from 'node:crypto';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import { env } from './config/env.js';
import { registerErrorHandler } from './errors/app-error.js';
import { adminRoutes } from './routes/admin.js';
import { dbRoutes } from './routes/db.js';
import { healthRoutes } from './routes/health.js';

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: env.LOG_LEVEL,
    },
    trustProxy: true,
    keepAliveTimeout: 65_000,
    requestTimeout: 30_000,
    connectionTimeout: 10_000,
    maxRequestsPerSocket: 0,
    bodyLimit: 1_048_576,
  });

  await app.register(rateLimit, {
    global: true,
    max: env.RATE_LIMIT_MAX,
    timeWindow: env.RATE_LIMIT_WINDOW_MS,
    keyGenerator: (request) => {
      const auth = request.headers.authorization;
      if (auth) {
        return createHash('sha256').update(auth).digest('hex').slice(0, 24);
      }
      return request.ip;
    },
  });

  registerErrorHandler(app);

  await app.register(healthRoutes);
  await app.register(adminRoutes);
  await app.register(dbRoutes);

  return app;
}
