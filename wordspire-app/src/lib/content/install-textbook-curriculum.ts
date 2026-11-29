import { and, eq, inArray, sql } from "drizzle-orm";
import type { Transaction } from "@/lib/db";
import { courses, questions, stages, units } from "@/lib/db/schema";
import type { CompiledBook } from "./textbook-curriculum";

export async function installTextbookCurriculum(tx: Transaction, book: CompiledBook) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"curriculum:" + book.id}, 0))`);
  const first = { id: book.id, kind: book.starter ? "phonics" : "vocab", title: book.title, unitIds: book.units.map(unit => unit.id) };
  const existing = await tx.select({ id: units.id }).from(units).where(eq(units.courseId, book.id));
  if (existing.some(unit => !first.unitIds.includes(unit.id))) throw new Error("现有课程有本次未包含的单元 " + book.id);
  await tx.insert(courses).values(first).onConflictDoUpdate({
    target: courses.id, set: { title: first.title, unitIds: first.unitIds, kind: first.kind },
  });

  for (const [index, unit] of book.units.entries()) {
    const stageIds = unit.stages.map(stage => stage.id);
    const oldStages = await tx.select({ id: stages.id }).from(stages).where(eq(stages.unitId, unit.id));
    if (oldStages.some(stage => !stageIds.includes(stage.id))) throw new Error("单元有本次未包含的关卡 " + unit.id);
    const unitData = { id: unit.id, courseId: book.id, title: unit.title, order: index + 1, lessonReferences: unit.lessons, stageIds };
    await tx.insert(units).values(unitData).onConflictDoUpdate({
      target: units.id, set: { title: unitData.title, order: unitData.order, stageIds, lessonReferences: unit.lessons },
    });

    for (const stage of unit.stages) {
      const stageData = { id: stage.id, unitId: unit.id, title: stage.title, order: stage.order,
        pointsReward: 5, passPercent: 80 };
      await tx.insert(stages).values(stageData).onConflictDoUpdate({
        target: stages.id, set: { title: stageData.title, order: stageData.order, pointsReward: stageData.pointsReward, passPercent: stageData.passPercent },
      });
      const rows = [...stage.questions, ...stage.review].map(question => ({
        ...question, stageId: stage.id, difficulty: book.starter ? 1 : Math.min(5, 2 + Math.floor((stage.order - 1) / 3)),
      }));
      await tx.insert(questions).values(rows).onConflictDoNothing();
      const inserted = await tx.select({ id: questions.id }).from(questions).where(and(
        eq(questions.stageId, stage.id), inArray(questions.id, rows.map(row => row.id)),
      ));
      if (inserted.length !== rows.length) throw new Error("关卡题目导入校验失败 " + stage.id);
      await tx.update(stages).set({
        questionIds: stage.questions.map(question => question.id),
        reviewQuestionIds: stage.review.map(question => question.id),
      }).where(eq(stages.id, stage.id));
    }
  }
  const readyStages = book.units.flatMap(unit => unit.stages);
  return {
    courseId: book.id, units: book.units.length, lessons: book.units.reduce((sum, unit) => sum + unit.lessons.length, 0),
    stages: readyStages.length, practiceQuestions: readyStages.reduce((sum, stage) => sum + stage.questions.length, 0),
    reviewQuestions: readyStages.reduce((sum, stage) => sum + stage.review.length, 0),
  };
}
