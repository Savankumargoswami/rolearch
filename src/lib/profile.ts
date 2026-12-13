import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { createClient } from "./supabase/server";
import { withDefaults, type ProfileData } from "./profile-schema";

export type AccountProfile = {
  id: string;
  email: string;
  accountType: "seeker" | "company";
  companyName: string;
  website: string;
  companyDomainMatches: boolean;
  avatarUrl: string;
  profile: ProfileData;
};

const COLUMNS = "id, account_type, full_name, company_name, website, company_domain_matches, headline, location, status, links, resume, avatar_url";

function toAccount(id: string, email: string, data: Record<string, unknown> | null): AccountProfile {
  const d = data ?? {};
  const str = (k: string) => (typeof d[k] === "string" ? (d[k] as string) : "");
  return {
    id,
    email,
    accountType: d.account_type === "company" ? "company" : "seeker",
    companyName: str("company_name"),
    website: str("website"),
    companyDomainMatches: Boolean(d.company_domain_matches),
    avatarUrl: str("avatar_url"),
    profile: withDefaults({
      full_name: str("full_name"),
      headline: str("headline"),
      location: str("location"),
      status: d.status === "student" ? "student" : "professional",
      links: Array.isArray(d.links) ? d.links : [],
      resume: d.resume && typeof d.resume === "object" ? (d.resume as ProfileData["resume"]) : undefined,
    }),
  };
}

/** The signed-in person's profile; sends visitors who aren't signed in to /signin, then back to `next`. */
export async function loadAccount(next = "/account"): Promise<AccountProfile> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(next)}`);
  const { data } = await supabase.from("profiles").select(COLUMNS).eq("id", user.id).single();
  return toAccount(user.id, user.email ?? "", data);
}

/** Another member's profile (row-level security shows profiles to signed-in members only). */
export async function loadProfile(id: string): Promise<AccountProfile | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const supabase = await createClient();
  const { data } = await supabase.from("profiles").select(COLUMNS).eq("id", id).maybeSingle();
  if (!data) return null;
  // A hidden profile (db/047) only opens for a company the member applied to.
  if (await isProfileHidden(id)) {
    const { data: applied } = await supabase.rpc("company_can_view_skills", { p_user: id });
    if (applied !== true) return null;
  }
  return toAccount(id, "", data);
}

/** Whether a member chose "Hide my profile". False when the column doesn't exist yet (before db/047 runs). */
export async function isProfileHidden(id: string): Promise<boolean> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("profiles").select("hidden").eq("id", id).maybeSingle();
  return !error && Boolean((data as { hidden?: boolean } | null)?.hidden);
}

/** A member's own profile read with a client that acts as them (the phone app's token client). */
export async function accountFor(db: Awaited<ReturnType<typeof createClient>>, id: string, email: string): Promise<AccountProfile> {
  const { data } = await db.from("profiles").select(COLUMNS).eq("id", id).single();
  return toAccount(id, email, data);
}

/** The signed-in member's profile, or null for visitors. Cached per request so page sections can share it. */
export const loadViewer = cache(async (): Promise<AccountProfile | null> => {
  const store = await cookies();
  if (!store.getAll().some((c) => c.name.startsWith("sb-"))) return null;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data } = await supabase.from("profiles").select(COLUMNS).eq("id", user.id).single();
  return toAccount(user.id, user.email ?? "", data);
});
