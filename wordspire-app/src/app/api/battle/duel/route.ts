import { requireChildSession } from "@/lib/auth/session";
import { createDuel, listPublicDuels } from "@/lib/battle/duel";
import { duelCreateSchema } from "@/lib/battle/duel-contract";
import { readJson, route } from "@/lib/http/route";

export const runtime = "nodejs";
export const GET = route(async request => {
  const { childProfileId } = await requireChildSession(request);
  return Response.json({ rooms: await listPublicDuels(childProfileId) });
});
export const POST = route(async request => {
  const { childProfileId } = await requireChildSession(request);
  const { stageId, isPublic } = await readJson(request, duelCreateSchema);
  return Response.json(await createDuel(childProfileId, stageId, isPublic), { status: 201 });
});
