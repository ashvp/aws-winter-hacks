import fs from 'node:fs';
import { Pool } from 'pg';
import type { PGlite } from '@electric-sql/pglite';
import { getConfig } from '../config.js';

export type DbMode = 'rds-postgres' | 'embedded-pglite';

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface DbExecutor {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
}

let pool: Pool | null = null;
let pglite: PGlite | null = null;
let dbMode: DbMode = 'embedded-pglite';
let initPromise: Promise<void> | null = null;

// PGlite uses a single embedded Postgres connection; serialize transactions so
// concurrent Promise.all([claimA, claimB]) calls run as clean atomic transactions.
let pgliteMutex: Promise<void> = Promise.resolve();

function runLocked<T>(fn: () => Promise<T>): Promise<T> {
  const prev = pgliteMutex;
  let release!: () => void;
  pgliteMutex = new Promise<void>((resolve) => {
    release = resolve;
  });
  return prev.then(fn).finally(() => release());
}

async function ensureInitialized(): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const cfg = getConfig();
    if (cfg.databaseUrl) {
      dbMode = 'rds-postgres';
      pool = new Pool({
        connectionString: cfg.databaseUrl,
        max: Number(process.env.PG_POOL_MAX || 6),
        idleTimeoutMillis: 10000,
        connectionTimeoutMillis: 8000,
        ssl: cfg.databaseUrl.includes('localhost') || cfg.databaseUrl.includes('127.0.0.1')
          ? undefined
          : { rejectUnauthorized: false },
      });
    } else {
      dbMode = 'embedded-pglite';
      const { PGlite: PGliteCtor } = await import('@electric-sql/pglite');
      if (cfg.useMemoryStores) {
        pglite = new PGliteCtor();
      } else {
        fs.mkdirSync(cfg.pgDataDir, { recursive: true });
        pglite = new PGliteCtor(cfg.pgDataDir);
      }
      await pglite.waitReady;
    }
  })().catch((err) => {
    initPromise = null;
    throw err;
  });
  return initPromise;
}

export async function getDbMode(): Promise<DbMode> {
  await ensureInitialized();
  return dbMode;
}

export async function exec(sql: string): Promise<void> {
  await ensureInitialized();
  if (pool) {
    await pool.query(sql);
    return;
  }
  await runLocked(async () => {
    await pglite!.exec(sql);
  });
}

export async function query<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
): Promise<QueryResult<T>> {
  await ensureInitialized();
  if (pool) {
    const res = await pool.query(sql, params);
    return { rows: res.rows as T[], rowCount: res.rowCount ?? res.rows.length };
  }
  return runLocked(async () => {
    const res = await pglite!.query<T>(sql, params);
    return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
  });
}

export async function withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
  await ensureInitialized();
  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const tx: DbExecutor = {
        async query<R = Record<string, unknown>>(sql: string, params: unknown[] = []) {
          const res = await client.query(sql, params);
          return { rows: res.rows as R[], rowCount: res.rowCount ?? res.rows.length };
        },
      };
      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  return runLocked(async () => {
    await pglite!.query('BEGIN');
    try {
      const tx: DbExecutor = {
        async query<R = Record<string, unknown>>(sql: string, params: unknown[] = []) {
          const res = await pglite!.query<R>(sql, params);
          return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
        },
      };
      const result = await fn(tx);
      await pglite!.query('COMMIT');
      return result;
    } catch (err) {
      await pglite!.query('ROLLBACK').catch(() => undefined);
      throw err;
    }
  });
}

export async function closeDb(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
  if (pglite) {
    await pglite.close();
    pglite = null;
  }
  initPromise = null;
}
