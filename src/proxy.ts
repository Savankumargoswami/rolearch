import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { sessionCookieOptions } from "@/lib/supabase/cookie-options";
import { dataKey } from "@/lib/supabase/data-key";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/rest\/v1\/?$/, "").replace(/\/$/, "");
const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

// The job search list and applying are for members; single job pages (/jobs/{id}) are public for search engines.
const MEMBERS_ONLY = /^\/jobs(\/?$|\/[^/]+\/apply)/;

const JOB_PAGE = /^\/jobs\/([\w.-]{1,160})\/?$/;

/** True only when the database answered that this job isn't open. A slow or failed lookup never counts as gone. */
async function jobGone(id: string): Promise<boolean> {
  if (!url || !dataKey) return false;
  try {
    const res = await fetch(`${url}/rest/v1/jobs?select=id&id=eq.${encodeURIComponent(id)}&status=eq.open&limit=1`, {
      headers: { apikey: dataKey },
      cache: "no-store",
      signal: AbortSignal.timeout(2000),
    });
    return res.ok && ((await res.json()) as unknown[]).length === 0;
  } catch {
    return false;
  }
}

/** Keeps Supabase sign-in sessions fresh: refreshes the access token and writes the new cookies. */
export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });
  const hasSession = request.cookies.getAll().some((c) => c.name.startsWith("sb-"));
  // Send visitors to sign up, then back to what they asked for.
  if (!hasSession && MEMBERS_ONLY.test(request.nextUrl.pathname)) {
    const to = new URL("/signup", request.url);
    to.searchParams.set("next", request.nextUrl.pathname + request.nextUrl.search);
    return NextResponse.redirect(to);
  }
  // A closed or unknown job answers a real 404, so search engines drop it. Job pages aren't stored (see jobs/[id]), and
  // an unstored page has already begun its 200 answer by the time it could look, so the check is here. Moving between
  // pages inside the site (rsc requests) is left to the page, which shows the same "not found".
  const job = JOB_PAGE.exec(request.nextUrl.pathname)?.[1];
  if (job && !request.headers.has("rsc") && (request.method === "GET" || request.method === "HEAD") && (await jobGone(job))) {
    return NextResponse.rewrite(new URL("/closed-job", request.url), { status: 404 });
  }
  // Nothing to refresh for visitors who never signed in.
  if (!url || !key || !hasSession) return response;

  const supabase = createServerClient(url, key, {
    cookieOptions: sessionCookieOptions,
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list) => {
        for (const { name, value } of list) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of list) response.cookies.set(name, value, options);
      },
    },
  });
  // Validates the session with Supabase and refreshes it if it's about to expire.
  await supabase.auth.getUser();
  return response;
}

export const config = {
  // Skip static files, images and metadata routes.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|apple-icon.png|opengraph-image|brand/|logo/|pwa-|robots.txt|sitemap.xml|sitemaps/|manifest.webmanifest).*)"],
};
