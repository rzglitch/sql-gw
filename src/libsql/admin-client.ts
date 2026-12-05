import { Pool } from 'undici';
import { env } from '../config/env.js';
import { AppError } from '../errors/app-error.js';
import { assertValidNamespace } from './sql-guard.js';

class SqldAdminClient {
  private readonly pool: Pool;

  constructor() {
    this.pool = new Pool(env.SQLD_ADMIN_URL, {
      connections: 32,
      pipelining: 1,
      keepAliveTimeout: 30_000,
      keepAliveMaxTimeout: 120_000,
      headersTimeout: 10_000,
      bodyTimeout: 15_000,
    });
  }

  async checkNamespaceExists(namespace: string): Promise<void> {
    assertValidNamespace(namespace);

    const { statusCode, body } = await this.pool.request({
      path: `/v1/namespaces/${encodeURIComponent(namespace)}/stats`,
      method: 'GET',
      headers: {
        'content-type': 'application/json',
      }
    });

    const text = await body.text();

    if (statusCode >= 200 && statusCode < 300) {
      return;
    }

    if (statusCode === 404) {
      throw AppError.notFound(
        `Application namespace "${namespace}" does not exist`,
        'NAMESPACE_NOT_FOUND'
      );
    }

    throw AppError.upstream(
      `Failed to provision namespace "${namespace}" (sqld status ${statusCode})`,
      text || undefined
    );
  }

  async createNamespace(namespace: string): Promise<void> {
    assertValidNamespace(namespace);

    const { statusCode, body } = await this.pool.request({
      path: `/v1/namespaces/${encodeURIComponent(namespace)}/create`,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({}),
    });

    const text = await body.text();

    if (statusCode >= 200 && statusCode < 300) {
      return;
    }

    if (statusCode === 409 || /already exists/i.test(text)) {
      throw AppError.conflict(
        `Application namespace "${namespace}" already exists`,
        'NAMESPACE_EXISTS'
      );
    }

    throw AppError.upstream(
      `Failed to provision namespace "${namespace}" (sqld status ${statusCode})`,
      text || undefined
    );
  }

  async deleteNamespace(namespace: string): Promise<void> {
    assertValidNamespace(namespace);

    const { statusCode, body } = await this.pool.request({
      path: `/v1/namespaces/${encodeURIComponent(namespace)}`,
      method: 'DELETE'
    });

    const text = await body.text();

    if (statusCode >= 200 && statusCode < 300) {
      return;
    }

    if (statusCode === 404 || /not found|does not exist/i.test(text)) {
      throw AppError.notFound(
        `Application namespace "${namespace}" does not exist`,
        'NAMESPACE_NOT_FOUND'
      );
    }

    throw AppError.upstream(
      `Failed to delete namespace "${namespace}" (sqld status ${statusCode})`,
      text || undefined
    );
  }

  async close(): Promise<void> {
    await this.pool.close();
  }
}

export const adminClient = new SqldAdminClient();
