import { NextResponse, type NextRequest } from "next/server";
import { accountForSite, inboxCodeFor, setAccountStatus, siteKey, type EmployerAccount } from "@/lib/apply-inbox";
import { whoForKey } from "@/lib/extension-fill";
import { allow } from "@/lib/rate-limit";

// POST /api/extension/account, called by the Rolearch browser extension (wd-account.js) while it makes or signs in to a
// member's account on an employer's site (Workday) in the member's own browser. Authorization: Bearer <extension key>.
//   { action: "account", url }            -> the login and a password for this site (made and kept encrypted the first
//                                            time), only if the member turned on employer accounts.
//   { action: "code", url, since }        -> a verification code or email-check link from the member's Apply Inbox.
//   { action: "status", url, status, note } -> record how it went (active, needs_you, failed).
// The extension runs in the member's real browser, so there is no robot check for Rolearch to get past; this only
// mints and stores the credentials and reads the code from the inbox Rolearch owns.

export const maxDuration = 30;
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: NextRequest) {
  const who = await whoForKey(request.headers.get("authorization"));
  if (!who) return json({ ok: false, message: "Connect the extension to your Rolearch account again on rolearch.com/agent." }, 401);
  const body = (await request.json().catch(() => null)) as { action?: unknown; url?: unknown; since?: unknown; status?: unknown; note?: unknown } | null;
  const url = typeof body?.url === "string" ? body.url.slice(0, 2000) : "";

  if (body?.action === "account") {
    if (!(await allow(who.userId, "cloud", who.db))) return json({ ok: false, message: "Too many at once. Try again a little later." }, 429);
    return json(await accountForSite(who.db, who.userId, url));
  }
  if (body?.action === "code") {
    let host = "";
    try {
      host = new URL(url).hostname;
    } catch {
      host = "";
    }
    return json(await inboxCodeFor(who.userId, host, typeof body.since === "string" ? body.since : ""));
  }
  if (body?.action === "status") {
    const ok: EmployerAccount["status"][] = ["creating", "verifying", "active", "needs_you", "failed"];
    const status = ok.includes(body.status as EmployerAccount["status"]) ? (body.status as EmployerAccount["status"]) : "needs_you";
    return json(await setAccountStatus(who.userId, siteKey(url), status, typeof body.note === "string" ? body.note : ""));
  }
  return json({ ok: false, message: "Unknown action." }, 400);
}
