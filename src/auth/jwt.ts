import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { importPKCS8, importSPKI, jwtVerify, SignJWT, type JWTPayload } from 'jose';
import { env } from '../config/env.js';
import { AppError } from '../errors/app-error.js';
import { assertValidNamespace } from '../libsql/sql-guard.js';

type CryptoKeyLike = Awaited<ReturnType<typeof importPKCS8>>;

interface SqldPermissionClaims {
  rw?: {
    ns?: string[];
  };
  ro?: {
    ns?: string[];
  };
}

export interface AppJwtPayload extends JWTPayload {
  ns: string;
  p: SqldPermissionClaims;
}

let cachedPrivateKey: CryptoKeyLike | null = null;
let cachedPublicKey: CryptoKeyLike | null = null;

export async function initJwtKeys(): Promise<void> {
  const privatePem = readFileSync(resolve(process.cwd(), env.JWT_PRIVATE_KEY_PATH), 'utf8');
  const publicPem = readFileSync(resolve(process.cwd(), env.JWT_PUBLIC_KEY_PATH), 'utf8');

  cachedPrivateKey = await importPKCS8(privatePem, 'EdDSA');
  cachedPublicKey = await importSPKI(publicPem, 'EdDSA');
}

function getKeys(): { privateKey: CryptoKeyLike; publicKey: CryptoKeyLike } {
  if (!cachedPrivateKey || !cachedPublicKey) {
    throw AppError.internal('JWT keys have not been initialized');
  }
  return { privateKey: cachedPrivateKey, publicKey: cachedPublicKey };
}

export async function signAppToken(
  namespace: string,
  expiresIn: string = env.JWT_DEFAULT_EXPIRES_IN
): Promise<string> {
  assertValidNamespace(namespace);
  const { privateKey } = getKeys();

  // Include both `ns` (explicit app-level isolation claim) and `p.rw.ns`
  // (libSQL Server's native multi-namespace permission claim).
  return new SignJWT({
    ns: namespace,
    p: {
      rw: {
        ns: [namespace],
      },
    },
  })
    .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT' })
    .setIssuer(env.JWT_ISSUER)
    .setSubject(namespace)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(privateKey);
}

export async function verifyAppToken(
  token: string
): Promise<{ namespace: string; payload: AppJwtPayload }> {
  const { publicKey } = getKeys();

  let payload: JWTPayload;
  try {
    const result = await jwtVerify(token, publicKey, {
      algorithms: ['EdDSA'],
      issuer: env.JWT_ISSUER,
    });
    payload = result.payload;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid token';
    throw AppError.unauthorized(`JWT verification failed: ${message}`, 'INVALID_TOKEN');
  }

  const ns = payload.ns;
  if (typeof ns !== 'string') {
    throw AppError.unauthorized('JWT missing valid "ns" namespace claim', 'INVALID_TOKEN_CLAIMS');
  }

  assertValidNamespace(ns);

  const p = payload.p as SqldPermissionClaims | undefined;
  const rwNamespaces = p?.rw?.ns;
  if (
    !Array.isArray(rwNamespaces) ||
    rwNamespaces.length !== 1 ||
    rwNamespaces[0] !== ns
  ) {
    throw AppError.forbidden(
      'JWT namespace permission scope mismatch',
      'INVALID_NAMESPACE_SCOPE'
    );
  }

  return {
    namespace: ns,
    payload: payload as AppJwtPayload,
  };
}
