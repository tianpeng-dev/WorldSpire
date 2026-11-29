import { z } from "zod";

export const ACTIVITY_KINDS = ["listen_dispatch", "dialogue_partner", "sentence_repair", "storybook_clues"] as const;
export type ActivityKind = typeof ACTIVITY_KINDS[number];

const choiceId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/);
const prompt = z.string().trim().min(1).max(440);
const choice = z.strictObject({ id: choiceId, label: prompt, visual: z.string().max(16).optional() });
const choices = (minimum: number, maximum: number) =>
  z.array(choice).min(minimum).max(maximum).refine(items => new Set(items.map(item => item.id)).size === items.length, "操作项 ID 必须唯一");

export const publicActivitySchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("listen_dispatch"), audioText: prompt, choices: choices(2, 8), count: z.int().min(1).max(4) }),
  z.strictObject({ kind: z.literal("dialogue_partner"), line: prompt, choices: choices(2, 6),
    branches: z.record(choiceId, z.strictObject({ line: prompt, choices: choices(2, 6) })) }),
  z.strictObject({ kind: z.literal("sentence_repair"), scene: prompt, tiles: choices(2, 16) }),
  z.strictObject({ kind: z.literal("storybook_clues"), frames: choices(3, 5), prompt, choices: choices(2, 6) }),
]);

export const activityAnswerSchema = z.strictObject({
  selections: z.array(choiceId).min(1).max(16),
  replayCount: z.int().min(0).max(100).optional(),
  usedTranscript: z.boolean().optional(),
});
export type ActivityAnswer = z.infer<typeof activityAnswerSchema>;
export type PublicActivity = z.infer<typeof publicActivitySchema>;

export interface ActivityFeedback {
  explanation: string;
  correctSteps: boolean[];
  expectedLabels: string[];
  usedTranscript: boolean;
}
