import { LibsqlError } from '@libsql/client';
import type { FastifyError, FastifyInstance } from 'fastify';
import { ZodError } from 'zod';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }

  static badRequest(message: string, details?: unknown, code = 'BAD_REQUEST'): AppError {
    return new AppError(400, code, message, details);
  }

  static unauthorized(message = 'Unauthorized', code = 'UNAUTHORIZED'): AppError {
    return new AppError(401, code, message);
  }

  static forbidden(message = 'Forbidden', code = 'FORBIDDEN'): AppError {
    return new AppError(403, code, message);
  }

  static notFound(message = 'Resource not found', code = 'NOT_FOUND'): AppError {
    return new AppError(404, code, message);
  }

  static conflict(message: string, code = 'CONFLICT'): AppError {
    return new AppError(409, code, message);
  }

  static upstream(message: string, details?: unknown, code = 'UPSTREAM_ERROR'): AppError {
    return new AppError(502, code, message, details);
  }

  static internal(message = 'Internal server error', code = 'INTERNAL_ERROR'): AppError {
    return new AppError(500, code, message);
  }
}

function mapLibsqlError(err: LibsqlError): { statusCode: number; code: string; message: string } {
  const msg = err.message || 'Database error';
  const rawCode = err.code || 'LIBSQL_ERROR';

  if (
    rawCode === 'HRANA_WEBSOCKET_ERROR' ||
    rawCode === 'SERVER_ERROR' ||
    /unauthorized|forbidden|jwt|auth/i.test(msg)
  ) {
    if (/401|unauthorized|invalid.*token|jwt/i.test(msg)) {
      return { statusCode: 401, code: 'DB_UNAUTHORIZED', message: 'Database authentication failed' };
    }
    if (/403|forbidden|permission/i.test(msg)) {
      return { statusCode: 403, code: 'DB_FORBIDDEN', message: 'Namespace access denied' };
    }
    if (/404|namespace.*not found|does not exist/i.test(msg)) {
      return { statusCode: 404, code: 'NAMESPACE_NOT_FOUND', message: 'Application namespace not found' };
    }
  }

  if (
    /SQLITE_ERROR|SQLITE_CONSTRAINT|no such table|syntax error|unique constraint|not null constraint|foreign key/i.test(
      msg
    )
  ) {
    return { statusCode: 400, code: rawCode, message: msg };
  }

  return { statusCode: 502, code: rawCode, message: msg };
}

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      return reply.status(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details !== undefined ? { details: error.details } : {}),
        },
      });
    }

    if (error instanceof ZodError) {
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed',
          details: error.flatten().fieldErrors,
        },
      });
    }

    if (error instanceof LibsqlError) {
      const mapped = mapLibsqlError(error);
      request.log.warn({ err: error, mapped }, 'libSQL error');
      return reply.status(mapped.statusCode).send({
        error: {
          code: mapped.code,
          message: mapped.message,
        },
      });
    }

    const fastifyErr = error as FastifyError;
    if (typeof fastifyErr.statusCode === 'number' && fastifyErr.statusCode < 500) {
      return reply.status(fastifyErr.statusCode).send({
        error: {
          code: fastifyErr.code || 'REQUEST_ERROR',
          message: fastifyErr.message,
        },
      });
    }

    request.log.error({ err: error }, 'Unhandled server error');
    return reply.status(500).send({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected internal error occurred',
      },
    });
  });
}
