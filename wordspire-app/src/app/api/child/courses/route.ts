import { requireChildSession } from "@/lib/auth/session";
import { listChildCourses } from "@/lib/child/server";
import { route } from "@/lib/http/route";

export const runtime = "nodejs";
export const GET = route(async request => {
  const { childProfileId } = await requireChildSession(request);
  return Response.json({ courses: await listChildCourses(childProfileId) });
});
