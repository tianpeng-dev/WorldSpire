import { parseArgs } from "node:util";
import { DatabaseError, Pool } from "pg";
import { z } from "zod";
import { hash, identifier, loadBatch, parseRecord, readUtf8, type Edition } from "./input";
import { stageBatch, summarize, type Destination } from "./stage";

const storageEvidenceSchema = z.strictObject({
  scope: z.literal("restricted_remote_storage"),
  reference: z.string().trim().min(1).max(500),
  approved_by: z.string().trim().min(1).max(200),
  approved_at: z.iso.datetime({ offset: true }),
  expires_at: z.iso.datetime({ offset: true }),
  destination: z.string().min(1).max(500),
  book_id: identifier,
  edition_key: identifier,
  source_sha256: hash,
});

function connection(target: Destination["target"]) {
  const supplied = process.env.WORDSPIRE_TEXTBOOK_POSTGRES_URL;
  if (!supplied || !URL.canParse(supplied)) throw new Error("需要有效的 WORDSPIRE_TEXTBOOK_POSTGRES_URL");
  const url = new URL(supplied);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || !url.username
      || !/^\/[a-zA-Z0-9_.-]+$/.test(url.pathname) || url.search || url.hash) {
    throw new Error("连接地址需要 PostgreSQL 协议、主机、用户和数据库名称，禁止查询参数与片段");
  }
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (target === "local" && !loopback) throw new Error("本地导入只允许使用 127.0.0.1 或 [::1] 连接隔离数据库");
  if (target === "remote" && loopback) throw new Error("远程导入需要使用获准的远程主机");
  const hostname = url.hostname.toLowerCase();
  const port = url.port ? Number(url.port) : 5432;
  if (!port) throw new Error("需要有效的数据库端口");
  const database = url.pathname.slice(1);
  return {
    identity: `${hostname}:${port}/${database}`,
    config: {
      host: hostname.startsWith("[") ? hostname.slice(1, -1) : hostname,
      port,
      database,
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      ssl: target === "remote" ? { rejectUnauthorized: true } : false,
      connectionTimeoutMillis: 10_000,
      max: 1,
    },
  };
}

async function authorizedDestination(target: Destination["target"], edition: Edition, evidencePath?: string) {
  if (target === "local") {
    if (evidencePath) throw new Error("--storage-evidence 适用于远程导入");
    return { destination: { target, evidence: null } satisfies Destination };
  }
  if (!evidencePath) throw new Error("远程导入需要 --storage-evidence 和已批准的受限远程存储记录");
  const evidence = parseRecord(await readUtf8(evidencePath), storageEvidenceSchema, "存储审批记录");
  const remote = connection(target);
  const now = Date.now();
  if (Date.parse(evidence.approved_at) > now || Date.parse(evidence.expires_at) <= now
      || evidence.destination !== remote.identity || evidence.book_id !== edition.book_id
      || evidence.edition_key !== edition.edition_key || evidence.source_sha256 !== edition.source_sha256) {
    throw new Error("存储审批记录未生效、已过期，或与目标数据库和教材版次不符");
  }
  return { destination: { target, evidence } satisfies Destination, remote };
}

async function main() {
  const { values } = parseArgs({ options: {
    edition: { type: "string" },
    input: { type: "string" },
    "source-pdf": { type: "string" },
    "source-root": { type: "string" },
    mode: { type: "string", default: "complete" },
    target: { type: "string", default: "local" },
    "dry-run": { type: "boolean", default: false },
    "storage-evidence": { type: "string" },
  } });
  const mode = z.enum(["sample", "complete"]).parse(values.mode);
  const target = z.enum(["local", "remote"]).parse(values.target);
  const { edition, input, "source-pdf": sourcePdf, "source-root": sourceRoot } = values;
  if (!edition || !input || !sourcePdf || !sourceRoot) {
    throw new Error("需要 --edition、--input、--source-pdf 和 --source-root 参数，使用 --dry-run 仅校验文件");
  }
  const batch = await loadBatch({ edition, input, sourcePdf, sourceRoot }, mode);
  if (target === "remote" && batch.edition.source_url.startsWith("file:")) {
    throw new Error("本机文件来源需要登记正式授权存储地址后再导入远程数据库");
  }
  const { destination, remote } = await authorizedDestination(target, batch.edition, values["storage-evidence"]);
  if (values["dry-run"]) {
    console.log(JSON.stringify({ status: "validated", target, readbackVerified: false, ...summarize(batch) }, null, 2));
    return;
  }

  const pool = new Pool((remote ?? connection(target)).config);
  try {
    console.log(JSON.stringify(await stageBatch(pool, batch, destination), null, 2));
  } finally {
    await pool.end();
  }
}

try {
  await main();
} catch (error) {
  const cause = error instanceof Error ? error.cause : undefined;
  const pgError = cause instanceof DatabaseError ? cause : error instanceof DatabaseError ? error : null;
  console.error(pgError ? `PostgreSQL 导入失败（${pgError.code}${pgError.constraint ? `，${pgError.constraint}` : ""}）`
    : cause instanceof Error && "query" in (error as object) ? `PostgreSQL 导入失败（${cause.message}）`
    : error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
