import { timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';
import { signAppToken } from '../auth/jwt.js';
import { env } from '../config/env.js';
import { AppError } from '../errors/app-error.js';
import { adminClient } from '../libsql/admin-client.js';
import { clientPool } from '../libsql/client-pool.js';
import { assertValidNamespace } from '../libsql/sql-guard.js';

const createAppBodySchema = z.object({
  appId: z.string().min(3).max(63),
  expiresIn: z.string().min(2).max(20).optional(),
});

const deleteAppParamsSchema = z.object({
  appId: z.string().min(3).max(63),
});

const getAppParamsSchema = z.object({
  appId: z.string().min(3).max(63),
});

const getAppQuerySchema = z.object({
  expiresIn: z.string().min(2).max(20).optional(),
});

const adminAuthHook: preHandlerHookHandler = async (request) => {
  const headerKey = request.headers['x-admin-key'];
  if (typeof headerKey !== 'string') {
    throw AppError.unauthorized('Missing x-admin-key header', 'MISSING_ADMIN_KEY');
  }

  const provided = Buffer.from(headerKey, 'utf8');
  const expected = Buffer.from(env.ADMIN_API_KEY, 'utf8');

  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    throw AppError.forbidden('Invalid admin API key', 'INVALID_ADMIN_KEY');
  }
};

export const adminRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', adminAuthHook);

  app.get('/admin/apps/:appId', async (request, reply) => {
    const { appId } = getAppParamsSchema.parse(request.params);
    assertValidNamespace(appId);

    const { expiresIn } = getAppQuerySchema.parse(request.query);

    await adminClient.checkNamespaceExists(appId);

    const effectiveExpiry = expiresIn ?? env.JWT_DEFAULT_EXPIRES_IN;
    const token = await signAppToken(appId, effectiveExpiry);

    return reply.status(201).send({
      appId,
      namespace: appId,
      token,
      expiresIn: effectiveExpiry,
    });
  });

  app.post('/admin/apps', async (request, reply) => {
    const { appId, expiresIn } = createAppBodySchema.parse(request.body);
    assertValidNamespace(appId);

    await adminClient.createNamespace(appId);

    const effectiveExpiry = expiresIn ?? env.JWT_DEFAULT_EXPIRES_IN;
    const token = await signAppToken(appId, effectiveExpiry);

    return reply.status(201).send({
      appId,
      namespace: appId,
      token,
      expiresIn: effectiveExpiry,
    });
  });

  app.delete('/admin/apps/:appId', async (request, reply) => {
    const { appId } = deleteAppParamsSchema.parse(request.params);
    assertValidNamespace(appId);

    clientPool.evictNamespace(appId);
    await adminClient.deleteNamespace(appId);

    return reply.status(200).send({
      deleted: true,
      appId,
      namespace: appId,
    });
  });
};
