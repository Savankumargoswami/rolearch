import type { NextRequest } from "next/server";
import { deleteAccountAs, exportDataAs } from "@/lib/account-core";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { accountFor } from "@/lib/profile";

export const OPTIONS = preflight;

// GET /api/app/account — "Download my data": everything Rolearch keeps about the member, as JSON.
export async function GET(request: NextRequest) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  return json(await exportDataAs(me.db, await accountFor(me.db, me.id, me.email)));
}

// DELETE /api/app/account {confirmEmail} — deletes the account and everything tied to it, once the email matches.
export async function DELETE(request: NextRequest) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  const b = (await request.json().catch(() => null)) as { confirmEmail?: string } | null;
  const r = await deleteAccountAs(me.db, await accountFor(me.db, me.id, me.email), String(b?.confirmEmail ?? ""));
  return json(r, r.ok ? 200 : 400);
}
