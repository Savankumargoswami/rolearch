import type { NextRequest } from "next/server";
import { t } from "@/i18n";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";

export const OPTIONS = preflight;

// DELETE /api/app/applications/{id} — withdraw an application sent through Rolearch.
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  const id = (await params).id;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ ok: false, message: t("apply.errSave") }, 400);
  const { error } = await me.db.rpc("withdraw_application", { p_app: id });
  if (error) return json({ ok: false, message: t("apply.errSave") }, 400);
  return json({ ok: true });
}
