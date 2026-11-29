import { asc, and, eq, gte, inArray } from "drizzle-orm";
import { db, type DatabaseExecutor } from "@/lib/db";
import { attempts, childProfiles, collectionItems, proficiencies, questions, sessions, stages, starWallets, users } from "@/lib/db/schema";
import type { ChildCourseDTO, ChildOverviewDTO, CollectionDTO, CollectionEntryDTO, CourseUnitDTO, LearningMode, LearningSessionDTO, QuestionDTO, QuestionType, StageSummaryDTO } from "@/types";
import { storedActivitySchema } from "@/lib/learning/activity";
import { listCoursePath } from "./course-path";
import { COLLECTION_SEED, FRUIT_OPTIONS, FRUIT_TRANSLATIONS } from "./seed";

function summarizeStage({ stage, progress, status, prerequisiteTitle }: Awaited<ReturnType<typeof listCoursePath>>[number]): StageSummaryDTO {
  const completedStars = progress?.completedStars ?? 0;
  const descriptions = {
    completed: `已完成 · 获得 ${completedStars} 星`,
    in_progress: "进行中",
    unlocked: "可以开始",
    locked: `先完成「${prerequisiteTitle}」`,
  };
  return {
    id: stage.id, unitId: stage.unitId, title: stage.title, order: stage.order, pointsReward: stage.pointsReward,
    passPercent: stage.passPercent ?? undefined, status, completedStars, description: descriptions[status],
  };
}

export async function getChildOverview(childProfileId: string): Promise<ChildOverviewDTO> {
  const row = (await db.select({ profile: childProfiles, user: users }).from(childProfiles)
    .innerJoin(users, eq(childProfiles.userId, users.id)).where(eq(childProfiles.id, childProfileId)).limit(1))[0];
  if (!row) throw new Error("CHILD_NOT_FOUND");
  const wallet = (await db.select().from(starWallets).where(eq(starWallets.childProfileId, childProfileId)))[0];
  if (!wallet) throw new Error("儿童钱包缺失");
  const todayStart = new Date();
  todayStart.setUTCHours(0, 0, 0, 0);
  const weekStart = new Date(Date.now() - 7 * 86400000);
  const todayRows = await db.select({ id: attempts.id }).from(attempts).where(and(eq(attempts.childProfileId, childProfileId), gte(attempts.answeredAt, todayStart)));
  const weekRows = await db.select({ correct: attempts.correct }).from(attempts).where(and(eq(attempts.childProfileId, childProfileId), gte(attempts.answeredAt, weekStart)));
  const newWords = await db.select({ id: proficiencies.id }).from(proficiencies).where(and(eq(proficiencies.childProfileId, childProfileId), gte(proficiencies.firstMasteredAt, weekStart)));
  const path = await listCoursePath(db, childProfileId);
  const current = path.find(row => row.status === "in_progress") ?? path.find(row => row.status === "unlocked");
  return { child: { id: row.profile.id, nickname: row.user.nickname, level: row.profile.level, wordCount: row.profile.wordCount,
    streak: row.profile.streak, status: row.profile.status as ChildOverviewDTO["child"]["status"] },
    wallet: { balance: wallet.balance, totalEarned: wallet.totalEarned }, today: { completed: Math.min(todayRows.length, 5), total: 5 },
    weekly: { newWords: newWords.length, accuracy: weekRows.length ? weekRows.filter(item => item.correct).length / weekRows.length : null },
    currentStageId: current?.stage.id ?? null, currentStageTitle: current?.stage.title,
    currentStageStatus: current?.status === "in_progress" ? "in_progress" : current ? "unlocked" : undefined };
}

export async function listChildStages(childProfileId: string): Promise<StageSummaryDTO[]> {
  return (await listCoursePath(db, childProfileId)).map(summarizeStage);
}

export async function listChildCourses(childProfileId: string): Promise<ChildCourseDTO[]> {
  const catalog = new Map<string, ChildCourseDTO>();
  const unitsById = new Map<string, CourseUnitDTO>();
  for (const row of await listCoursePath(db, childProfileId)) {
    let course = catalog.get(row.course.id);
    if (!course) {
      course = { id: row.course.id, title: row.course.title, units: [] };
      catalog.set(course.id, course);
    }
    let unit = unitsById.get(row.unit.id);
    if (!unit) {
      unit = { id: row.unit.id, title: row.unit.title, order: row.unit.order, stages: [],
        lessons: row.unit.lessonReferences ?? undefined };
      unitsById.set(unit.id, unit);
      course.units.push(unit);
    }
    unit.stages.push(summarizeStage(row));
  }
  return [...catalog.values()];
}

