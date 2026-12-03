import { SCRIPT } from "@/lib/script";
import { allowed } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req) {
  if (!allowed(req)) return Response.json({ error: "forbidden" }, { status: 403 });
  return Response.json(SCRIPT, { headers: { "Cache-Control": "no-store" } });
}
