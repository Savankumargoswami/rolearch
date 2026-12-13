// The Rolearch phone app (Expo) signs in with Supabase and sends its access token as "Authorization: Bearer ...".
// Job data is server-only (db/037), so the app reads it through these routes, which check the token first.
import "server-only";
import { createClient as createSupabase } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { type createClient, supabaseKey, supabaseUrl } from "./supabase/server";

/** The signed-in member behind the request's bearer token, or null. */
export async function appUser(request: Request): Promise<{ id: string } | null> {
  const auth = await appAuth(request);
  return auth && { id: auth.id };
}

/**
 * The signed-in member plus a Supabase client that acts as them (their token, so row-level security applies exactly
 * as on the website). Typed like the website's cookie client so the same helpers (listPosts, loadBadges...) take it.
 */
export async function appAuth(request: Request): Promise<{ id: string; email: string; db: Db } | null> {
  const token = /^Bearer (\S{20,4000})$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token || !supabaseUrl || !supabaseKey) return null;
  const db = createSupabase(supabaseUrl, supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  // setSession checks the token with Supabase and keeps it in memory, so helpers that call auth.getUser() work too.
  const { data, error } = await db.auth.setSession({ access_token: token, refresh_token: "app" });
  return error || !data.user ? null : { id: data.user.id, email: data.user.email ?? "", db: db as unknown as Db };
}

type Db = Awaited<ReturnType<typeof createClient>>;

// Phones don't need CORS. Only the app's browser preview during development (Expo web on localhost:8081) does.
const DEV_ORIGIN = process.env.NODE_ENV === "production" ? "" : "http://localhost:8081";
const cors = (): Record<string, string> =>
  DEV_ORIGIN ? { "Access-Control-Allow-Origin": DEV_ORIGIN, "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS", "Access-Control-Allow-Headers": "Authorization, Content-Type", Vary: "Origin" } : {};

export const unauthorized = () => NextResponse.json({ error: "signed_out" }, { status: 401, headers: { "Cache-Control": "no-store", ...cors() } });
export const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store", ...cors() } });
export const preflight = () => new NextResponse(null, { status: 204, headers: cors() });