function optionId(label: string): string { return FRUIT_OPTIONS.find(option => option.label === label)?.id ?? label.toLowerCase(); }
export function questionToDto(question: typeof questions.$inferSelect): QuestionDTO {
  const type = question.type as QuestionType;
  if (question.activity) {
    const { view } = storedActivitySchema.parse(question.activity);
    return { id: question.id, stageId: question.stageId, type, targetWord: "", translation: "",
      promptAudioUrl: question.promptAudioUrl, options: [], activity: view };
  }
  const picture = type === "picture_pick";
  return { id: question.id, stageId: question.stageId, type, targetWord: question.targetWord,
    translation: (picture ? FRUIT_TRANSLATIONS[question.targetWord.toLowerCase()]?.translation : undefined) ?? question.targetWord,
    promptAudioUrl: question.promptAudioUrl,
    options: question.options.map(label => ({ id: optionId(label), visual: picture ? FRUIT_TRANSLATIONS[optionId(label)]?.visual ?? "❓" : "", label })) };
}
export async function getQuestionSequence(stageId: string, order: string[] | null, executor: DatabaseExecutor = db) {
  if (order === null) return executor.select().from(questions).where(eq(questions.stageId, stageId)).orderBy(asc(questions.id));
  if (!order.length || new Set(order).size !== order.length) throw new Error("关卡题目顺序为空或包含重复记录");
  const rows = await executor.select().from(questions).where(and(eq(questions.stageId, stageId), inArray(questions.id, order)));
  const byId = new Map(rows.map(row => [row.id, row]));
  return order.map(id => {
    const question = byId.get(id);
    if (!question) throw new Error("关卡题包缺少题目 " + id);
    return question;
  });
}
export async function getStageQuestions(stageId: string, executor: DatabaseExecutor = db, mode: LearningMode = "learn") {
  const [stage] = await executor.select().from(stages).where(eq(stages.id, stageId));
  if (!stage) return [];
  return getQuestionSequence(stageId, mode === "review" ? stage.reviewQuestionIds ?? stage.questionIds : stage.questionIds, executor);
}
export async function getLearningSession(sessionId: string, childProfileId: string, executor: DatabaseExecutor = db): Promise<LearningSessionDTO | null> {
  const session = (await executor.select().from(sessions).where(and(eq(sessions.id, sessionId), eq(sessions.childProfileId, childProfileId))).limit(1))[0];
  if (!session) return null;
  const stageQuestions = await getQuestionSequence(session.stageId, session.questionIds, executor);
  const current = stageQuestions[session.currentIndex];
  return { id: session.id, stageId: session.stageId, mode: session.mode, currentIndex: session.currentIndex, totalQuestions: session.totalQuestions,
    passPercent: session.passPercent ?? undefined,
    earnedStars: session.earnedStars, question: current ? questionToDto(current) : null };
}
export async function getCollection(childProfileId: string): Promise<CollectionDTO> {
  const unlockedRows = await db.select().from(collectionItems).where(eq(collectionItems.childProfileId, childProfileId));
  const unlocked = new Set(unlockedRows.map(row => `${row.kind}:${row.itemKey}`));
  const wallet = (await db.select().from(starWallets).where(eq(starWallets.childProfileId, childProfileId)))[0];
  if (!wallet) throw new Error("儿童钱包缺失");
  const toEntry = (item: typeof COLLECTION_SEED[number]): CollectionEntryDTO => ({ ...item, unlocked: unlocked.has(`${item.kind}:${item.itemKey}`) });
  return { balance: wallet.balance, characters: COLLECTION_SEED.filter(item => item.kind === "character").map(toEntry), badges: COLLECTION_SEED.filter(item => item.kind === "badge").map(toEntry) };
}
export function collectionSeedEntry(itemKey: string) { return COLLECTION_SEED.find(item => item.itemKey === itemKey) ?? null; }
