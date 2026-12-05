import { createHash } from 'node:crypto';
import { createClient, type Client } from '@libsql/client';
import { LRUCache } from 'lru-cache';
import { Pool } from 'undici';
import { env } from '../config/env.js';

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 16);
}

function createNamespaceFetch(namespace: string, pool: Pool): typeof fetch {
  const virtualHost = `${namespace}.${env.SQLD_NAMESPACE_DOMAIN}`;

  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const requestObj = input instanceof Request ? input : null;
    const rawUrl = requestObj ? requestObj.url : input.toString();
    const parsedUrl = new URL(rawUrl);

    const method = (init?.method ?? requestObj?.method ?? 'GET').toUpperCase();

    const mergedHeaders = new Headers(requestObj?.headers);
    if (init?.headers) {
      const initHeaders = new Headers(init.headers);
      initHeaders.forEach((value, key) => {
        mergedHeaders.set(key, value);
      });
    }

    const headerRecord: Record<string, string> = {};
    mergedHeaders.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (lower !== 'host' && lower !== 'connection' && lower !== 'content-length') {
        headerRecord[lower] = value;
      }
    });
    // Route to the tenant namespace via Host header without requiring DNS/hosts entries.
    headerRecord['host'] = virtualHost;

    let bodyPayload: string | Uint8Array | undefined;
    if (init?.body !== undefined && init.body !== null) {
      if (typeof init.body === 'string') {
        bodyPayload = init.body;
      } else if (init.body instanceof Uint8Array) {
        bodyPayload = init.body;
      } else if (init.body instanceof ArrayBuffer) {
        bodyPayload = new Uint8Array(init.body);
      } else {
        bodyPayload = Buffer.from(await new Response(init.body).arrayBuffer());
      }
    } else if (requestObj && requestObj.body !== null) {
      bodyPayload = new Uint8Array(await requestObj.arrayBuffer());
    }

    const signal = init?.signal ?? requestObj?.signal ?? undefined;

    const { statusCode, headers, body } = await pool.request({
      path: `${parsedUrl.pathname}${parsedUrl.search}`,
      method: method as 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'HEAD' | 'OPTIONS',
      headers: headerRecord,
      body: bodyPayload,
      signal: signal ?? undefined,
    });

    const responseBuffer = Buffer.from(await body.arrayBuffer());
    const responseHeaders = new Headers();
    for (const [key, value] of Object.entries(headers)) {
      if (value === undefined) continue;
      const lower = key.toLowerCase();
      if (lower === 'transfer-encoding' || lower === 'connection') continue;
      if (Array.isArray(value)) {
        for (const item of value) {
          responseHeaders.append(key, item);
        }
      } else {
        responseHeaders.set(key, value);
      }
    }

    return new Response(statusCode === 204 || statusCode === 304 ? null : responseBuffer, {
      status: statusCode,
      headers: responseHeaders,
    });
  };
}

class TenantClientPool {
  private readonly httpPool: Pool;
  private readonly cache: LRUCache<string, Client>;

  constructor() {
    this.httpPool = new Pool(env.SQLD_HTTP_URL, {
      connections: env.HTTP_POOL_CONNECTIONS,
      pipelining: 1,
      keepAliveTimeout: 60_000,
      keepAliveMaxTimeout: 300_000,
      headersTimeout: 15_000,
      bodyTimeout: 30_000,
    });

    this.cache = new LRUCache<string, Client>({
      max: env.CLIENT_CACHE_MAX,
      ttl: env.CLIENT_CACHE_TTL_MS,
      updateAgeOnGet: true,
      dispose: (client) => {
        client.close();
      },
    });
  }

  getClient(namespace: string, token: string): Client {
    const cacheKey = `${namespace}:${hashToken(token)}`;
    const existing = this.cache.get(cacheKey);
    if (existing) {
      return existing;
    }

    const client = createClient({
      url: env.SQLD_HTTP_URL,
      authToken: token,
      fetch: createNamespaceFetch(namespace, this.httpPool),
    });

    this.cache.set(cacheKey, client);
    return client;
  }

  evictNamespace(namespace: string): number {
    const prefix = `${namespace}:`;
    let evicted = 0;
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) {
        this.cache.delete(key);
        evicted++;
      }
    }
    return evicted;
  }

  stats(): { cachedClients: number; maxClients: number; poolConnections: number } {
    return {
      cachedClients: this.cache.size,
      maxClients: env.CLIENT_CACHE_MAX,
      poolConnections: env.HTTP_POOL_CONNECTIONS,
    };
  }

  async closeAll(): Promise<void> {
    this.cache.clear();
    await this.httpPool.close();
  }
}

export const clientPool = new TenantClientPool();
