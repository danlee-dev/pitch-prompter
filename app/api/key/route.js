import { allowed } from "@/lib/auth";

export const dynamic = "force-dynamic";

// A short-lived, single-use Soniox key for one real-time session. The real key stays in the server env.
export async function POST(req) {
  if (!allowed(req)) return Response.json({ error: "forbidden" }, { status: 403 });
  const key = process.env.SONIOX_API_KEY;
  if (!key) return Response.json({ error: "no key" }, { status: 500 });
  const res = await fetch("https://api.soniox.com/v1/auth/temporary-api-key", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      usage_type: "transcribe_websocket",
      expires_in_seconds: 120,
      single_use: true,
      max_session_duration_seconds: 1800,
      client_reference_id: "pitch-prompter",
    }),
  });
  if (!res.ok) return Response.json({ error: `soniox ${res.status}` }, { status: 502 });
  const json = await res.json();
  return Response.json({ apiKey: json.api_key }, { headers: { "Cache-Control": "no-store" } });
}
