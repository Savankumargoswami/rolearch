import type { NextRequest } from "next/server";
import { t, type MessageKey } from "@/i18n";
import {
  savePreferencesAs,
  setNewsletterAs,
  setNotifyPrefAs,
  setOpenToWorkAs,
  setOutcomeSharingAs,
  setProfileHiddenAs,
  unblockAs,
  type Done,
} from "@/lib/account-core";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { CATEGORIES } from "@/lib/categories";
import { blockedMembers, loadNotifyPrefs, messagingOn } from "@/lib/messaging";
import { EXPERIENCE, loadOpenToWork, loadPreferences, type Preferences, WORK_MODES } from "@/lib/preferences";
import { accountFor } from "@/lib/profile";

export const OPTIONS = preflight;

const TOKEN = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,200}\]$/;
const POINTS = ["stored", "private", "outcomes", "ai", "noTraining", "scores", "employers"] as const;
const KEYS = [
  "privacy.title", "privacy.lead", "privacy.exportTitle", "privacy.exportBody", "privacy.exportButton", "privacy.deleteTitle", "privacy.deleteBody",
  "privacy.deleteButton", "privacy.deleteConfirm", "privacy.deleteFinal", "privacy.cancel",
  "visibility.title", "visibility.lead", "visibility.p1", "visibility.p2", "visibility.on", "visibility.off",
  "outcomeShare.title", "outcomeShare.lead", "outcomeShare.p1", "outcomeShare.p2", "outcomeShare.p3", "outcomeShare.on", "outcomeShare.off",
  "notify.settingsTitle", "notify.emailMessages", "notify.pushSocial", "notify.blockedTitle", "notify.blockedNone", "notify.unblock",
  "newsletter.title", "newsletter.body", "newsletter.toggle", "newsletter.field", "newsletter.allFields", "newsletter.saved", "newsletter.off",
  "prefs.title", "prefs.lead", "prefs.roles", "prefs.rolesPh", "prefs.experience", "prefs.choose", "prefs.workMode", "prefs.locations", "prefs.locationsPh",
  "prefs.save", "prefs.saved", "prefs.openToWork", "prefs.openToWorkNote", "profile.commaHint",
  "jobAlerts.title", "jobAlerts.needRole",
] as const;

// GET /api/app/settings?token= — settings and privacy, job preferences, the weekly email and job alerts on this phone.
export async function GET(request: NextRequest) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  const token = request.nextUrl.searchParams.get("token") ?? "";
  const [viewer, prefs, openToWork, news, hiddenRow, outcomes, notify, blocked, alerts] = await Promise.all([
    accountFor(me.db, me.id, me.email),
    loadPreferences(me.db),
    loadOpenToWork(me.db, me.id),
    me.db.from("newsletter").select("subscribed, category").eq("user_id", me.id).maybeSingle(),
    me.db.from("profiles").select("hidden").eq("id", me.id).maybeSingle(),
    me.db.from("outcome_consent").select("share").eq("user_id", me.id).maybeSingle(),
    messagingOn ? loadNotifyPrefs(me.db) : null,
    messagingOn ? blockedMembers(me.db) : [],
    TOKEN.test(token) ? me.db.rpc("app_job_alerts", { p_token: token }) : null,
  ]);
  const role = prefs.targetRoles[0] ?? "";
  return json({
    email: viewer.email,
    seeker: viewer.accountType === "seeker",
    hidden: Boolean((hiddenRow.data as { hidden?: boolean } | null)?.hidden),
    outcomes: Boolean(outcomes.data?.share),
    notify,
    blocked,
    newsletter: { subscribed: news.data?.subscribed ?? false, category: news.data?.category ?? "all" },
    categories: CATEGORIES.filter((c) => c !== "other").map((c) => ({ id: c, label: t(`categories.${c}` as MessageKey) })),
    preferences: prefs,
    openToWork,
    experience: EXPERIENCE.map((x) => ({ id: x, label: t("prefs.years", { range: x }) })),
    workModes: WORK_MODES.map((m) => ({ id: m, label: t(`prefs.mode_${m}` as MessageKey) })),
    // null: this phone can't get alerts yet (no push token, e.g. the web preview or alerts not allowed).
    jobAlerts: alerts && !alerts.error ? { on: Boolean(alerts.data), body: role ? t("jobAlerts.body", { role }) : "" } : null,
    points: POINTS.map((p) => t(`privacy.p_${p}` as MessageKey)),
    text: Object.fromEntries(KEYS.map((k) => [k, t(k as MessageKey)])),
  });
}

type Patch = {
  hidden?: boolean;
  outcomes?: boolean;
  notify?: { key: "email_messages" | "push_social"; on: boolean };
  unblock?: string;
  newsletter?: { subscribed: boolean; category: string };
  preferences?: Preferences;
  openToWork?: boolean;
  jobAlerts?: { token: string; on: boolean };
};

// PATCH /api/app/settings — one change at a time, as each switch or form saves on the site.
export async function PATCH(request: NextRequest) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  const b = ((await request.json().catch(() => null)) ?? {}) as Patch;
  let r: Done = { ok: false, message: t("profile.errSave") };
  if (typeof b.hidden === "boolean") r = await setProfileHiddenAs(me.db, b.hidden);
  else if (typeof b.outcomes === "boolean") r = await setOutcomeSharingAs(me.db, me.id, b.outcomes);
  else if (b.notify) r = await setNotifyPrefAs(me.db, me.id, b.notify.key, Boolean(b.notify.on));
  else if (typeof b.unblock === "string") r = await unblockAs(me.db, me.id, b.unblock);
  else if (b.newsletter) r = await setNewsletterAs(me.db, me.id, Boolean(b.newsletter.subscribed), String(b.newsletter.category ?? "all"));
  else if (b.preferences) r = await savePreferencesAs(me.db, me.id, b.preferences);
  else if (typeof b.openToWork === "boolean") r = await setOpenToWorkAs(me.db, await accountFor(me.db, me.id, me.email), b.openToWork);
  else if (b.jobAlerts && TOKEN.test(String(b.jobAlerts.token))) {
    const { data, error } = await me.db.rpc("app_job_alerts", { p_token: b.jobAlerts.token, p_on: Boolean(b.jobAlerts.on) });
    r = error || data === null ? { ok: false, message: t("profile.errSave") } : { ok: true };
  }
  return json(r, r.ok ? 200 : 400);
}
