import { z } from "zod";
import { activityAnswerSchema } from "@/lib/learning/activity-contract";
export const idSchema = z.string().min(1).max(21);
export const learningModeSchema = z.enum(["learn", "review"]);
export const startSchema = z.object({ stageId: idSchema, mode: learningModeSchema.optional() });
export const attemptFields = z.object({ questionId: idSchema, latencyMs: z.number().int().min(0).max(120000) });
export const learningOptionSchema = z.string().min(1).max(128);
const idempotencyKey = z.string().min(8).max(160);
export const attemptSchema = z.union([
  attemptFields.extend({ optionId: learningOptionSchema, idempotencyKey }).strict(),
  attemptFields.extend({ activityAnswer: activityAnswerSchema, idempotencyKey }).strict(),
]);
export const roundSchema = z.object({ battleId: idSchema, questionId: idSchema, optionId: z.string().min(1).max(128),
  latencyMs: z.number().int().min(0).max(120000), roundIndex: z.number().int().min(1).max(3) });
export const battleSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create-ai"), stageId: idSchema, childAccuracy: z.number().min(0).max(1).optional() }),
  z.object({ action: z.literal("accept-parent"), battleId: idSchema }),
  roundSchema.extend({ action: z.literal("submit-round") }),
  z.object({ action: z.literal("resolve"), battleId: idSchema }),
]);
export const unlockSchema = z.object({ itemKey: z.string().min(1).max(64) });
export const notifySchema = z.object({ ids: z.array(idSchema).max(100) });
export const bindingSchema = z.object({ code: z.string().regex(/^[A-Z0-9]{8}$/) });
export const changeBindingSchema = z.object({ action: z.enum(["confirm", "revoke"]) });
