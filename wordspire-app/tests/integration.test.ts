import test, { after } from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import makeFetchCookie from "fetch-cookie";
import { CookieJar } from "tough-cookie";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { drizzle } from "drizzle-orm/node-postgres";
import { readMigrationFiles } from "drizzle-orm/migrator";
import SwaggerParser from "@apidevtools/swagger-parser";
import { migrateDatabase } from "../src/lib/db/migrations";
import { seedContent } from "../src/lib/content/service";
import { installTextbookCurriculum } from "../src/lib/content/install-textbook-curriculum";
import type { CompiledQuestion, CompiledStage } from "../src/lib/content/textbook-curriculum";
import { loadTextbookCurricula } from "../scripts/textbooks/load-curriculum";
import { signSessionValue } from "../src/lib/auth/session-codec";
import { COURSE_SEED, FRUIT_OPTIONS, QUESTION_SEED, STAGE_SEED, getCorrectIndex, getOptionsForQuestion } from "../src/lib/child/seed";
import * as schema from "../src/lib/db/schema";

const base = process.env.TEST_BASE_URL!;
const db = new Pool({ connectionString: process.env.TEST_DATABASE_URL, options: "-c timezone=UTC" });
after(async () => { await db.end(); });
function client() {
  const jar = new CookieJar();
  const fetch = makeFetchCookie(globalThis.fetch, jar);
  const deviceId = randomUUID();
  return { jar, deviceId, async request(path: string, body?: unknown) {
    const headers = new Headers({ "Content-Type": "application/json", Origin: base });
    if (!path.startsWith("/api/battle/duel")) headers.set("X-WordSpire-Device-Id", deviceId);
    const response = await fetch(`${base}${path}`, { method: body === undefined ? "GET" : "POST",
      headers, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.match(response.headers.get("content-type") ?? "", /application\/json/, `${path} 返回 ${response.status}，请检查 HTTP 服务日志。`);
    const data = await response.json();
    return { response, data };
  } };
}

const child = client();
const guardian = client();
const secondChild = client();
let childId: string;
let childUserId: string;
let guardianId: string;
let secondChildId: string;
let learningId: string;
let bindingId: string;
let battleId: string;
async function correctAnswer(sessionId: string) {
  const session = await db.query("select * from sessions where id = $1", [sessionId]);
  const questions = await db.query("select * from questions where stage_id = $1 order by id", [session.rows[0].stage_id]);
  const question = questions.rows[session.rows[0].current_index];
  return { questionId: question.id, optionId: FRUIT_OPTIONS.find(option => option.label === question.options[question.correct_index])!.id,
    latencyMs: 1000, idempotencyKey: `${sessionId}:${question.id}:test` };
}

async function seedLegacyContent(legacy: Pool) {
  await legacy.query("insert into courses(id,kind,title,unit_ids) values ($1,$2,$3,$4)",
    [COURSE_SEED.id, COURSE_SEED.kind, COURSE_SEED.title, JSON.stringify([COURSE_SEED.unitId])]);
  await legacy.query("insert into units(id,course_id,title,\"order\",stage_ids) values ($1,$2,$3,1,$4)",
    [COURSE_SEED.unitId, COURSE_SEED.id, COURSE_SEED.title, JSON.stringify(STAGE_SEED.map(stage => stage.id))]);
  for (const stage of STAGE_SEED) {
    await legacy.query("insert into stages(id,unit_id,title,\"order\",points_reward) values ($1,$2,$3,$4,$5)",
      [stage.id, COURSE_SEED.unitId, stage.title, stage.order, stage.pointsReward]);
  }
  for (const question of QUESTION_SEED) {
    await legacy.query("insert into questions(id,stage_id,type,difficulty,target_word,options,correct_index) values ($1,$2,$3,1,$4,$5,$6)",
      [question.id, question.stageId, question.type, question.targetWord, JSON.stringify(getOptionsForQuestion(question).map(item => item.label)),
        getCorrectIndex(question)]);
  }
}
function expectStatus(result: { response: Response; data: unknown }, status = 200) {
  assert.equal(result.response.status, status, JSON.stringify(result.data));
}

test("真实数据库：空库迁移、重复迁移和重复课程初始化", async () => {
  await migrateDatabase(db); await migrateDatabase(db);
  assert.equal(Number((await db.query("select count(*) from drizzle.__drizzle_migrations")).rows[0].count), readMigrationFiles({ migrationsFolder: "drizzle" }).length);
  const content = drizzle(db, { schema });
  await content.transaction(seedContent); await content.transaction(seedContent);
  assert.equal(Number((await db.query("select count(*) from courses")).rows[0].count), 1);
  assert.equal(Number((await db.query("select count(*) from stages")).rows[0].count), 4);
  assert.equal(Number((await db.query("select count(*) from questions")).rows[0].count), 9);
});

test("真实数据库：已有数据升级保留用户、档案、学习记录和同步变更", async () => {
  const legacy = new Pool({ connectionString: process.env.TEST_LEGACY_DATABASE_URL, options: "-c timezone=UTC" });
  try {
    await legacy.query(await readFile("drizzle/0000_wordspire_base.sql", "utf8"));
    await seedLegacyContent(legacy);
    await legacy.query("insert into users(id,role,nickname) values ('legacy-user','child','旧账号')");
    await legacy.query("insert into child_profiles(id,user_id,age,grade) values ('legacy-child','legacy-user',7,'一年级')");
    await legacy.query("insert into star_wallets(id,child_profile_id,balance,total_earned) values ('legacy-wallet','legacy-child',8,8)");
    await legacy.query("insert into sessions(id,child_profile_id,stage_id,started_at,current_index,total_questions) values ('legacy-session','legacy-child','stage-fruit-1',now(),1,3)");
    const question = (await legacy.query("select id from questions where stage_id = 'stage-fruit-1' order by id limit 1")).rows[0];
    await legacy.query("insert into attempts(id,session_id,question_id,child_profile_id,correct,latency_ms,answered_at) values ('legacy-attempt','legacy-session',$1,'legacy-child',true,1000,now())", [question.id]);
    await legacy.query("insert into sync_changes(id,child_profile_id,entity,entity_id,op,version,device_id,payload) values ('legacy-change','legacy-child','sessions','legacy-session','update',1700000000,'old-device','{}')");
    await legacy.query("drop index questions_target_word_idx");
    await legacy.query("create index questions_target_word_idx on questions(stage_id)");
    await assert.rejects(migrateDatabase(legacy), /索引不一致/);
    assert.equal((await legacy.query("select to_regclass('drizzle.__drizzle_migrations') as journal")).rows[0].journal, null);
    await legacy.query("drop index questions_target_word_idx");
    await legacy.query("create index questions_target_word_idx on questions(target_word)");
    await migrateDatabase(legacy); await migrateDatabase(legacy);
    assert.equal((await legacy.query("select role,email,is_anonymous from users where id='legacy-user'")).rows[0].is_anonymous, true);
    assert.equal((await legacy.query("select balance from star_wallets where id='legacy-wallet'")).rows[0].balance, 8);
    assert.equal((await legacy.query("select session_id from attempts where id='legacy-attempt'")).rows[0].session_id, "legacy-session");
    assert.match((await legacy.query("select friend_code from child_profiles where id='legacy-child'")).rows[0].friend_code, /^[A-Z0-9]{8}$/);
    assert.equal((await legacy.query("select sync_cursor from child_profiles where id='legacy-child'")).rows[0].sync_cursor, 1);
    assert.equal((await legacy.query("select cursor from sync_changes where id='legacy-change'")).rows[0].cursor, 1);
    const first = (await legacy.query("select id,hash from drizzle.__drizzle_migrations order by created_at limit 1")).rows[0];
    await legacy.query("update drizzle.__drizzle_migrations set hash = 'altered' where id = $1", [first.id]);
    await assert.rejects(migrateDatabase(legacy), /迁移登记/);
    await legacy.query("update drizzle.__drizzle_migrations set hash = $1 where id = $2", [first.hash, first.id]);
  } finally { await legacy.end(); }
});

test("真实 HTTP：游客建档、家长邮箱注册、退出与登录", async () => {
  const created = await child.request("/api/auth", { action: "guest-signup", age: 7, grade: "一年级", deviceId: child.deviceId });
  assert.equal(created.response.status, 200, JSON.stringify(created.data));
  assert.ok(created.data.childProfileId);
  childId = created.data.childProfileId; childUserId = created.data.userId;
  const repeated = await child.request("/api/auth", { action: "guest-signup", deviceId: child.deviceId });
  assert.equal(repeated.response.status, 200, JSON.stringify(repeated.data));
  assert.equal(repeated.data.childProfileId, created.data.childProfileId);
  const overview = await child.request("/api/child/overview");
  assert.equal(overview.response.status, 200, JSON.stringify(overview.data));
  const signup = await guardian.request("/api/auth/sign-up/email", { email: "guardian@example.com", password: "wordspire-real-test-password", name: "家长", role: "child" });
  assert.equal(signup.response.status, 200, JSON.stringify(signup.data));
  const session = await guardian.request("/api/auth/get-session");
  assert.equal(session.data.user.role, "guardian");
  guardianId = session.data.user.id;
  const logout = await makeFetchCookie(globalThis.fetch, guardian.jar)(`${base}/api/auth/sign-out`, { method: "POST", headers: { Origin: base } });
  assert.equal(logout.status, 200);
  assert.equal((await guardian.request("/api/parent/children")).response.status, 401);
  assert.equal((await guardian.request("/api/auth/sign-in/email", { email: "guardian@example.com", password: "wrong-password" })).response.status, 401);
  const login = await guardian.request("/api/auth/sign-in/email", { email: "guardian@example.com", password: "wordspire-real-test-password" });
  assert.equal(login.response.status, 200, JSON.stringify(login.data));
  const accounts = await db.query("select password from auth_accounts where user_id = $1", [session.data.user.id]);
  assert.ok(accounts.rows[0].password);
  assert.notEqual(accounts.rows[0].password, "wordspire-real-test-password");
});

test("真实 HTTP：并发重复建档保留原档案、钱包和进度", async () => {
  const results = await Promise.all(Array.from({ length: 4 }, () => child.request("/api/auth", { action: "guest-signup", deviceId: child.deviceId })));
  for (const result of results) { expectStatus(result); assert.equal(result.data.childProfileId, childId); }
  assert.equal(Number((await db.query("select count(*) from child_profiles where user_id=$1", [childUserId])).rows[0].count), 1);
  assert.equal(Number((await db.query("select count(*) from star_wallets where child_profile_id=$1", [childId])).rows[0].count), 1);
  assert.equal(Number((await db.query("select count(*) from stage_progress where child_profile_id=$1", [childId])).rows[0].count), 4);
  const code = await child.request("/api/child/friend-code"); expectStatus(code); assert.match(code.data.code, /^[A-Z0-9]{8}$/);
  assert.equal((await child.request("/api/collection")).data.collection.badges.every((badge: { unlocked: boolean }) => !badge.unlocked), true);
});

test("真实 HTTP：绑定申请、儿童确认、双方解除和跨儿童权限", async () => {
  const other = await secondChild.request("/api/auth", { action: "guest-signup", deviceId: secondChild.deviceId }); expectStatus(other);
  secondChildId = other.data.childProfileId;
  const code = (await child.request("/api/child/friend-code")).data.code;
  const requested = await guardian.request("/api/bindings", { code }); expectStatus(requested);
  bindingId = requested.data.binding.id;
  assert.equal(requested.data.binding.status, "pending");
  expectStatus(await guardian.request(`/api/report?childProfileId=${childId}`), 403);
  expectStatus(await guardian.request(`/api/bindings/${bindingId}`, { action: "confirm" }), 403);
  expectStatus(await secondChild.request(`/api/bindings/${bindingId}`, { action: "confirm" }), 403);
  expectStatus(await child.request(`/api/bindings/${bindingId}`, { action: "confirm" }));
  expectStatus(await guardian.request(`/api/report?childProfileId=${childId}`));
  expectStatus(await secondChild.request(`/api/report?childProfileId=${childId}`), 403);
  expectStatus(await guardian.request(`/api/report?childProfileId=${secondChildId}`), 403);
  assert.equal((await guardian.request("/api/parent/children")).data.items[0].id, childId);
  expectStatus(await guardian.request(`/api/bindings/${bindingId}`, { action: "revoke" }));
  expectStatus(await guardian.request(`/api/report?childProfileId=${childId}`), 403);
  expectStatus(await child.request(`/api/bindings/${bindingId}`, { action: "confirm" }), 409);
  expectStatus(await guardian.request("/api/bindings", { code }));
  expectStatus(await child.request(`/api/bindings/${bindingId}`, { action: "confirm" }));
  expectStatus(await child.request(`/api/bindings/${bindingId}`, { action: "revoke" }));
  expectStatus(await guardian.request(`/api/child/overview?childProfileId=${childId}`), 403);
  expectStatus(await guardian.request("/api/bindings", { code }));
  expectStatus(await child.request(`/api/bindings/${bindingId}`, { action: "confirm" }));
  assert.equal(Number((await db.query("select count(*) from guardian_links where guardian_user_id=$1 and child_profile_id=$2", [guardianId, childId])).rows[0].count), 1);
});

test("真实 HTTP：角色检查、主力设备写入限制和页面权限", async () => {
  expectStatus(await guardian.request("/api/learning/sessions", { stageId: "stage-fruit-1" }), 403);
  const clone = client();
  for (const cookie of await child.jar.getCookies(base)) await clone.jar.setCookie(cookie.toString(), base);
  expectStatus(await clone.request("/api/child/overview"));
  expectStatus(await clone.request("/api/learning/sessions", { stageId: "stage-fruit-1" }), 403);
  const sync = await clone.request("/api/sync", { childProfileId: childId, deviceId: clone.deviceId, items: [], lastSyncVersion: 0 });
  expectStatus(sync, 403);
  assert.equal(sync.data.error, "PRIMARY_DEVICE_REQUIRED");
  expectStatus(await client().request("/api/battle/duel", { stageId: "stage-fruit-1" }), 401);
  expectStatus(await guardian.request("/api/battle/duel", { stageId: "stage-fruit-1" }), 403);
  const forged = await fetch(`${base}/api/child/overview`, { headers: { Cookie: "wordspire.session_token=forged", "x-wordspire-public-page": "1" } });
  assert.equal(forged.status, 401);
  const page = await makeFetchCookie(globalThis.fetch, guardian.jar)(`${base}/child`, { redirect: "manual", headers: { "x-wordspire-public-page": "1" } });
  assert.equal(page.status, 307);
  assert.match(page.headers.get("location") ?? "", /voice-guide/);
});

test("真实 HTTP：建档失败时账号、档案与会话全部恢复到请求前状态", async () => {
  const before = (await db.query("select (select count(*) from users) as users, (select count(*) from auth_sessions) as sessions")).rows[0];
  await db.query("create function test_fail_profile() returns trigger language plpgsql as $$ begin raise exception 'test profile transaction failure'; end $$");
  await db.query("create trigger test_fail_profile before insert on child_profiles for each row execute function test_fail_profile()");
  try { expectStatus(await client().request("/api/auth", { action: "guest-signup" }), 500); }
  finally { await db.query("drop trigger test_fail_profile on child_profiles"); await db.query("drop function test_fail_profile()"); }
  const after = (await db.query("select (select count(*) from users) as users, (select count(*) from auth_sessions) as sessions")).rows[0];
  assert.deepEqual(after, before);
});

test("真实 HTTP：学习写入失败恢复、并发答题幂等和通关结算", async () => {
  const starts = await Promise.all(Array.from({ length: 3 }, () => child.request("/api/learning/sessions", { stageId: "stage-fruit-1" })));
  starts.forEach(result => expectStatus(result, 201));
  learningId = starts[0].data.session.id;
  assert.equal(new Set(starts.map(result => result.data.session.id)).size, 1);
  expectStatus(await secondChild.request(`/api/learning/sessions/${learningId}`), 404);
  const first = await correctAnswer(learningId);
  const cursor = (await db.query("select sync_cursor from child_profiles where id=$1", [childId])).rows[0].sync_cursor;
  await db.query("create function test_fail_wallet() returns trigger language plpgsql as $$ begin raise exception 'test wallet transaction failure'; end $$");
  await db.query("create trigger test_fail_wallet before update on star_wallets for each row execute function test_fail_wallet()");
  try { expectStatus(await child.request(`/api/learning/sessions/${learningId}/attempts`, first), 500); }
  finally { await db.query("drop trigger test_fail_wallet on star_wallets"); await db.query("drop function test_fail_wallet()"); }
  assert.equal(Number((await db.query("select count(*) from attempts where session_id=$1", [learningId])).rows[0].count), 0);
  assert.equal((await db.query("select sync_cursor from child_profiles where id=$1", [childId])).rows[0].sync_cursor, cursor);
  assert.equal((await db.query("select balance from star_wallets where child_profile_id=$1", [childId])).rows[0].balance, 0);
  const answers = await Promise.all(Array.from({ length: 5 }, () => child.request(`/api/learning/sessions/${learningId}/attempts`, first)));
  answers.forEach(result => expectStatus(result));
  assert.equal(Number((await db.query("select count(*) from attempts where session_id=$1", [learningId])).rows[0].count), 1);
  assert.equal((await db.query("select balance from star_wallets where child_profile_id=$1", [childId])).rows[0].balance, 1);
  expectStatus(await child.request(`/api/learning/sessions/${learningId}/attempts`, { ...first, latencyMs: 2000 }), 409);
  expectStatus(await child.request(`/api/learning/sessions/${learningId}/complete`, {}), 409);
  while ((await db.query("select current_index < total_questions as pending from sessions where id=$1", [learningId])).rows[0].pending) {
    expectStatus(await child.request(`/api/learning/sessions/${learningId}/attempts`, await correctAnswer(learningId)));
  }
  const completions = await Promise.all(Array.from({ length: 4 }, () => child.request(`/api/learning/sessions/${learningId}/complete`, {})));
  completions.forEach(result => expectStatus(result));
  assert.deepEqual(completions[0].data, completions[3].data);
  assert.equal(completions[0].data.score, 100);
  const state = (await db.query("select s.total_questions, s.earned_stars, w.balance from sessions s join star_wallets w on s.child_profile_id=w.child_profile_id where s.id=$1", [learningId])).rows[0];
  assert.equal(state.balance, state.total_questions + 5);
  assert.equal(state.earned_stars, state.balance);
  assert.equal((await db.query("select status from stage_progress where child_profile_id=$1 and stage_id='stage-fruit-2'", [childId])).rows[0].status, "unlocked");
});

test("真实 HTTP：同步项目逐条确认、失败原因和独立下行游标", async () => {
  const started = await child.request("/api/learning/sessions", { stageId: "stage-fruit-2" }); expectStatus(started, 201);
  const sessionId = started.data.session.id;
  const answer = await correctAnswer(sessionId);
  const item = { id: "queue-attempt-v1", entity: "attempts", entityId: "sync-test-answer", childProfileId: childId, deviceId: child.deviceId,
    op: "insert", version: 1, createdAt: Date.now(), status: "local_dirty", payload: { ...answer, sessionId } };
  const bad = { ...item, id: "queue-attempt-v2", version: 2, payload: { ...item.payload, latencyMs: 999 } };
  const unsupported = { ...item, id: "queue-derived", entity: "proficiencies" };
  const input = { childProfileId: childId, deviceId: child.deviceId, lastSyncVersion: 0, items: [item, bad, unsupported] };
  const result = await child.request("/api/sync", input); expectStatus(result);
  assert.equal(result.data.accepted, 1);
  assert.deepEqual(result.data.acknowledgements.map((ack: { status: string }) => ack.status), ["accepted", "rejected", "rejected"]);
  assert.equal(result.data.acknowledgements[1].error, "IDEMPOTENCY_CONFLICT");
  assert.equal(result.data.acknowledgements[2].statusCode, 501);
  const cursors = result.data.serverItems.map((row: { cursor: number }) => row.cursor);
  assert.deepEqual(cursors, Array.from({ length: cursors.length }, (_, index) => index + 1));
  assert.equal(result.data.serverVersion, cursors.at(-1));
  assert.ok(result.data.serverItems.some((row: { version: number; cursor: number }) => row.version === 1 && row.cursor > 1));
  const reordered = { ...item, payload: { sessionId, idempotencyKey: answer.idempotencyKey, latencyMs: answer.latencyMs, optionId: answer.optionId, questionId: answer.questionId } };
  const repeated = await child.request("/api/sync", { ...input, items: [reordered], lastSyncVersion: result.data.serverVersion }); expectStatus(repeated);
  assert.equal(repeated.data.serverItems.length, 0);
  assert.equal(repeated.data.accepted, 1);
  const changed = await child.request("/api/sync", { ...input, items: [{ ...item, payload: { ...item.payload, latencyMs: 2000 } }] });
  assert.equal(changed.data.acknowledgements[0].error, "SYNC_CONFLICT");
  expectStatus(await child.request("/api/sync", { ...input, childProfileId: secondChildId }), 403);
  const foreign = await child.request("/api/sync", { ...input, items: [{ ...item, id: "foreign", childProfileId: secondChildId }] });
  assert.equal(foreign.data.acknowledgements[0].error, "SYNC_SCOPE");
  assert.equal(Number((await db.query("select count(*) from attempts where idempotency_key=$1", [answer.idempotencyKey])).rows[0].count), 1);
});

test("真实 HTTP：收藏并发兑换只扣除一次余额", async () => {
  await db.query("update star_wallets set balance=50,total_earned=50 where child_profile_id=$1", [childId]);
  const results = await Promise.all(Array.from({ length: 4 }, () => child.request("/api/collection", { itemKey: "strawberry" })));
  results.forEach(result => expectStatus(result));
  assert.equal(Number((await db.query("select count(*) from collection_items where child_profile_id=$1 and item_key='strawberry'", [childId])).rows[0].count), 1);
  assert.equal(new Set(results.map(result => result.data.balance)).size, 1);
  assert.ok(results[0].data.balance < 50);
});

test("真实 HTTP：对战在服务端判题，提前结算及未实现能力返回明确错误", async () => {
  const battle = await child.request("/api/battle", { action: "create-ai", stageId: "stage-fruit-1", childAccuracy: 1 }); expectStatus(battle, 201);
  battleId = battle.data.battleId;
  assert.equal(battle.data.botConfig.level, "easy");
  expectStatus(await child.request("/api/battle", { action: "resolve", battleId }), 409);
  expectStatus(await secondChild.request(`/api/battle/${battleId}`), 403);
  expectStatus(await guardian.request(`/api/battle/${battleId}`));
  expectStatus(await child.request("/api/battle", { action: "accept-parent", battleId }), 501);
  const before = (await db.query("select balance from star_wallets where child_profile_id=$1", [childId])).rows[0].balance;
  for (let roundIndex = 1; roundIndex <= 3; roundIndex++) {
    const detail = (await child.request(`/api/battle/${battleId}`)).data.battle;
    assert.equal(detail.rank, null);
    const question = (await db.query("select * from questions where id=$1", [detail.question.id])).rows[0];
    const optionId = FRUIT_OPTIONS.find(option => option.label === question.options[question.correct_index])!.id;
    const request = { action: "submit-round", battleId, questionId: question.id, roundIndex, optionId, latencyMs: 0, correct: false, aiCorrect: true };
    const responses = await Promise.all([child.request("/api/battle", request), child.request("/api/battle", request)]);
    responses.forEach(result => expectStatus(result));
    assert.equal(responses[0].data.aiLatencyMs, responses[1].data.aiLatencyMs);
    assert.ok(responses[0].data.aiLatencyMs >= 3000 && responses[0].data.aiLatencyMs <= 5000);
  }
  const final = (await child.request(`/api/battle/${battleId}`)).data.battle;
  assert.equal(final.status, "resolved");
  const settled = await Promise.all(Array.from({ length: 3 }, () => child.request("/api/battle", { action: "resolve", battleId })));
  settled.forEach(result => expectStatus(result));
  assert.equal(Number((await db.query("select count(*) from battle_rounds where battle_id=$1", [battleId])).rows[0].count), 6);
  const after = (await db.query("select balance from star_wallets where child_profile_id=$1", [childId])).rows[0].balance;
  assert.equal(after, before + (final.winnerId === childId ? 10 : 0));
  assert.equal(final.winnerId, childId);
  const rematch = await child.request("/api/battle", { action: "create-ai", stageId: "stage-fruit-1" });
  expectStatus(rematch, 201);
  assert.equal(rematch.data.botConfig.level, "easy");
  for (let roundIndex = 1; roundIndex <= 3; roundIndex++) {
    const id = rematch.data.battleId;
    const { question } = (await child.request(`/api/battle/${id}`)).data.battle;
    const row = (await db.query("select options, correct_index from questions where id=$1", [question.id])).rows[0];
    const optionId = FRUIT_OPTIONS.find(option => option.label === row.options[row.correct_index])!.id;
    expectStatus(await child.request("/api/battle", { action: "submit-round", battleId: id, questionId: question.id, roundIndex, optionId, latencyMs: 1000 }));
  }
  const promoted = await child.request("/api/battle", { action: "create-ai", stageId: "stage-fruit-1" });
  expectStatus(promoted, 201);
  assert.equal(promoted.data.botConfig.level, "normal");
  const resumed = await child.request("/api/battle", { action: "create-ai", stageId: "stage-fruit-1" });
  assert.equal(resumed.data.battleId, promoted.data.battleId);
  assert.equal(resumed.data.botConfig.level, "normal");
});

test("真实 HTTP：真人房间双人就绪、全题库抽题、十回合结算和原房间再战", async () => {
  const outsider = client();
  expectStatus(await outsider.request("/api/auth", { action: "guest-signup", deviceId: outsider.deviceId }));
  const stageId = "stage-fruit-1";
  const created = await child.request("/api/battle/duel", { stageId });
  expectStatus(created, 201);
  assert.match(created.data.inviteCode, /^[0-9]{4}$/);
  const path = `/api/battle/duel/${created.data.id}`;
  const invite = `/api/battle/duel/${created.data.inviteCode}/join`;
  expectStatus(await child.request(`${path}/start`, {}), 409);
  const hostReady = await child.request(`${path}/ready`, {});
  expectStatus(hostReady);
  assert.equal(hostReady.data.status, "waiting");
  assert.equal(hostReady.data.question, null);
  const joined = await secondChild.request(invite, {});
  expectStatus(joined);
  assert.equal(joined.data.status, "waiting");
  assert.equal(joined.data.id, created.data.id);
  assert.equal(joined.data.isHost, false);
  assert.equal(joined.data.host.ready, true);
  assert.equal(joined.data.guest.ready, false);
  assert.ok(joined.data.host.nickname);
  assert.ok(joined.data.guest.nickname);
  assert.equal(joined.data.host.avatarUrl, null);
  expectStatus(await outsider.request(invite, {}), 409);
  expectStatus(await outsider.request(`${path}/presence`, {}), 404);
  expectStatus(await child.request(`${path}/answer`, { roundIndex: 1, optionId: "apple" }), 409);
  const guestReady = await secondChild.request(`${path}/ready`, {});
  expectStatus(guestReady);
  assert.equal(guestReady.data.status, "waiting");
  assert.equal(guestReady.data.guest.ready, true);
  expectStatus(await secondChild.request(`${path}/start`, {}), 403);
  const started = await child.request(`${path}/start`, {});
  expectStatus(started);
  assert.equal(started.data.status, "playing");
  expectStatus(await outsider.request(invite, {}), 404);

  const questions = (await db.query("select id, options, correct_index from questions")).rows;
  const seen = new Set<string>();
  const roomId = created.data.id;
  expectStatus(await outsider.request(`${path}/answer`, { roundIndex: 1, optionId: "apple" }), 404);
  expectStatus(await child.request(`${path}/answer`, { roundIndex: 1, optionId: "apple", latencyMs: 1 }), 400);
  expectStatus(await child.request(`${path}/answer`, { roundIndex: 2, optionId: "apple" }), 409);
  expectStatus(await child.request(`${path}/answer`, { roundIndex: 1, optionId: "invalid-option" }), 400);
  assert.equal((await db.query("select count(*)::int as count from duel_answers where room_id=$1", [roomId])).rows[0].count, 0);

  for (let roundIndex = 1; roundIndex <= 10; roundIndex++) {
    const [host, guest] = await Promise.all([child.request(`${path}/presence`, {}), secondChild.request(`${path}/presence`, {})]);
    const expected = questions.find(question => question.id === host.data.question.id);
    assert.ok(expected);
    if (roundIndex <= questions.length) {
      assert.equal(seen.has(expected.id), false);
      seen.add(expected.id);
    }
    const correct = FRUIT_OPTIONS.find(option => option.label === expected.options[expected.correct_index])!.id;
    const wrong = FRUIT_OPTIONS.find(option => option.label === expected.options[(expected.correct_index + 1) % expected.options.length])!.id;
    for (const result of [host, guest]) {
      expectStatus(result);
      assert.equal(result.data.roundIndex, roundIndex);
      assert.equal(result.data.question.id, expected.id);
      assert.deepEqual(result.data.question.options.map((option: { label: string }) => option.label), expected.options);
      assert.equal("correctIndex" in result.data.question, false);
    }
    if (roundIndex === 1) {
      const attempts = await Promise.all(Array.from({ length: 2 }, () => child.request(`${path}/answer`, { roundIndex, optionId: correct })));
      assert.deepEqual(attempts.map(item => item.response.status).sort(), [200, 409]);
      await db.query("update duel_rooms set round_started_at = clock_timestamp() - interval '10 seconds' where id=$1", [roomId]);
      const late = await secondChild.request(`${path}/answer`, { roundIndex, optionId: wrong });
      expectStatus(late, 409);
      assert.equal(late.data.error, "DUEL_ROUND_TIMEOUT");
      expectStatus(await secondChild.request(`${path}/presence`, {}));
    } else {
      const results = await Promise.all([child.request(`${path}/answer`, { roundIndex, optionId: correct }),
        secondChild.request(`${path}/answer`, { roundIndex, optionId: wrong })]);
      results.forEach(result => expectStatus(result));
    }
  }
  const host = await child.request(`${path}/presence`, {});
  const guest = await secondChild.request(`${path}/presence`, {});
  assert.equal(host.data.status, "finished");
  assert.equal(host.data.result, "win");
  assert.equal(guest.data.result, "loss");
  assert.equal(host.data.score, guest.data.opponentScore);
  assert.equal(host.data.question, null);
  const saved = await db.query("select player_id, latency_ms, score from duel_answers where room_id=$1", [roomId]);
  assert.equal(saved.rowCount, 19);
  assert.ok(saved.rows.filter(row => row.player_id === childId).every(row => row.latency_ms >= 0 && row.latency_ms < 10000 && row.score >= 100));
  assert.equal(seen.size, questions.length);

  const rematches = await Promise.all([child, secondChild].map(player => player.request(`${path}/rematch?match=1`, {})));
  for (const next of rematches) {
    expectStatus(next);
    assert.equal(next.data.id, roomId);
    assert.equal(next.data.matchNumber, 2);
    assert.equal(next.data.status, "waiting");
    assert.equal(next.data.host.ready, false);
    assert.equal(next.data.guest.ready, false);
    assert.equal(next.data.score, 0);
    assert.equal(next.data.result, null);
  }
  expectStatus(await child.request(`${path}/start`, {}), 409);
  expectStatus(await child.request(`${path}/ready`, {}));
  expectStatus(await child.request(`${path}/start`, {}), 409);
  expectStatus(await secondChild.request(`${path}/ready`, {}));
  const newMatch = await child.request(`${path}/start`, {});
  expectStatus(newMatch);
  assert.equal(newMatch.data.roundIndex, 1);
  const currentAnswer = { roundIndex: 1, optionId: newMatch.data.question.options[0].id };
  const stale = await child.request(`${path}/answer?match=1`, currentAnswer);
  expectStatus(stale, 409);
  assert.equal(stale.data.error, "DUEL_MATCH_CHANGED");
  expectStatus(await child.request(`${path}/answer?match=2`, currentAnswer));
  const history = await db.query("select match_number, count(*)::int as count from duel_answers where room_id=$1 group by match_number order by match_number", [roomId]);
  assert.deepEqual(history.rows, [{ match_number: 1, count: 19 }, { match_number: 2, count: 1 }]);
});

test("真实 HTTP：公开大厅只列在线公开房间，并发加入只录取一人", async () => {
  const visitor = client();
  expectStatus(await visitor.request("/api/auth", { action: "guest-signup", deviceId: visitor.deviceId }));
  const root = "/api/battle/duel";
  const create = async (isPublic: boolean) => {
    const result = await child.request(root, { stageId: "stage-fruit-1", isPublic });
    expectStatus(result, 201);
    return result.data.id;
  };
  const open = await create(true);
  const offline = await create(true);
  const privateRoom = await create(false);
  await db.query("update duel_rooms set host_seen_at=clock_timestamp() - interval '46 seconds' where id=$1", [offline]);
  const listing = await visitor.request(root);
  expectStatus(listing);
  assert.deepEqual(listing.data.rooms.map((room: { id: string }) => room.id), [open]);
  assert.equal(listing.data.rooms[0].canJoin, true);
  assert.equal("inviteCode" in listing.data.rooms[0], false);
  expectStatus(await visitor.request(`${root}/${privateRoom}/join-public`, {}), 404);
  expectStatus(await visitor.request(`${root}/${offline}/join-public`, {}), 409);
  const joined = await Promise.all([visitor, secondChild].map(player => player.request(`${root}/${open}/join-public`, {})));
  assert.deepEqual(joined.map(result => result.response.status).sort(), [200, 409]);
  const occupied = await visitor.request(root);
  assert.equal(occupied.data.rooms[0].playerCount, 2);
  assert.equal(occupied.data.rooms[0].canJoin, false);
  expectStatus(await child.request(`${root}/${open}/leave`, {}));
  assert.deepEqual((await visitor.request(root)).data.rooms, []);
});

test("真实 HTTP：真人对战恢复连接、离线关闭、主动离开和等待过期", async () => {
  async function room() {
    const created = await child.request("/api/battle/duel", { stageId: "stage-fruit-1" });
    expectStatus(created, 201);
    return { id: created.data.id, path: `/api/battle/duel/${created.data.id}`,
      invite: `/api/battle/duel/${created.data.inviteCode}/join` };
  }
  const playing = await room();
  expectStatus(await secondChild.request(playing.invite, {}));
  await Promise.all([child, secondChild].map(async player => expectStatus(await player.request(`${playing.path}/ready`, {}))));
  await db.query("update duel_rooms set guest_seen_at = clock_timestamp() - interval '46 seconds' where id=$1", [playing.id]);
  expectStatus(await child.request(`${playing.path}/start`, {}), 409);
  expectStatus(await secondChild.request(`${playing.path}/ready`, {}));
  expectStatus(await child.request(`${playing.path}/start`, {}));
  await db.query("update duel_rooms set guest_seen_at = clock_timestamp() - interval '15 seconds' where id=$1", [playing.id]);
  const resumed = await secondChild.request(`${playing.path}/presence`, {});
  expectStatus(resumed);
  assert.equal(resumed.data.status, "playing");
  await db.query("update duel_rooms set guest_seen_at = clock_timestamp() - interval '46 seconds' where id=$1", [playing.id]);
  const disconnected = await child.request(`${playing.path}/presence`, {});
  assert.equal(disconnected.data.status, "closed");
  assert.equal(disconnected.data.endedReason, "disconnected");
  assert.equal((await secondChild.request(`${playing.path}/presence`, {})).data.endedReason, "disconnected");
  const abandoned = await room();
  const left = await child.request(`${abandoned.path}/leave`, {});
  assert.equal(left.data.endedReason, "left");
  expectStatus(await secondChild.request(abandoned.invite, {}), 404);
  const waiting = await room();
  await db.query("update duel_rooms set expires_at = clock_timestamp() where id=$1", [waiting.id]);
  const expired = await child.request(`${waiting.path}/presence`, {});
  assert.equal(expired.data.endedReason, "waiting_timeout");
});

test("真实 HTTP：旧签名会话检查数据库身份后换发，家长登录保留儿童数据", async () => {
  const legacy = client();
  const token = signSessionValue(JSON.stringify({ userId: childUserId, childProfileId: childId, role: "child", issuedAt: Date.now(), expiresAt: Date.now() + 3600000 }), process.env.SESSION_SECRET!);
  await legacy.jar.setCookie(`ws_session=${token}; Path=/; HttpOnly`, base);
  const upgraded = await legacy.request("/api/auth", { action: "guest-signup", deviceId: legacy.deviceId }); expectStatus(upgraded);
  assert.equal(upgraded.data.childProfileId, childId);
  expectStatus(await legacy.request("/api/learning/sessions", { stageId: "stage-fruit-2" }), 403);
  const before = (await db.query("select count(*) from attempts where child_profile_id=$1", [childId])).rows[0].count;
  expectStatus(await legacy.request("/api/auth/sign-in/email", { email: "guardian@example.com", password: "wordspire-real-test-password" }));
  assert.equal((await db.query("select role from users where id=$1", [childUserId])).rows[0].role, "child");
  assert.equal((await db.query("select count(*) from attempts where child_profile_id=$1", [childId])).rows[0].count, before);
  expectStatus(await child.request("/api/child/overview"));
  const forged = client();
  const wrong = signSessionValue(JSON.stringify({ userId: guardianId, childProfileId: childId, role: "child", issuedAt: Date.now(), expiresAt: Date.now() + 3600000 }), process.env.SESSION_SECRET!);
  await forged.jar.setCookie(`ws_session=${wrong}; Path=/`, base);
  expectStatus(await forged.request("/api/auth", { action: "guest-signup" }), 401);
  const invalid = client(); await invalid.jar.setCookie("ws_session=invalid.signature; Path=/", base);
  expectStatus(await invalid.request("/api/auth", { action: "guest-signup" }), 401);
});

test("真实 HTTP：Cron 鉴权、真实失败记录、重试和重复调用保护", async () => {
  assert.equal((await fetch(`${base}/api/cron/weekly-report`)).status, 401);
  assert.equal((await fetch(`${base}/api/cron/risk-scan`, { headers: { Authorization: "Bearer wrong" } })).status, 401);
  const cron = (path: string) => fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` } });
  await db.query("create function test_fail_report() returns trigger language plpgsql as $$ begin raise exception 'test report transaction failure'; end $$");
  await db.query("create trigger test_fail_report before insert on learning_reports for each row execute function test_fail_report()");
  try { assert.equal((await cron("/api/cron/weekly-report")).status, 500); }
  finally { await db.query("drop trigger test_fail_report on learning_reports"); await db.query("drop function test_fail_report()"); }
  assert.equal((await db.query("select status from cron_runs where task='weekly-report'")).rows[0].status, "failed");
  assert.equal(Number((await db.query("select count(*) from learning_reports")).rows[0].count), 0);
  const results = await Promise.all([cron("/api/cron/weekly-report"), cron("/api/cron/weekly-report"), cron("/api/cron/weekly-report")]);
  assert.ok(results.every(response => [200, 409].includes(response.status)));
  assert.equal((await cron("/api/cron/weekly-report")).status, 200);
  assert.equal(Number((await db.query("select count(*) from learning_reports where child_profile_id=$1", [childId])).rows[0].count), 1);
  assert.equal(Number((await db.query("select count(*) from notifications where user_id=$1 and kind='weekly_report'", [guardianId])).rows[0].count), 1);
  assert.equal(Number((await db.query("select count(*) from cron_attempts where status='failed' and error like '%test report transaction failure%'")).rows[0].count), 1);
  await db.query("update child_profiles set last_active_at=now()-interval '6 days', status='active' where id=$1", [childId]);
  assert.equal((await cron("/api/cron/risk-scan")).status, 200);
  assert.equal((await cron("/api/cron/risk-scan")).status, 200);
  assert.equal(Number((await db.query("select count(*) from notifications where user_id=$1 and kind='at_risk'", [guardianId])).rows[0].count), 1);
  assert.equal((await db.query("select status from child_profiles where id=$1", [childId])).rows[0].status, "at_risk");
});

test("真实 HTTP：报告空状态、通知所属权限、校验详情和 OpenAPI", async () => {
  const report = await secondChild.request("/api/report"); expectStatus(report);
  assert.equal(report.data.report.status, "empty");
  assert.equal(report.data.report.overview.accuracy, null);
  assert.deepEqual(report.data.report.abilities, []);
  assert.deepEqual(report.data.report.achievements, []);
  const notices = await guardian.request("/api/notify"); expectStatus(notices);
  assert.ok(notices.data.items.length > 0);
  const id = notices.data.items[0].id;
  expectStatus(await child.request("/api/notify", { ids: [id] }));
  assert.equal((await db.query("select status from notifications where id=$1", [id])).rows[0].status, "queued");
  expectStatus(await guardian.request("/api/notify", { ids: [id] }));
  assert.equal((await db.query("select status from notifications where id=$1", [id])).rows[0].status, "read");
  const invalid = await child.request("/api/learning/sessions", { stageId: 123 }); expectStatus(invalid, 400);
  assert.ok(invalid.data.issues.length); assert.equal(invalid.data.requestId, invalid.response.headers.get("x-request-id"));
  const malformed = await makeFetchCookie(globalThis.fetch, child.jar)(`${base}/api/sync`, { method: "POST", headers: { "Content-Type": "application/json", "X-WordSpire-Device-Id": child.deviceId }, body: "{" });
  assert.equal(malformed.status, 400);
  const spec = await fetch(`${base}/api/openapi`); assert.equal(spec.status, 200);
  const document = await spec.json();
  assert.ok(Object.keys(document.paths).length >= 25);
  await SwaggerParser.validate(document);
  const code = (await child.request("/api/child/friend-code")).data.code;
  const bindings = [];
  for (let index = 0; index < 10; index++) bindings.push(await guardian.request("/api/bindings", { code }));
  assert.ok(bindings.some(result => result.response.status === 429));
});

test("真实 HTTP：跨儿童并发使用相同 160 字符幂等标识，只产生一条答题记录", async () => {
  const firstSession = (await child.request("/api/learning/sessions", { stageId: "stage-fruit-2" })).data.session.id;
  const secondSession = (await secondChild.request("/api/learning/sessions", { stageId: "stage-fruit-1" })).data.session.id;
  const idempotencyKey = "global-attempt-".padEnd(160, "x");
  const results = await Promise.all([
    child.request(`/api/learning/sessions/${firstSession}/attempts`, { ...await correctAnswer(firstSession), idempotencyKey }),
    secondChild.request(`/api/learning/sessions/${secondSession}/attempts`, { ...await correctAnswer(secondSession), idempotencyKey }),
  ]);
  assert.deepEqual(results.map(result => result.response.status).sort(), [200, 409]);
  assert.equal(Number((await db.query("select count(*) from attempts where idempotency_key=$1", [idempotencyKey])).rows[0].count), 1);
});

test("真实 HTTP：过期会话和数据库认证限流", async () => {
  const user = (await db.query("select user_id from child_profiles where id=$1", [secondChildId])).rows[0].user_id;
  await db.query("update auth_sessions set expires_at=now()-interval '1 second' where user_id=$1", [user]);
  expectStatus(await secondChild.request("/api/child/overview"), 401);
  const responses = [];
  for (let index = 0; index < 11; index++) responses.push(await client().request("/api/auth/sign-in/email", { email: "nobody@example.com", password: "invalid-password" }));
  assert.ok(responses.some(result => result.response.status === 429));
  assert.ok(Number((await db.query("select count(*) from rate_limits")).rows[0].count) > 0);
});

test("真实 HTTP：老账号可学习新课程，跨单元解锁和复习结算保留奖励", async () => {
  await db.query(`
    insert into courses(id, kind, title, unit_ids) values ('test-course', 'vocab', '集成测试课程', '["test-unit-1","test-unit-2"]');
    insert into units(id, course_id, title, "order", stage_ids) values
      ('test-unit-1', 'test-course', '第一个单元', 1, '["test-stage-1"]'),
      ('test-unit-2', 'test-course', '第二个单元', 2, '["test-stage-2"]');
    insert into stages(id, unit_id, title, "order", points_reward) values
      ('test-stage-1', 'test-unit-1', '认识文具', 1, 3),
      ('test-stage-2', 'test-unit-2', '认识动物', 1, 3);
    insert into questions(id, stage_id, type, difficulty, target_word, options, correct_index) values
      ('test-book-pencil', 'test-stage-1', 'meaning_match', 1, 'pencil', '["铅笔","尺子"]', 0),
      ('test-book-panda', 'test-stage-2', 'meaning_match', 1, 'panda', '["小狗","大熊猫"]', 1);
  `);
  expectStatus(await client().request("/api/child/courses"), 401);
  const getCourse = async () => {
    const catalog = await child.request("/api/child/courses");
    expectStatus(catalog);
    return catalog.data.courses.find((course: { id: string }) => course.id === "test-course");
  };
  assert.deepEqual((await getCourse()).units.map((unit: { stages: { status: string }[] }) => unit.stages[0].status), ["unlocked", "locked"]);
  expectStatus(await child.request("/api/learning/sessions", { stageId: "test-stage-2" }), 409);
  expectStatus(await child.request("/api/learning/sessions", { stageId: "test-stage-1", mode: "review" }), 409);
  const initial = await child.request("/api/learning/sessions", { stageId: "test-stage-1" });
  expectStatus(initial, 201);
  assert.equal(initial.data.session.mode, "learn");
  assert.equal(initial.data.session.question.type, "meaning_match");
  assert.equal(initial.data.session.question.translation, "pencil");

  const finish = async (session: { id: string; question: { id: string } }) => {
    const answer = await child.request(`/api/learning/sessions/${session.id}/attempts`, {
      questionId: session.question.id, optionId: "铅笔", latencyMs: 1000, idempotencyKey: `${session.id}:pencil`,
    });
    expectStatus(answer);
    assert.equal(answer.data.correct, true);
    assert.equal(answer.data.translation, "铅笔");
    const completed = await child.request(`/api/learning/sessions/${session.id}/complete`, {});
    expectStatus(completed);
    return completed.data;
  };
  const learned = await finish(initial.data.session);
  assert.equal(learned.earnedStars, 4);
  assert.deepEqual((await getCourse()).units.map((unit: { stages: { status: string }[] }) => unit.stages[0].status), ["completed", "unlocked"]);
  const progress = async () => (await db.query("select status, version, completed_stars from stage_progress where child_profile_id=$1 and stage_id='test-stage-1'", [childId])).rows[0];
  const wallet = async () => (await db.query("select balance, total_earned from star_wallets where child_profile_id=$1", [childId])).rows[0];
  const beforeProgress = await progress();
  const beforeWallet = await wallet();
  const review = await child.request("/api/learning/sessions", { stageId: "test-stage-1", mode: "review" });
  expectStatus(review, 201);
  const resumed = await child.request("/api/learning/sessions", { stageId: "test-stage-1", mode: "review" });
  expectStatus(resumed, 201);
  assert.equal(resumed.data.session.id, review.data.session.id);
  const reviewed = await finish(review.data.session);
  assert.equal(reviewed.mode, "review");
  assert.equal(reviewed.score, 100);
  assert.equal(reviewed.earnedStars, 0);
  assert.deepEqual(await progress(), beforeProgress);
  assert.deepEqual(await wallet(), beforeWallet);
});

test("真实课程验收：三册全册闯关、四种交互、复习与能力报告", { timeout: 180000 }, async () => {
  const packs = await loadTextbookCurricula();
  const content = drizzle(db, { schema });
  const receipts = [];
  for (const book of packs) {
    const first = await content.transaction(tx => installTextbookCurriculum(tx, book));
    const repeat = await content.transaction(tx => installTextbookCurriculum(tx, book));
    assert.deepEqual(repeat, first);
    receipts.push(first);
  }
  assert.equal(receipts.filter(receipt => receipt.courseId.startsWith("pep")).reduce((sum, item) => sum + item.stages, 0), 96);
  assert.equal(receipts.find(item => item.courseId === "ff-starter")?.stages, 60);

  const publicKinds = new Set<string>();
  const curriculumIds = packs.map(pack => pack.id);
  const staged = await db.query("select count(*)::int as count from stages s join units u on u.id=s.unit_id where u.course_id=any($1)", [curriculumIds]);
  assert.equal(staged.rows[0].count, receipts.reduce((sum, item) => sum + item.stages, 0));

  const runStage = async (learner: ReturnType<typeof client>, stage: CompiledStage, review: boolean, options?: { assisted?: boolean; fail?: boolean; replay?: boolean }) => {
    const started = await learner.request("/api/learning/sessions", { stageId: stage.id, mode: review ? "review" : "learn" });
    expectStatus(started, 201);
    const exercises = review ? stage.review : stage.questions;
    const sessionId = started.data.session.id;
    assert.equal(started.data.session.totalQuestions, exercises.length);
    let current = started.data.session.question;
    for (const [index, question] of exercises.entries()) {
      assert.equal(current.id, question.id);
      if (question.activity) {
        publicKinds.add(current.activity.kind);
        assert.deepEqual(current.activity, JSON.parse(JSON.stringify(question.activity.view)));
        assert.equal("answers" in current.activity, false);
        assert.equal(current.options.length, 0);
      }
      const response = questionBody(question, sessionId, options);
      const endpoint = "/api/learning/sessions/" + sessionId + "/attempts";
      const answer = await learner.request(endpoint, response);
      expectStatus(answer);
      assert.equal(answer.data.correct, !options?.fail, question.id);
      if (question.activity) {
        assert.equal(answer.data.activityFeedback.correctSteps.every(Boolean), !options?.fail);
        if (question.type === "listen_dispatch") assert.equal(answer.data.activityFeedback.usedTranscript, options?.assisted === true);
      }
      if (index === 0 && options?.replay) {
        const replayed = await learner.request(endpoint, response);
        expectStatus(replayed);
        assert.deepEqual(replayed.data, answer.data);
        expectStatus(await learner.request(endpoint, { ...response, latencyMs: 2001 }), 409);
      }
      assert.equal(answer.data.sessionComplete, index === exercises.length - 1);
      current = answer.data.nextQuestion;
    }
    const path = "/api/learning/sessions/" + sessionId + "/complete";
    const result = await learner.request(path, {});
    expectStatus(result);
    assert.equal(result.data.score, options?.fail ? 0 : 100);
    assert.equal(result.data.passed, !options?.fail);
    assert.equal(result.data.earnedStars, review || options?.fail ? 0 : 5);
    if (options?.replay) {
      const again = await learner.request(path, {});
      expectStatus(again);
      assert.deepEqual(again.data, result.data);
    }
  };

  await Promise.all(packs.map(async book => {
    const learner = client();
    const childInfo = await learner.request("/api/auth", { action: "guest-signup", age: book.starter ? 5 : 8 });
    expectStatus(childInfo);
    const path = book.units.flatMap(unit => unit.stages);
    expectStatus(await learner.request("/api/learning/sessions", { stageId: path[1].id }), 409);
    expectStatus(await learner.request("/api/battle", { action: "create-ai", stageId: path[0].id }), 409);
    const courses = await learner.request("/api/child/courses");
    expectStatus(courses);
    const selected = courses.data.courses.find((value: { id: string }) => value.id === book.id);
    assert.deepEqual(selected.units.map((unit: { lessons: unknown }) => unit.lessons), book.units.map(unit => unit.lessons));
    if (book.starter) {
      await runStage(learner, path[0], false, { fail: true, replay: true });
      expectStatus(await learner.request("/api/learning/sessions", { stageId: path[1].id }), 409);
    }
    for (const [index, stage] of path.entries()) {
      await runStage(learner, stage, false, index === 0 ? { replay: true } : undefined);
      await runStage(learner, stage, true, index === 0 ? { assisted: book.starter } : undefined);
    }
    const overview = await learner.request("/api/child/overview");
    expectStatus(overview);
    assert.equal(overview.data.overview.wallet.balance, path.length * 5);
    const report = await learner.request("/api/report");
    expectStatus(report);
    assert.equal(report.data.report.abilities.length, 4);
    const listening = report.data.report.abilityStats.find((item: { key: string }) => item.key === "listen_dispatch");
    assert.equal(listening.assistedAttemptCount, book.starter ? path[0].review.length : 0);
    assert.equal(listening.assistedCorrectCount, listening.assistedAttemptCount);
    assert.ok(listening.independentAttemptCount > 0);
  }));

  assert.deepEqual([...publicKinds].sort(), ["dialogue_partner", "listen_dispatch", "sentence_repair", "storybook_clues"]);
  process.stdout.write("三册教材验收 " + JSON.stringify(receipts) + "\n");
});

function questionBody(question: CompiledQuestion, sessionId: string, options?: { assisted?: boolean; fail?: boolean }) {
  const common = { questionId: question.id, latencyMs: 2000, idempotencyKey: sessionId + ":" + question.id };
  if (question.activity) {
    const view = question.activity.view;
    const selections = [...question.activity.answers[0]];
    if (options?.fail) {
      assert.equal(view.kind, "listen_dispatch");
      selections[0] = view.choices.find(choice => !selections.includes(choice.id))!.id;
    }
    const activityAnswer = view.kind === "listen_dispatch"
      ? { selections, replayCount: 1, usedTranscript: options?.assisted === true }
      : { selections };
    return { ...common, activityAnswer };
  }
  const label = question.options[question.correctIndex];
  return { ...common, optionId: FRUIT_OPTIONS.find(option => option.label === label)?.id ?? label.toLowerCase() };
}
