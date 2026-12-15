import type { NextRequest } from "next/server";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { signShare } from "@/lib/share-card";

export const OPTIONS = preflight;

// POST /api/app/share {before, after, title} -> {url}: a share link for an ATS score, the same signed /s/ card the
// website makes. Nothing about the member is in it, only the scores and the job title.
export async function POST(request: NextRequest) {
  const auth = await appAuth(request);
  if (!auth) return unauthorized();
  const b = (await request.json().catch(() => ({}))) as { before?: number | null; after?: number; title?: string };
  const n = (v: unknown) => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
  const title = String(b.title ?? "").trim().slice(0, 80);
  if (typeof b.after !== "number" || !title) return json({ error: "bad_request" }, 400);
  const code = signShare({ before: typeof b.before === "number" ? n(b.before) : null, after: n(b.after), title });
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "www.rolearch.com";
  const proto = request.headers.get("x-forwarded-proto") ?? (host.startsWith("localhost") || /^\d/.test(host) ? "http" : "https");
  return json({ url: `${proto}://${host}/s/${code}` });
}
