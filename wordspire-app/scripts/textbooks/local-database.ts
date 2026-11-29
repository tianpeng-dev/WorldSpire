import { sql } from "drizzle-orm";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { DatabaseError, Pool } from "pg";

export type TextbookTransaction = Parameters<Parameters<NodePgDatabase["transaction"]>[0]>[0];
const loopback = new Set(["127.0.0.1", "::1"]);

export async function textbookTransaction<T>(readOnly: boolean, operation: (tx: TextbookTransaction) => Promise<T>) {
  const value = process.env.WORDSPIRE_TEXTBOOK_POSTGRES_URL;
  if (!value || !URL.canParse(value)) throw new Error("需要显式配置本地隔离数据库 WORDSPIRE_TEXTBOOK_POSTGRES_URL");
  const url = new URL(value);
  const host = url.hostname === "[::1]" ? "::1" : url.hostname;
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !loopback.has(host) || !url.username
      || !/^\/[a-zA-Z0-9_.-]+$/.test(url.pathname) || url.search || url.hash || url.port === "0") {
    throw new Error("教材审计使用本地隔离 PostgreSQL，请指定环回地址、用户和数据库，连接地址不得带查询参数");
  }
  const database = url.pathname.slice(1);
  const pool = new Pool({
    host, port: url.port ? Number(url.port) : 5432, database,
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
    ssl: false, connectionTimeoutMillis: 10_000, max: 1,
  });
  try {
    return await drizzle(pool).transaction(async tx => {
      const { rows: [server] } = await tx.execute<{ database: string; server: string; client: string }>(sql`
        select current_database() as database, host(inet_server_addr()) as server, host(inet_client_addr()) as client
      `);
      if (server.database !== database || !loopback.has(server.server) || !loopback.has(server.client)) {
        throw new Error("PostgreSQL 实际连接与本地隔离数据库配置不符");
      }
      return operation(tx);
    }, { accessMode: readOnly ? "read only" : "read write" });
  } finally {
    await pool.end();
  }
}

export function reportTextbookFailure(error: unknown, action: string) {
  const cause = error instanceof DrizzleQueryError ? error.cause : error;
  if (cause instanceof DatabaseError) {
    console.error(`${action}数据库操作失败（${[cause.code, cause.constraint].filter(Boolean).join("，")}）`);
  } else {
    console.error(cause instanceof Error ? cause.message : cause);
  }
  process.exitCode = 1;
}
