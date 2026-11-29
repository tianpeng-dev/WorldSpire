import { parseArgs } from "node:util";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "@/lib/db/schema";
import { installTextbookCurriculum } from "@/lib/content/install-textbook-curriculum";
import { loadTextbookCurricula } from "./load-curriculum";

const { values } = parseArgs({ options: { "dry-run": { type: "boolean", default: false } } });
const packs = await loadTextbookCurricula();
if (values["dry-run"]) {
  console.log(JSON.stringify(packs.map(pack => ({
    courseId: pack.id, units: pack.units.length, lessons: pack.units.reduce((sum, unit) => sum + unit.lessons.length, 0),
    stages: pack.units.flatMap(unit => unit.stages).length,
  })), null, 2));
} else {
  const connection = process.env.WORDSPIRE_CURRICULUM_POSTGRES_URL;
  if (!connection) throw new Error("需要 WORDSPIRE_CURRICULUM_POSTGRES_URL 指向独立的本地验收数据库");
  const url = new URL(connection);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !["127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("教材课程验收使用独立的本地 PostgreSQL");
  }
  const pool = new Pool({ connectionString: connection, max: 1 });
  try {
    const db = drizzle(pool, { schema });
    const receipts = await db.transaction(async tx => {
      const installed = [];
      for (const pack of packs) installed.push(await installTextbookCurriculum(tx, pack));
      return installed;
    });
    console.log(JSON.stringify(receipts, null, 2));
  } finally {
    await pool.end();
  }
}
