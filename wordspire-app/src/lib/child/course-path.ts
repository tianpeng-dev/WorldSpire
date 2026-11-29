import { and, asc, eq } from "drizzle-orm";
import type { DatabaseExecutor } from "@/lib/db";
import { courses, stageProgress, stages, units } from "@/lib/db/schema";
import { AppError } from "@/lib/http/errors";
import type { StageStatus } from "@/types";

export async function listCoursePath(tx: DatabaseExecutor, childProfileId: string, courseId?: string) {
  const rows = await tx.select({ course: courses, unit: units, stage: stages, progress: stageProgress })
    .from(stages)
    .innerJoin(units, eq(units.id, stages.unitId))
    .innerJoin(courses, eq(courses.id, units.courseId))
    .leftJoin(stageProgress, and(eq(stageProgress.stageId, stages.id), eq(stageProgress.childProfileId, childProfileId)))
    .where(courseId ? eq(courses.id, courseId) : undefined)
    .orderBy(asc(courses.id), asc(units.order), asc(units.id), asc(stages.order), asc(stages.id));

  return rows.map((row, index) => {
    const previous = rows[index - 1];
    const predecessor = previous?.course.id === row.course.id ? previous : null;
    const storedStatus = row.progress?.status as StageStatus | undefined;
    const status: StageStatus = storedStatus && storedStatus !== "locked"
      ? storedStatus
      : !predecessor || predecessor.progress?.status === "completed" ? "unlocked" : "locked";
    return { ...row, status, prerequisiteTitle: predecessor?.stage.title ?? null };
  });
}

export async function getStagePosition(tx: DatabaseExecutor, childProfileId: string, stageId: string) {
  const [location] = await tx.select({ courseId: units.courseId }).from(stages)
    .innerJoin(units, eq(units.id, stages.unitId)).where(eq(stages.id, stageId));
  if (!location) throw new AppError("STAGE_NOT_FOUND", 404);
  const path = await listCoursePath(tx, childProfileId, location.courseId);
  const index = path.findIndex(row => row.stage.id === stageId);
  const current = path[index];
  if (!current) throw new AppError("STAGE_NOT_FOUND", 404);
  return { current, next: path[index + 1] };
}
