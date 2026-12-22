# Rolearch: Job Fit Check & Apply (Chrome / Edge extension)

Click the Rolearch button on any job posting (LinkedIn, Indeed, Glassdoor, Greenhouse, Lever, Workday, Ashby or a
company careers page). The popup reads that one posting and opens it in the free job-fit check at rolearch.com/ats,
already filled in, where the member runs the check against their resume and can save the job to their tracker.

**Fill this application** (job agent, step 4): on an employer's application form it fills the whole form. The member
checks everything, then clicks "Approve & submit" in the box on the page (or presses Submit themselves). Only on that
click, and only if no required question is empty, no CAPTCHA or sign-in shows and the page shows no error, fill.js
presses the employer's own final button once. It never submits without that click, never signs in, never touches passwords or
CAPTCHAs, and leaves signatures, terms and consent boxes to the member. Two agent settings (stored in
agent_profiles.answers): "Press Next for me" (on by default) presses Next / Continue once every required question on a
page is answered, stopping at the last page (Submit), at sign-in or CAPTCHA, at blue questions, when Next doesn't move
on, or after 15 pages; "Tick 'I confirm this is true' boxes" (off by default) ticks only attestation boxes.
For a job the agent prepared, after the application is submitted, fill.js watches for the employer's "Thanks for
applying" text (or the page moving on within 20 seconds, with no error showing) and tells Rolearch (background.js,
action "sent" with seen: true). The job is then marked applied in the tracker with a follow-up date a week later
(lib/agent-followups.ts, db/072; the daily /api/cron/agent-followups reminds the member with a drafted note).
- Connect once on rolearch.com/agent ("Connect the extension"): the page hands `bridge.js` a key for the account
  (db/070 keeps only its hash). The popup sends it to `/api/extension/fill` (src/app/api/extension/fill/route.ts),
  which returns the fixed answers and files, matching the page to a job the agent prepared (or the member picks it).
- `fill.js`: injected on click (`activeTab`) into the page and any frame the member allowed. Fixed rules first (name,
  contact, links, work authorization, sponsorship, resume and cover letter files), then every other question (text,
  number, date, drop-downs, radio and check-box groups, custom drop-downs it opens to read) goes to Rolearch through
  `background.js` (action "answer", src/lib/extension-answers.ts), which answers as the member from their resume,
  their saved answers (db/071) and the job; what it can't answer truthfully stays empty and is marked blue. A watcher
  fills new questions as they appear (the next step of a multi-page form), with a small status box on the page.
- A form shown in a frame from another site: the popup asks for that one site (`optional_host_permissions`).
- `host_permissions` is only `https://www.rolearch.com/*`, for the API calls.

How the fit check works:
- `extract.js`: reads the title, company, link and description of the posting on the current tab. It checks
  schema.org JobPosting data first, then known job-site layouts, then the text the member selected, then the
  page's main text. It runs only on click (`activeTab`), so the extension asks for no "read all sites" permission.
- `popup.js`: shows what was found and opens rolearch.com/ats.
- `bridge.js`: runs only on rolearch.com/ats. It passes the posting to the page with `postMessage`; the page
  (`src/app/ats/free-check.tsx`) accepts it only from the same window and origin.

## Try it locally
1. In Chrome, open `chrome://extensions` and turn on Developer mode.
2. Click "Load unpacked" and choose this `extension` folder.
3. Open a job posting and click the Rolearch icon in the toolbar.
4. To try filling: connect on rolearch.com/agent, open an application form, click the icon, then Fill this application.

## Publish
1. Zip the folder's contents (manifest.json at the zip's root):
   `Compress-Archive -Path extension\* -DestinationPath rolearch-extension.zip -Force`
2. Chrome Web Store developer dashboard (one-time $5 registration): upload the zip and fill in the listing from
   `store-listing.md`. Edge: Microsoft Partner Center, Edge add-ons, same zip, free.
