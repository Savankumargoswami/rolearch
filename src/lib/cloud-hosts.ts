// Employer application forms Rolearch's server can fill without an account (cloud apply, lib/cloud-apply.ts):
// Greenhouse, Lever, Ashby, Hireology and Apploi, or an employer's own page with a Greenhouse form in it (?gh_jid=).
// Forms behind a sign-in, a code sent to the member's phone or email, or a robot check stay with the browser extension
// (the worker also checks each form and hands those back as "needs you"). Shared by the server and the /agent page.
// Keep in step with HOSTS in worker/rolearch_worker/cloud_apply.py.
const CLOUD_HOSTS = /(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|hireology\.com|apploi\.com)$/i;

export function cloudReady(applyUrl: string) {
  try {
    const u = new URL(applyUrl);
    return u.protocol === "https:" && (CLOUD_HOSTS.test(u.hostname) || u.searchParams.has("gh_jid"));
  } catch {
    return false;
  }
}

/** A Workday application: the member sends it with the browser extension while signed in there (autopilot prepares it). */
export function isWorkday(applyUrl: string) {
  try {
    return /(^|\.)(myworkdayjobs\.com|myworkdaysite\.com|workday\.com)$/i.test(new URL(applyUrl).hostname);
  } catch {
    return false;
  }
}

// Applications the extension can't fill: chat-style ones that confirm by text message (Paradox and the restaurant chains
// that use it), and marketplaces where you message a family rather than fill a form.
const NO_FORM = /(^|\.)(paradox\.ai|jobs\.tacobell\.com|jobs\.pizzahut\.com|jobs\.kfc\.com|jobs\.chipotle\.com|careers\.compass-usa\.com|care\.com)$/i;

// Sites Rolearch's server doesn't apply on: job boards with their own sign-in (their rules don't allow it) and ones
// that turn automated browsers away. Keep in step with NEVER in worker/rolearch_worker/guided.py.
const NOT_SERVER = /(^|\.)(linkedin\.com|indeed\.com|glassdoor\.com|ziprecruiter\.com|smartrecruiters\.com)$/i;

/** Whether Rolearch's server can try this application. `accounts`: the member lets Auto Apply make employer accounts and
 *  save drafts on employers' sites, which every site but the simple forms (cloudReady) needs. Where the site asks for a
 *  robot check or turns the server away, the application comes back to the member. */
export function serverReady(applyUrl: string, accounts: boolean) {
  if (cloudReady(applyUrl)) return true;
  if (!accounts) return false;
  try {
    return (isWorkday(applyUrl) || extensionReady(applyUrl)) && !NOT_SERVER.test(new URL(applyUrl).hostname);
  } catch {
    return false;
  }
}

/** A web application form the member finishes with the browser extension (signed in there, if the site asks): Workday,
 *  Oracle, iCIMS, company sites and the rest. Autopilot prepares these too, when the member allows it. */
export function extensionReady(applyUrl: string) {
  try {
    const u = new URL(applyUrl);
    return (u.protocol === "https:" || u.protocol === "http:") && !cloudReady(applyUrl) && !NO_FORM.test(u.hostname);
  } catch {
    return false;
  }
}

/** The notes on approved jobs being prepared. The member can close the page: the background finishes what it left. */
export const WAITING_NOTE = "Waiting to be prepared. You can close this page.";
export const WORKING_NOTE = "Being prepared now. You can close this page.";
