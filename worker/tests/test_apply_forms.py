"""Auto Apply on employer forms of many shapes, in a real browser, with the answers given here (no AI, no website, no
database, nothing sent anywhere). Needs playwright and its Chromium; skipped without them. The whole journey, with AI
and staging, is tests/practice/run.py."""

import os
import sys
import unittest

os.environ.setdefault("WORKDAY_TEST_HOSTS", "127.0.0.1")
try:
    from playwright.sync_api import sync_playwright

    from rolearch_worker import cloud_apply as ca
    from rolearch_worker import employer_accounts as wd
    from rolearch_worker import engine, guided
except ImportError as e:  # the job worker's own setup has no browser
    raise unittest.SkipTest(f"no browser packages: {e}")

if sys.platform == "win32":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ANSWERS = {"sponsor": "No", "authorized": "Yes", "legally work": "Yes", "sql": "6", "why": "I build reports in SQL.", "hear about": "Company website", "state": "Texas", "shift": "Mornings", "tools": ["Excel", "Tableau"]}


FIELDS = {"firstName": "Maya", "lastName": "Patel", "fullName": "Maya Patel", "email": "maya@example.com", "phone": "555-0100", "linkedin": "", "website": "", "location": "Austin, TX", "street": "", "postalCode": "", "startDate": "Two weeks", "coverLetter": "", "workAuth": "yes", "sponsorship": "no"}


class FakeApi:
    """Answers as Rolearch would, for the questions above; anything else is left for the member."""

    def __init__(self) -> None:
        self.asked: list[str] = []

    def call(self, action: str, **body):
        out = []
        for q in body.get("questions") or []:
            self.asked.append(q["label"])
            v = next((a for k, a in ANSWERS.items() if k in q["label"].lower()), None)
            if isinstance(v, list):
                out.append({"id": q["id"], "value": "", "values": [x for x in v if x in q.get("options", [])]})
            elif v is not None:
                out.append({"id": q["id"], "value": v, "values": []})
        return {"ok": True, "answers": out}


