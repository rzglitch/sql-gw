import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),

  SQLD_HTTP_URL: z.string().url().default('http://127.0.0.1:8080'),
  SQLD_ADMIN_URL: z.string().url().default('http://127.0.0.1:8081'),
  SQLD_NAMESPACE_DOMAIN: z.string().min(1).default('sqld.local'),

  JWT_PRIVATE_KEY_PATH: z.string().min(1).default('./keys/jwt_private.pem'),
  JWT_PUBLIC_KEY_PATH: z.string().min(1).default('./keys/jwt_public.pem'),
  JWT_ISSUER: z.string().min(1).default('sql-gw'),
  JWT_DEFAULT_EXPIRES_IN: z.string().min(1).default('30d'),

  ADMIN_API_KEY: z.string().min(16, 'ADMIN_API_KEY must be at least 16 characters'),

  CLIENT_CACHE_MAX: z.coerce.number().int().min(1).max(100_000).default(5000),
  CLIENT_CACHE_TTL_MS: z.coerce.number().int().min(1000).default(600_000),
  HTTP_POOL_CONNECTIONS: z.coerce.number().int().min(1).max(4096).default(256),
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(1000),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
export type Env = typeof env;
