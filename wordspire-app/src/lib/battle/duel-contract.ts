import { z } from "zod";
import type { QuestionDTO } from "@/types";
import { idSchema } from "@/lib/http/contracts";

export const DUEL_ROUNDS = 10;
export const DUEL_ROUND_MS = 10_000;
export const duelInviteCodeSchema = z.string().regex(/^[0-9]{4}$/);
export const duelCreateSchema = z.strictObject({ stageId: idSchema });
export const duelAnswerSchema = z.strictObject({
  roundIndex: z.number().int().min(1).max(DUEL_ROUNDS),
  optionId: z.string().min(1).max(128),
});

export type DuelPlayer = { nickname: string; avatarUrl: string | null; ready: boolean };

export type DuelState = {
  id: string;
  inviteCode: string | null;
  isHost: boolean;
  host: DuelPlayer;
  guest: DuelPlayer | null;
  status: "waiting" | "playing" | "finished" | "closed";
  endedReason: string | null;
  roundIndex: number;
  answered: boolean;
  question: QuestionDTO | null;
  remainingMs: number;
  score: number;
  opponentScore: number;
  result: "win" | "loss" | "draw" | null;
};
