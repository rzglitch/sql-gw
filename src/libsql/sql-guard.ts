import { AppError } from '../errors/app-error.js';

export const NAMESPACE_REGEX = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

const RESERVED_NAMESPACES = new Set([
  'default',
  'admin',
  'system',
  'internal',
  'health',
  'metrics',
  'root',
]);

const FORBIDDEN_KEYWORDS = new Set([
  'ATTACH',
  'DETACH',
  'PRAGMA',
  'VACUUM',
  'LOAD_EXTENSION',
  'REINDEX',
  'BEGIN',
  'COMMIT',
  'ROLLBACK',
  'SAVEPOINT',
  'RELEASE',
]);

const ALLOWED_DDL_PREFIXES = [
  'CREATE TABLE',
  'CREATE INDEX',
  'CREATE UNIQUE INDEX',
  'ALTER TABLE',
  'DROP TABLE',
  'DROP INDEX',
  'CREATE VIEW',
  'DROP VIEW',
] as const;

const ALLOWED_DML_PREFIXES = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'WITH'] as const;

export function assertValidNamespace(namespace: string): void {
  if (!NAMESPACE_REGEX.test(namespace)) {
    throw AppError.badRequest(
      'Invalid appId/namespace: must be 3-63 lowercase alphanumeric characters or hyphens, starting and ending with alphanumeric',
      undefined,
      'INVALID_NAMESPACE'
    );
  }
  if (RESERVED_NAMESPACES.has(namespace)) {
    throw AppError.badRequest(
      `Namespace "${namespace}" is reserved`,
      undefined,
      'RESERVED_NAMESPACE'
    );
  }
}

/**
 * Strips SQL comments and string/identifier literals so we can reliably inspect
 * statement boundaries and keywords without false positives from literal values.
 */
function stripLiteralsAndComments(sql: string): string {
  let out = '';
  let i = 0;
  const n = sql.length;

  while (i < n) {
    const ch = sql[i];
    const next = i + 1 < n ? sql[i + 1] : '';

    // Single-line comment --
    if (ch === '-' && next === '-') {
      i += 2;
      while (i < n && sql[i] !== '\n') i++;
      out += ' ';
      continue;
    }

    // Block comment /* ... */
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
      continue;
    }

    // Single-quoted string literal '...'
    if (ch === "'") {
      i++;
      while (i < n) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          i++;
          break;
        }
        i++;
      }
      out += " '' ";
      continue;
    }

    // Double-quoted identifier "..."
    if (ch === '"') {
      i++;
      while (i < n) {
        if (sql[i] === '"' && sql[i + 1] === '"') {
          i += 2;
          continue;
        }
        if (sql[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      out += ' "" ';
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

function normalizeAndValidateSingleStatement(rawSql: string): {
  cleaned: string;
  upperNormalized: string;
} {
  const trimmed = rawSql.trim();
  if (!trimmed) {
    throw AppError.badRequest('SQL statement cannot be empty', undefined, 'EMPTY_SQL');
  }

  const stripped = stripLiteralsAndComments(trimmed).trim();
  if (!stripped) {
    throw AppError.badRequest('SQL statement contains only comments', undefined, 'EMPTY_SQL');
  }

  // Disallow stacked / multi-statement smuggling (allow at most one trailing semicolon)
  const withoutTrailingSemicolon = stripped.replace(/;\s*$/, '');
  if (withoutTrailingSemicolon.includes(';')) {
    throw AppError.badRequest(
      'Multiple SQL statements in a single string are not allowed; use the batch endpoint',
      undefined,
      'MULTI_STATEMENT_FORBIDDEN'
    );
  }

  const upperNormalized = withoutTrailingSemicolon.replace(/\s+/g, ' ').trim().toUpperCase();

  // Check for forbidden system/session commands anywhere as standalone tokens
  const tokens = upperNormalized.split(/[^A-Z0-9_]+/).filter(Boolean);
  for (const token of tokens) {
    if (FORBIDDEN_KEYWORDS.has(token)) {
      throw AppError.badRequest(
        `Forbidden SQL command or keyword: ${token}`,
        undefined,
        'FORBIDDEN_SQL_COMMAND'
      );
    }
  }

  // Block direct modification of sqlite internal catalog tables
  if (/\b(SQLITE_MASTER|SQLITE_SCHEMA|SQLITE_TEMP_MASTER|SQLITE_TEMP_SCHEMA)\b/.test(upperNormalized)) {
    throw AppError.badRequest(
      'Direct access to sqlite internal schema tables is forbidden',
      undefined,
      'FORBIDDEN_SQL_TARGET'
    );
  }

  return {
    cleaned: trimmed.replace(/;\s*$/, ''),
    upperNormalized,
  };
}

export function validateSchemaStatement(rawSql: string): string {
  const { cleaned, upperNormalized } = normalizeAndValidateSingleStatement(rawSql);

  const isAllowed = ALLOWED_DDL_PREFIXES.some(
    (prefix) => upperNormalized === prefix || upperNormalized.startsWith(`${prefix} `)
  );

  if (!isAllowed) {
    throw AppError.badRequest(
      `Unsupported DDL statement. Allowed operations: ${ALLOWED_DDL_PREFIXES.join(', ')}`,
      undefined,
      'UNSUPPORTED_DDL'
    );
  }

  return cleaned;
}

export function validateQueryStatement(rawSql: string): string {
  const { cleaned, upperNormalized } = normalizeAndValidateSingleStatement(rawSql);

  const isAllowed = ALLOWED_DML_PREFIXES.some(
    (prefix) => upperNormalized === prefix || upperNormalized.startsWith(`${prefix} `)
  );

  if (!isAllowed) {
    throw AppError.badRequest(
      `Unsupported query statement. Allowed operations: ${ALLOWED_DML_PREFIXES.join(', ')}`,
      undefined,
      'UNSUPPORTED_SQL'
    );
  }

  return cleaned;
}
