import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "@/lib/db/schema";
import { installTextbookCurriculum } from "@/lib/content/install-textbook-curriculum";
import { getEnv } from "@/lib/config/env";
import { logger } from "@/lib/http/logger";
import { loadTextbookCurricula } from "./load-curriculum";

async function publishCurriculum() {
  if (process.env.VERCEL !== "1" || process.env.VERCEL_ENV !== "production") {
    throw new Error("课程发布命令需要 Vercel 生产构建环境");
  }
  const packs = await loadTextbookCurricula();
  const env = getEnv();
  const pool = new Pool({
    connectionString: env.POSTGRES_URL,
    connectionTimeoutMillis: env.DATABASE_CONNECT_TIMEOUT_MS,
    statement_timeout: env.DATABASE_STATEMENT_TIMEOUT_MS,
    max: 1,
  });
  try {
    const receipts = await drizzle(pool, { schema }).transaction(async tx => {
      const installed = [];
      for (const pack of packs) installed.push(await installTextbookCurriculum(tx, pack));
      return installed;
    });
    logger.info({ courses: receipts }, "生产课程发布完成");
  } finally {
    await pool.end();
  }
}

try {
  await publishCurriculum();
} catch (error) {
  logger.error({ err: error }, "生产课程发布失败");
  process.exitCode = 1;
}
