import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { Pool, type PoolClient } from "pg";

export type SqlParam = string | number | null;
export type SqlRow = Record<string, unknown>;

export interface SqlTx {
  readonly query: <T extends SqlRow = SqlRow>(
    sql: string,
    params?: ReadonlyArray<SqlParam>
  ) => Promise<ReadonlyArray<T>>;
  readonly execute: (
    sql: string,
    params?: ReadonlyArray<SqlParam>
  ) => Promise<{ readonly rowCount: number }>;
}

export interface SqlExecutor extends SqlTx {
  readonly dialect: "sqlite" | "postgres";
  readonly withTransaction: <A>(fn: (tx: SqlTx) => Promise<A>) => Promise<A>;
  readonly close: () => Promise<void>;
}

export const INITIAL_MIGRATION_STATEMENTS: ReadonlyArray<string> = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL,
    auth_provider TEXT NOT NULL,
    external_sub TEXT,
    password_hash TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS api_keys (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    key_prefix TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    scopes_json TEXT NOT NULL,
    expires_at TEXT,
    last_used_at TEXT,
    revoked_at TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS artifacts (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    owner_id TEXT NOT NULL REFERENCES users(id),
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    format TEXT NOT NULL,
    visibility TEXT NOT NULL,
    tags_json TEXT NOT NULL,
    latest_version INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS artifact_versions (
    id TEXT PRIMARY KEY,
    artifact_id TEXT NOT NULL REFERENCES artifacts(id),
    version_number INTEGER NOT NULL,
    entry_file TEXT NOT NULL,
    manifest_json TEXT NOT NULL,
    dist_manifest_json TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    total_bytes INTEGER NOT NULL,
    storage_prefix TEXT NOT NULL,
    compile_status TEXT NOT NULL,
    compile_log TEXT,
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    UNIQUE(artifact_id, version_number)
  )`,
  `CREATE TABLE IF NOT EXISTS share_links (
    id TEXT PRIMARY KEY,
    artifact_id TEXT NOT NULL REFERENCES artifacts(id),
    pinned_version INTEGER,
    token TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL,
    passcode_hash TEXT,
    expires_at TEXT,
    view_count INTEGER NOT NULL DEFAULT 0,
    revoked_at TEXT,
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_artifacts_owner ON artifacts(owner_id)`,
  `CREATE INDEX IF NOT EXISTS idx_artifacts_visibility ON artifacts(visibility)`,
  `CREATE INDEX IF NOT EXISTS idx_versions_artifact ON artifact_versions(artifact_id, version_number)`,
  `CREATE INDEX IF NOT EXISTS idx_shares_artifact ON share_links(artifact_id)`
];

function convertPlaceholdersForSqlite(sql: string): string {
  return sql.replace(/\$\d+/g, "?");
}

export function isUniqueConstraintError(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  if (e?.code === "23505") return true; // PostgreSQL unique_violation
  const msg = String(e?.message ?? "");
  return msg.includes("UNIQUE constraint failed") || msg.includes("duplicate key value");
}

export function makeSqliteExecutor(dbPath: string): SqlExecutor {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");

  for (const stmt of INITIAL_MIGRATION_STATEMENTS) {
    db.exec(stmt);
  }

  const runQuery = async <T extends SqlRow = SqlRow>(
    sql: string,
    params: ReadonlyArray<SqlParam> = []
  ): Promise<ReadonlyArray<T>> => {
    const stmt = db.prepare(convertPlaceholdersForSqlite(sql));
    const rows = stmt.all(...(params as SQLInputValue[]));
    return rows.map((r) => ({ ...r })) as unknown as ReadonlyArray<T>;
  };

  const runExecute = async (
    sql: string,
    params: ReadonlyArray<SqlParam> = []
  ): Promise<{ readonly rowCount: number }> => {
    const stmt = db.prepare(convertPlaceholdersForSqlite(sql));
    const res = stmt.run(...(params as SQLInputValue[]));
    return { rowCount: Number(res.changes ?? 0) };
  };

  return {
    dialect: "sqlite",
    query: runQuery,
    execute: runExecute,
    withTransaction: async (fn) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn({ query: runQuery, execute: runExecute });
        db.exec("COMMIT");
        return result;
      } catch (err) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // ignore rollback error
        }
        throw err;
      }
    },
    close: async () => {
      db.close();
    }
  };
}

export async function makePostgresExecutor(connectionString: string): Promise<SqlExecutor> {
  const pool = new Pool({ connectionString });

  const client = await pool.connect();
  try {
    for (const stmt of INITIAL_MIGRATION_STATEMENTS) {
      await client.query(stmt);
    }
  } finally {
    client.release();
  }

  const wrapClient = (c: Pool | PoolClient): SqlTx => ({
    query: async <T extends SqlRow = SqlRow>(sql: string, params: ReadonlyArray<SqlParam> = []) => {
      const res = await c.query(sql, [...params]);
      return res.rows as ReadonlyArray<T>;
    },
    execute: async (sql: string, params: ReadonlyArray<SqlParam> = []) => {
      const res = await c.query(sql, [...params]);
      return { rowCount: res.rowCount ?? 0 };
    }
  });

  const root = wrapClient(pool);

  return {
    dialect: "postgres",
    query: root.query,
    execute: root.execute,
    withTransaction: async (fn) => {
      const txClient = await pool.connect();
      try {
        await txClient.query("BEGIN");
        const result = await fn(wrapClient(txClient));
        await txClient.query("COMMIT");
        return result;
      } catch (err) {
        try {
          await txClient.query("ROLLBACK");
        } catch {
          // ignore
        }
        throw err;
      } finally {
        txClient.release();
      }
    },
    close: async () => {
      await pool.end();
    }
  };
}
