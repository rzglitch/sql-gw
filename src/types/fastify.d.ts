import 'fastify';

export interface TenantContext {
  appId: string;
  namespace: string;
  token: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    tenant?: TenantContext;
  }
}
