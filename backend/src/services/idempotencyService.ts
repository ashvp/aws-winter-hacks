import crypto from 'node:crypto';
import { query } from '../db/pgClient.js';
import { AppError } from '../errors.js';

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

export function hashRequestPayload(method: string, path: string, body: unknown): string {
  const canonical = `${method.toUpperCase()} ${path} ${stableStringify(body ?? {})}`;
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export async function withIdempotency<T>(
  idempotencyKey: string | undefined,
  actorId: string | null,
  method: string,
  path: string,
  body: unknown,
  defaultStatusCode: number,
  fn: () => Promise<T>
): Promise<{ statusCode: number; data: T; replayed: boolean }> {
  const key = idempotencyKey?.trim();
  if (!key) {
    const data = await fn();
    return { statusCode: defaultStatusCode, data, replayed: false };
  }

  const requestHash = hashRequestPayload(method, path, body);
  const existing = await query<{
    request_hash: string;
    status_code: number;
    response_body: T;
  }>(
    `SELECT request_hash, status_code, response_body FROM idempotency_receipts WHERE idempotency_key = $1 LIMIT 1`,
    [key]
  );

  if (existing.rows.length > 0) {
    const row = existing.rows[0];
    if (row.request_hash !== requestHash) {
      throw new AppError(
        409,
        'Idempotency key was already used with a different request payload.',
        { code: 'IDEMPOTENCY_CONFLICT' }
      );
    }
    const parsed =
      typeof row.response_body === 'string'
        ? (JSON.parse(row.response_body) as T)
        : row.response_body;
    return { statusCode: Number(row.status_code), data: parsed, replayed: true };
  }

  const data = await fn();
  await query(
    `
    INSERT INTO idempotency_receipts (idempotency_key, actor_id, method, path, request_hash, status_code, response_body)
    VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
    ON CONFLICT (idempotency_key) DO NOTHING
    `,
    [key, actorId, method.toUpperCase(), path, requestHash, defaultStatusCode, JSON.stringify(data)]
  );
  return { statusCode: defaultStatusCode, data, replayed: false };
}
