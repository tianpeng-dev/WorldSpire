import { z } from "zod";
import { AppError } from "@/lib/http/errors";
import { activityAnswerSchema, publicActivitySchema, type ActivityAnswer, type ActivityFeedback, type PublicActivity } from "./activity-contract";

const activityDefinition = z.strictObject({
  view: publicActivitySchema,
  answers: z.array(z.array(z.string()).min(1).max(16)).min(1).max(30),
  explanation: z.string().trim().min(1).max(680),
});

export function selectionGroups(view: PublicActivity, selections: string[]) {
  const groups = (() => {
    switch (view.kind) {
      case "listen_dispatch": return Array.from({ length: view.count }, () => view.choices);
      case "dialogue_partner": return [view.choices, view.branches[selections[0]]?.choices ?? []];
      case "sentence_repair": return view.tiles.map(() => view.tiles);
      case "storybook_clues": return [view.choices, view.frames];
    }
  })();
  return groups;
}

function fits(view: PublicActivity, selections: string[]) {
  const groups = selectionGroups(view, selections);
  if (groups.length !== selections.length) return false;
  if ((view.kind === "sentence_repair" || view.kind === "listen_dispatch") && new Set(selections).size !== selections.length) return false;
  return selections.every((id, index) => groups[index].some(choice => choice.id === id));
}

export const storedActivitySchema = activityDefinition.superRefine(({ view, answers }, context) => {
  if (view.kind === "dialogue_partner") {
    const branches = Object.keys(view.branches);
    if (branches.length !== view.choices.length || view.choices.some(({ id }) => !Object.hasOwn(view.branches, id))) {
      context.addIssue({ code: "custom", path: ["view", "branches"], message: "每条回应需要对应后续对话" });
    }
  }
  for (const [index, ids] of answers.entries()) {
    if (!fits(view, ids)) context.addIssue({ code: "custom", path: ["answers", index], message: "答案与操作项不匹配" });
  }
});
export type StoredActivity = z.infer<typeof storedActivitySchema>;

export function gradeActivity(stored: StoredActivity, input: ActivityAnswer): { answer: ActivityAnswer; correct: boolean; feedback: ActivityFeedback } {
  const answer = activityAnswerSchema.parse(input);
  if (!fits(stored.view, answer.selections)
    || (stored.view.kind !== "listen_dispatch" && (answer.replayCount !== undefined || answer.usedTranscript !== undefined))) {
    throw new AppError("INVALID_ACTIVITY_RESPONSE", 400, "所选内容与当前练习不匹配。");
  }
  const labels = stored.view.kind === "sentence_repair" ? new Map(stored.view.tiles.map(tile => [tile.id, tile.label])) : null;
  const matches = stored.answers.map(ids => ({
    ids,
    steps: ids.map((id, index) => labels ? labels.get(id) === labels.get(answer.selections[index]) : id === answer.selections[index]),
  }));
  const best = matches.reduce((current, next) =>
    next.steps.filter(Boolean).length > current.steps.filter(Boolean).length ? next : current);
  const groups = selectionGroups(stored.view, best.ids);
  return {
    answer, correct: best.steps.every(Boolean),
    feedback: {
      explanation: stored.explanation,
      correctSteps: best.steps,
      expectedLabels: best.ids.map((id, index) => groups[index].find(choice => choice.id === id)!.label),
      usedTranscript: answer.usedTranscript === true,
    },
  };
}
