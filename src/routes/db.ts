import type { InArgs, ResultSet } from '@libsql/client';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { authHook } from '../auth/auth-hook.js';
import { AppError } from '../errors/app-error.js';
import { clientPool } from '../libsql/client-pool.js';
import { validateQueryStatement, validateSchemaStatement } from '../libsql/sql-guard.js';

const sqlPrimitiveSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const sqlArgsSchema = z
  .union([z.array(sqlPrimitiveSchema), z.record(z.string(), sqlPrimitiveSchema)])
  .optional();

const schemaRequestSchema = z.object({
  statements: z.array(z.string().min(1).max(16_384)).min(1).max(50),
});

const singleQuerySchema = z.object({
  sql: z.string().min(1).max(32_768),
  args: sqlArgsSchema,
});

const batchQuerySchema = z.object({
  statements: z
    .array(
      z.object({
        sql: z.string().min(1).max(32_768),
        args: sqlArgsSchema,
      })
    )
    .min(1)
    .max(100),
  mode: z.enum(['write', 'read', 'deferred']).default('write'),
});

const queryRequestSchema = z.union([singleQuerySchema, batchQuerySchema]);

function toJsonSafeValue(value: unknown): unknown {
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (value instanceof ArrayBuffer) {
    return Buffer.from(value).toString('base64');
  }
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64');
  }
  return value;
}

function serializeResult(rs: ResultSet) {
  const rows = rs.rows.map((row) => {
    const obj: Record<string, unknown> = {};
    for (const col of rs.columns) {
      obj[col] = toJsonSafeValue(row[col]);
    }
    return obj;
  });

  return {
    columns: rs.columns,
    rows,
    rowsAffected: rs.rowsAffected,
    lastInsertRowid: rs.lastInsertRowid !== undefined ? rs.lastInsertRowid.toString() : null,
  };
}

export const dbRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', authHook);

  app.post('/api/db/schema', async (request, reply) => {
    const tenant = request.tenant;
    if (!tenant) {
      throw AppError.unauthorized();
    }

    const { statements } = schemaRequestSchema.parse(request.body);
    const validatedStatements = statements.map((stmt) => validateSchemaStatement(stmt));

    const client = clientPool.getClient(tenant.namespace, tenant.token);
    const results = await client.batch(validatedStatements, 'write');

    return reply.status(200).send({
      namespace: tenant.namespace,
      applied: results.length,
      results: results.map(serializeResult),
    });
  });

  app.post('/api/db/query', async (request, reply) => {
    const tenant = request.tenant;
    if (!tenant) {
      throw AppError.unauthorized();
    }

    const parsed = queryRequestSchema.parse(request.body);
    const client = clientPool.getClient(tenant.namespace, tenant.token);

    if ('sql' in parsed) {
      const sql = validateQueryStatement(parsed.sql);
      const rs = await client.execute({
        sql,
        args: (parsed.args ?? []) as InArgs,
      });

      return reply.status(200).send({
        namespace: tenant.namespace,
        ...serializeResult(rs),
      });
    }

    const validatedBatch = parsed.statements.map((item) => ({
      sql: validateQueryStatement(item.sql),
      args: (item.args ?? []) as InArgs,
    }));

    const results = await client.batch(validatedBatch, parsed.mode);

    return reply.status(200).send({
      namespace: tenant.namespace,
      mode: parsed.mode,
      results: results.map(serializeResult),
    });
  });
};
