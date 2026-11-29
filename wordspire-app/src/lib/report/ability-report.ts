import { and, count, eq, gte, lt, sql } from "drizzle-orm";
import type { ReportDTO } from "@/types";
import type { DatabaseExecutor } from "../db";
import { attempts, questions } from "../db/schema";
import { ACTIVITY_KINDS, type ActivityKind } from "../learning/activity-contract";

const abilityLabels: Record<ActivityKind, string> = {
  listen_dispatch: "听力与指令理解",
  dialogue_partner: "情境表达",
  sentence_repair: "语序与句型",
  storybook_clues: "阅读与推断",
};

export interface ReportAbilityStat {
  key: ActivityKind;
  label: string;
  independentAttemptCount: number;
  independentCorrectCount: number;
  independentAccuracy: number | null;
  assistedAttemptCount: number;
  assistedCorrectCount: number;
}

export type ReportWithAbilityStats = ReportDTO & { abilityStats?: ReportAbilityStat[] };

export async function getAttemptReportData(executor: DatabaseExecutor, childProfileId: string, start: Date, end: Date) {
  const transcriptAssisted = sql`${questions.type} = 'listen_dispatch'
    and (${attempts.activityAnswer} -> 'usedTranscript') = 'true'::jsonb`;
  const rows = await executor.select({
    type: questions.type,
    attemptCount: count(),
    correctCount: sql<number>`count(*) filter (where ${attempts.correct})`.mapWith(Number),
    assistedAttemptCount: sql<number>`count(*) filter (where ${transcriptAssisted})`.mapWith(Number),
    assistedCorrectCount: sql<number>`count(*) filter (where ${attempts.correct} and ${transcriptAssisted})`.mapWith(Number),
  }).from(attempts)
    .innerJoin(questions, eq(questions.id, attempts.questionId))
    .where(and(eq(attempts.childProfileId, childProfileId), gte(attempts.answeredAt, start), lt(attempts.answeredAt, end)))
    .groupBy(questions.type);

  const rowsByType = new Map(rows.map(row => [row.type, row]));
  const abilityStats: ReportAbilityStat[] = ACTIVITY_KINDS.flatMap(key => {
    const row = rowsByType.get(key);
    if (!row) return [];
    const independentAttemptCount = row.attemptCount - row.assistedAttemptCount;
    const independentCorrectCount = row.correctCount - row.assistedCorrectCount;
    return [{
      key, label: abilityLabels[key], independentAttemptCount, independentCorrectCount,
      independentAccuracy: independentAttemptCount ? independentCorrectCount / independentAttemptCount : null,
      assistedAttemptCount: row.assistedAttemptCount,
      assistedCorrectCount: row.assistedCorrectCount,
    }];
  });
  const abilities: ReportDTO["abilities"] = abilityStats.flatMap(({ key, label, independentAccuracy }) =>
    independentAccuracy === null ? [] : [{ key, label, value: independentAccuracy }]);

  return {
    attemptCount: rows.reduce((total, row) => total + row.attemptCount, 0),
    correctCount: rows.reduce((total, row) => total + row.correctCount, 0),
    abilityStats,
    abilities,
  };
}