# Each form: what's in it, and what must be in the boxes after filling. None: must stay empty, for the member.
YN = "<option value=''>Pick one</option><option>Yes</option><option>No</option>"
FORMS: list[tuple[str, str, dict]] = [
    ("select", f"<label for=a>Will you need sponsorship? *</label><select id=a required>{YN}</select>", {"#a": "No"}),
    ("select, no visible label", f"<select id=a aria-label='Are you authorized to work in the US?' required>{YN}</select>", {"#a": "Yes"}),
    ("select with a long list", "<label for=a>State *</label><select id=a required><option value=''></option>" + "".join(f"<option>{s}</option>" for s in ("Alabama", "Kansas", "Arkansas", "Texas", "Utah")) + "</select>", {"#a": "Texas"}),
    ("radio in a fieldset", "<fieldset><legend>Are you legally able to work? Can you legally work here? *</legend><label><input type=radio name=r value=y id=y required>Yes</label><label><input type=radio name=r value=n id=n>No</label></fieldset>", {"#y": True, "#n": False}),
    ("text box", "<label for=a>Years working with SQL *</label><input id=a required>", {"#a": "6"}),
    ("number box", "<label for=a>Years working with SQL *</label><input id=a type=number required>", {"#a": "6"}),
    ("long answer", "<label for=a>Why do you want this job? *</label><textarea id=a required></textarea>", {"#a": "I build reports in SQL."}),
    ("label around the box", "<label>Years working with SQL * <input id=a required></label>", {"#a": "6"}),
    ("tick all that apply", "<fieldset><legend>Which tools do you use? *</legend>" + "".join(f"<label><input type=checkbox name=t id={t.lower()} value={t}>{t}</label>" for t in ("Excel", "Tableau", "SAS")) + "</fieldset>", {"#excel": True, "#tableau": True, "#sas": False}),
    ("shown later", f"<label for=a>Will you need sponsorship? *</label><select id=a required onchange=\"w.hidden=false\">{YN}</select><div id=w hidden><label for=b>Years working with SQL *</label><input id=b required></div>", {"#a": "No"}),
    ("nobody knows the answer", "<label for=a>What is your partner badge number? *</label><input id=a required>", {"#a": ""}),
    ("choice that isn't in the list", "<label for=a>Which shift suits you? *</label><select id=a required><option value=''></option><option>Nights</option><option>Weekends</option></select>", {"#a": ""}),
    ("name and email", "<label for=a>First name *</label><input id=a required><label for=b>Family name *</label><input id=b required><label for=c>Email *</label><input id=c type=email required>", {"#a": "Maya", "#b": "Patel", "#c": "maya@example.com"}),
    ("when you can start", "<label for=a>When are you available to start? *</label><input id=a required>", {"#a": "Two weeks"}),
    ("start date of a past job isn't when you can start", "<h3>Work Experience</h3><label for=a>Start date *</label><input id=a type=month required>", {"#a": ""}),
    ("password is never typed here", "<label for=a>Password *</label><input id=a type=password required>", {"#a": ""}),
    ("agreement", "<label><input type=checkbox id=a required> I agree to a background check and consent to the Privacy Policy *</label>", {"#a": False}),
]
FRAME = '<iframe src="about:blank#{}" title="{}" width=300 height=70></iframe>'
CAPTCHAS = [
    ("corner badge", False, '<div class="grecaptcha-badge" style="position:fixed;right:-186px;bottom:14px;width:256px;height:60px">' + FRAME.format("recaptcha/enterprise/anchor?size=invisible", "reCAPTCHA") + "</div>"),
    ("hidden puzzle", False, '<div style="visibility:hidden;position:absolute;top:-10000px">' + FRAME.format("recaptcha/api2/bframe", "recaptcha challenge") + "</div>"),
    ("invisible hCaptcha", False, '<div class="h-captcha" data-size="invisible" style="height:80px">' + FRAME.format("hcaptcha.html#frame=checkbox-invisible", "hCaptcha") + "</div>"),
    ("puzzle showing", True, "<div>" + FRAME.format("recaptcha/api2/bframe", "recaptcha challenge") + "</div>"),
    ("tick box", True, '<div class="g-recaptcha">' + FRAME.format("recaptcha/api2/anchor?size=normal", "reCAPTCHA") + "</div>"),
    ("hCaptcha box", True, '<div class="h-captcha">' + FRAME.format("hcaptcha.html#frame=checkbox", "") + "</div>"),
    ("Turnstile", True, '<div class="cf-turnstile">' + FRAME.format("turnstile/x", "") + "</div>"),
    ("below the fold", True, '<div style="height:3000px"></div><div class="g-recaptcha">' + FRAME.format("recaptcha/api2/anchor?size=normal", "") + "</div>"),
]
AFTER_SUBMIT = [
    ("thanks", "Thank you for applying. We have received your application.", "sent"),
    ("emailed code", "A verification code was sent to you. To submit your application, enter the 8-character code to confirm you’re a human.", "human"),
]


