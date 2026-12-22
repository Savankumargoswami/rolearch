# Chrome Web Store listing

**Name:** Rolearch: Job Fit Check & Apply

**Summary (132 characters max):**
See how your resume fits a job, then fill the whole application with your Rolearch resume, cover letter and answers.

**Category:** Productivity (or Tools)

**Description:**
Looking at a job and not sure you're qualified? Click the Rolearch button.

Rolearch reads the posting you're on and opens it in our free job-fit check, already filled in. Add your resume (or use your Rolearch profile) and see:
- Your match for this job, requirement by requirement, with the evidence from your resume
- The skills and keywords you're missing
- What to fix, and a tailored resume tied to your real experience. Nothing is invented.

Save any job to your Rolearch tracker so every application is in one place.

Applying? With Rolearch Auto Apply, connect the extension once on rolearch.com/agent. On an application form, click "Fill this application": it fills the whole form. Your details, the resume tailored for that job and the cover letter go in, and every other question gets answered from your resume and the answers you saved: written answers, years of experience, drop-downs, multi-page forms, and forms shown inside a company's careers page (you allow that site once). If you turn it on, it presses Next for you and stops at the last page; you check everything, then click Approve & submit (or press Submit yourself). It never submits without your click, never signs in, and leaves passwords, CAPTCHAs, signatures and terms to you. When the employer confirms your application, it shows up as applied in your Rolearch tracker, and your agent reminds you to follow up a week later. Anything it can't answer truthfully is marked for you.

Works on most job sites and company careers pages. If a page is unusual, select the job description with your mouse and click the button again.

Private by design: the extension reads a page only when you click it, and only the tab you're on. It never reads your browsing history or other tabs. When you fill a form, your details go only into that form; the page's address and the form's questions are sent to Rolearch to find the matching job and answer them.

Free for job seekers.

**Single purpose (for review):**
Help job seekers apply with Rolearch: check their fit for the job posting on the current tab, and fill that job's application form with their Rolearch resume, cover letter and answers (it submits only when the user clicks Approve & submit).

**Permission justifications:**
- activeTab: read the job posting on the tab the user is on, only when they click the extension.
- host permission https://www.rolearch.com/*: fetch the member's resume, cover letter and answers from their Rolearch account to fill the form.
- scripting: run the reader (or the form filler) on that tab after the click.
- optional host permission https://*/* (asked for one site at a time, only when the user presses "Allow on <site>"): fill an application form that a careers page shows inside a frame from the employer's application site.
- background service worker: asks Rolearch for answers to the form's questions with the member's key, so the key never enters the employer's page.
- storage: hold the posting for a few seconds while rolearch.com opens, then delete it; keep the key that connects the extension to the member's Rolearch account (removed on Disconnect).
- Content script on rolearch.com/ats and rolearch.com/agent: hands the posting to the Rolearch page, and receives the connection key when the member presses Connect there.

**Data use (privacy form):** collects "Website content" (the job posting the user chose, and the questions of an application form the user fills, and that the employer confirmed an application the user sent, so it shows as applied in their Rolearch tracker) only to provide the feature; not sold, not used for ads or credit. Privacy policy: https://www.rolearch.com/privacy

**Screenshots needed (1280x800):** the popup on a job posting; the filled-in check on rolearch.com/ats; a job-fit result.

**Store rule (Nov 9 2026 rejection, 'Yellow Argon'):** don't list other sites' names (LinkedIn, Indeed, ...) in the description, summary or images; it counts as keyword spam.
