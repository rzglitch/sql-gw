import type { FastifyRequest, preHandlerHookHandler } from 'fastify';
import { AppError } from '../errors/app-error.js';
import { verifyAppToken } from './jwt.js';

export const authHook: preHandlerHookHandler = async (request: FastifyRequest) => {
  const authHeader = request.headers.authorization;
  if (!authHeader) {
    throw AppError.unauthorized('Missing Authorization header', 'MISSING_AUTH_HEADER');
  }

  const [scheme, token] = authHeader.split(' ');
  if (scheme !== 'Bearer' || !token) {
    throw AppError.unauthorized(
      'Authorization header must use Bearer <token> format',
      'INVALID_AUTH_HEADER'
    );
  }

  const { namespace } = await verifyAppToken(token);

  request.tenant = {
    appId: namespace,
    namespace,
    token,
  };
};