class ApplyForms(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.pw = sync_playwright().start()
        try:
            cls.browser = cls.pw.chromium.launch()
        except Exception as e:  # noqa: BLE001
            cls.pw.stop()
            raise unittest.SkipTest(f"no Chromium: {str(e)[:80]}")
        with open(ca.FILL_JS_PATH, encoding="utf-8") as f:
            cls.js = ca.wrapper(f.read())

    @classmethod
    def tearDownClass(cls) -> None:
        cls.browser.close()
        cls.pw.stop()

    def page(self, html: str):
        ctx = self.browser.new_context()
        self.addCleanup(ctx.close)
        page = ctx.new_page()
        page.route("**/*", lambda r: r.fulfill(content_type="text/html", body=f"<!doctype html><title>Apply</title><body>{html}</body>") if r.request.resource_type == "document" and "form.test" in r.request.url else r.abort())
        page.goto("https://form.test/apply")
        return page

    def fill(self, html: str):
        page = self.page(f"<h1>Apply</h1><form onsubmit='return false'>{html}<button type=submit>Submit application</button></form>")
        api = FakeApi()
        bridge = ca.Bridge(api, None)
        page.expose_binding("__rolearchBridge", bridge)
        page.evaluate(self.js)
        data = {"fields": FIELDS, "history": {"jobs": [], "schools": [], "skills": [], "certs": []}, "askAgree": True}
        ca.run_fill(page, data)
        return page, api, bridge

    def test_forms(self) -> None:
        for name, html, want in FORMS:
            with self.subTest(name):
                page, _, _ = self.fill(html)
                for sel, v in want.items():
                    el = page.locator(sel)
                    got = el.is_checked() if isinstance(v, bool) else el.evaluate("(e) => e.tagName === 'SELECT' ? (e.value && e.selectedOptions[0].text) : e.value")
                    self.assertEqual(got, v, sel)

    def test_agreement_goes_to_the_member_not_the_ai(self) -> None:
        _, api, bridge = self.fill(FORMS[-1][1])
        self.assertFalse(any("background check" in q for q in api.asked))
        self.assertTrue(any(a["kind"] == "agree" and not a["value"] for a in bridge.asked))

    def test_unknown_question_is_listed_as_missing(self) -> None:
        _, _, bridge = self.fill(next(h for n, h, _ in FORMS if n == "nobody knows the answer"))
        self.assertEqual(ca.unanswered(bridge), 1)

    def test_captchas(self) -> None:
        for name, want, html in CAPTCHAS:
            with self.subTest(name):
                self.assertEqual(bool(wd._robot_check(self.page(html + "<form><button type=submit>Submit</button></form>"))), want)

    def test_after_submit(self) -> None:
        for name, text, want in AFTER_SUBMIT:
            with self.subTest(name):
                self.assertEqual(guided.watch_result(self.page(f"<p>{text}</p>"), False), want)

    def test_account_terms(self) -> None:
        for name, html, box, ok in (
            ("tick box", "<label><input type=checkbox id=t> I accept</label>", "#t", "() => t.checked"),
            ("box behind a drawn one", "<input type=checkbox id=t style='position:absolute;opacity:0;width:1px;height:1px'><span onclick='t.click()'>x</span>", "#t", "() => t.checked"),
            ("drawn box", "<div id=t role=checkbox aria-checked=false tabindex=0 onclick=\"this.setAttribute('aria-checked','true')\">I accept</div>", "#t", "() => t.getAttribute('aria-checked') === 'true'"),
            ("link with Accept", "<a href='#' id=t onclick='d.hidden=false;return false'>Read and accept the data privacy statement.</a><div id=d hidden><button onclick='window.yes=1;d.hidden=true'>Accept</button></div>", "#t", "() => window.yes === 1"),
        ):
            with self.subTest(name):
                page = self.page(html)
                guided.agree(page, page.locator(box), set())
                self.assertTrue(page.evaluate(ok))


class Links(unittest.TestCase):
    def test_one_job_has_one_key(self) -> None:
        j = "https://acme.wd5.myworkdayjobs.com/Jobs/job/Spring/Eng_1217410"
        for u in (j, j + "/apply", j + "/apply/applyManually?source=X"):
            self.assertEqual(wd.job_page(u), j)
        self.assertEqual(engine.job_key(wd.job_page(j + "/apply")), engine.job_key(j + "/apply?utm_source=q"))

    def test_form_page(self) -> None:
        self.assertEqual(ca.form_page("https://jobs.lever.co/acme/1"), "https://jobs.lever.co/acme/1/apply")
        self.assertEqual(ca.form_page("https://jobs.ashbyhq.com/acme/1"), "https://jobs.ashbyhq.com/acme/1/application")


if __name__ == "__main__":
    unittest.main()
