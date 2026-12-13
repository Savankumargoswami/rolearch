// The phone app's employer routes (/api/app/hire/*): the signed-in company behind the bearer token, and the labels
// the app shows, resolved here so the app uses the website's wording.
import "server-only";
import { t, type MessageKey } from "@/i18n";
import { appAuth, json } from "@/lib/app-api";
import { accountFor, type AccountProfile } from "@/lib/profile";

export type Company = { id: string; db: NonNullable<Awaited<ReturnType<typeof appAuth>>>["db"]; viewer: AccountProfile };

/** The company behind the request, "signed_out" without a valid token, or "not_company" for a job seeker. */
export async function appCompany(request: Request): Promise<Company | "signed_out" | "not_company"> {
  const me = await appAuth(request);
  if (!me) return "signed_out";
  const viewer = await accountFor(me.db, me.id, me.email);
  return viewer.accountType === "company" ? { id: me.id, db: me.db, viewer } : "not_company";
}

export const stageLabel = (s: string) => t(`hire.st_${s}` as MessageKey);
export const text = (keys: string[]) => Object.fromEntries(keys.map((k) => [k, t(k as MessageKey)]));
export const whenText = (iso: string) => new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));

/** A job seeker opening the hiring screens gets the website's "Hiring is for company accounts" message. */
export const notCompany = () => json({ error: "not_company", title: t("hire.notCompanyTitle"), body: t("hire.notCompanyBody") }, 403);
