import { z } from "zod";
import { requireChildSession } from "@/lib/auth/session";
import { joinDuel, operateDuel } from "@/lib/battle/duel";
import { duelInviteCodeSchema, duelMatchSchema } from "@/lib/battle/duel-contract";
import { idSchema } from "@/lib/http/contracts";
import { route } from "@/lib/http/route";

export const runtime = "nodejs";
const operations = z.enum(["join", "join-public", "ready", "start", "presence", "leave", "rematch"]);
export const POST = route(async (request, context) => {
  const { childProfileId } = await requireChildSession(request);
  const params = await context.params;
  const kind = operations.parse(params.operation);
  if (kind === "join") {
    return Response.json(await joinDuel(duelInviteCodeSchema.parse(params.id), childProfileId));
  }
  const id = idSchema.parse(params.id);
  if (kind === "join-public") return Response.json(await joinDuel(id, childProfileId, true));
  if (kind === "rematch") {
    const matchNumber = duelMatchSchema.parse(new URL(request.url).searchParams.get("match"));
    return Response.json(await operateDuel(id, childProfileId, { kind, matchNumber }));
  }
  return Response.json(await operateDuel(id, childProfileId, { kind }));
});
