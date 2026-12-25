# A local stand-in for an employer's Workday site (same data-automation-id names), for testing Auto Apply's account
# creation, email verification, multi-page filling and Submit. Sends its verification and "thank you" emails over SMTP
# to the local Apply Inbox receiver (port 2525). Nothing leaves this machine. Usage: workday.py [captcha]
import http.server, json, secrets, smtplib, sys, time, os, tempfile
from email.message import EmailMessage
from http.cookies import SimpleCookie
from pathlib import Path
from urllib.parse import parse_qs, urlparse

LOG = Path(os.environ.get("PRACTICE_DIR") or tempfile.gettempdir()) / "practice-workday-sent.json"
PORT = 8767
CAPTCHA = "captcha" in sys.argv[1:]
BASE = f"http://localhost:{PORT}"
JOB = "/en-US/External/job/Remote/Reporting-Analyst_R105"
accounts = {}  # email -> {password, verified, token}
sessions = {}  # sid -> {email, data: {}}

STYLE = "<style>body{font-family:sans-serif;max-width:760px;margin:30px auto} label{display:block;margin-top:12px} .err{color:#b00}</style>"


def send(to, subject, body, sender="acme@myworkday.com", name="Acme Careers"):
    m = EmailMessage()
    m["From"] = f"{name} <{sender}>"
    m["To"] = to
    m["Subject"] = subject
    m.set_content(body)
    m.add_alternative(f"<html><body><p>{body.replace(chr(10), '<br>')}</p></body></html>", subtype="html")
    with smtplib.SMTP("127.0.0.1", 2525, timeout=20) as s:
        s.send_message(m)


HEAD = """<div id=ck data-automation-id="legalNotice" style="position:fixed;inset:0;background:#fffd;z-index:9"><button data-automation-id="legalNoticeDeclineButton" onclick="document.getElementById('ck').remove();document.cookie='ck=1;path=/'">Decline</button></div><button data-automation-id="utilityButtonSignIn" onclick="window.WRONG=1;document.title='WRONG BUTTON'">Sign In</button>"""
def page(title, body):
    # like the real one: an empty page first, drawn by script 2.5 seconds later
    return "<!doctype html><html><head><title></title>"+STYLE+"</head><body><script>const H="+json.dumps(HEAD+body).replace("</","<\\/")+";setTimeout(()=>{document.title="+json.dumps(title)+";document.body.appendChild(document.createRange().createContextualFragment(H));if(document.cookie.includes('ck=1'))document.getElementById('ck').remove();},2500)</script></body></html>"


SIGNIN = """<h2 data-automation-id="pageHeader">Sign In</h2>
<div id="signin" hidden data-automation-id="signInContent">
<label>Email Address<input data-automation-id="email" type="text" id="si-email"></label>
<label>Password<input data-automation-id="password" type="password" id="si-pw"></label>
<div style="position:relative;display:inline-block;margin-top:12px"><span style="position:relative;display:inline-block"><button data-automation-id="signInSubmitButton" id="si-go-b" tabindex="-2" aria-hidden="true">Sign In</button><div data-automation-id="click_filter" role="button" aria-label="Sign In" id="si-go" style="position:absolute;inset:0"></div></span>
<div data-automation-id="click_filter" style="position:absolute;inset:0" onclick="document.getElementById('si-go').click()"></div></div>
<p class="err" data-automation-id="errorMessage" id="si-err" hidden></p>
<p><button data-automation-id="createAccountLink" onclick="show('create')">Create Account</button></p></div>
<div id="create">
<h3>Create Account</h3>CAPTCHA
<label>Email Address<input data-automation-id="email" type="text" id="ca-email"></label>
<label>Password<input data-automation-id="password" type="password" id="ca-pw"></label>
<label>Verify New Password<input data-automation-id="verifyPassword" type="password" id="ca-pw2"></label>
<label><input type="checkbox" data-automation-id="createAccountCheckbox" id="ca-ok"> I agree to the terms</label>
<span style="position:relative;display:inline-block"><button data-automation-id="createAccountSubmitButton" id="ca-go-b" tabindex="-2" aria-hidden="true">Create Account</button><div data-automation-id="click_filter" role="button" aria-label="Create Account" id="ca-go" style="position:absolute;inset:0"></div></span><button data-automation-id="signInLink" onclick="show('signin')">Sign In</button>
<p class="err" data-automation-id="errorMessage" id="ca-err" hidden></p></div>
<div id="sent" hidden><p>We sent a verification email to you. Check your inbox and verify your account, then sign in.</p></div>
<script>
function show(id){for(const x of ['signin','create','sent'])document.getElementById(x).hidden=x!==id; if(id==='sent'){document.getElementById('signin').hidden=false;}}
async function post(u,b){const r=await fetch(u,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});return r.json();}
document.getElementById('ca-go').onclick=async()=>{const e=document.getElementById('ca-err');e.hidden=true;
 const em=document.getElementById('ca-email').value, p=document.getElementById('ca-pw').value, p2=document.getElementById('ca-pw2').value;
 if(!document.getElementById('ca-ok').checked){e.textContent='Accept the terms';e.hidden=false;return;}
 if(p!==p2){e.textContent='Passwords do not match';e.hidden=false;return;}
 const r=await post('/api/create',{email:em,password:p}); if(!r.ok){e.textContent=r.message;e.hidden=false;return;} show('sent');};
document.getElementById('si-go').onclick=async()=>{const e=document.getElementById('si-err');e.hidden=true;
 const r=await post('/api/signin',{email:document.getElementById('si-email').value,password:document.getElementById('si-pw').value});
 if(!r.ok){e.textContent=r.message;e.hidden=false;return;} location.href=location.pathname.replace(/\\/apply.*$/,'')+'/apply/applyManually?step=1';};
</script>"""

STEPS = {
    1: ("My Information", """
<div data-automation-id="formField-legalNameSection_firstName"><label for="fn">First Name*</label><input id="fn" name="firstName" required aria-required="true"></div>
<div data-automation-id="formField-legalNameSection_lastName"><label for="ln">Last Name*</label><input id="ln" name="lastName" required aria-required="true"></div>
<div data-automation-id="formField-email"><label for="em">Email Address*</label><input id="em" name="email" type="email" required aria-required="true"></div>
<div data-automation-id="formField-phoneNumber"><label for="ph">Phone Number*</label><input id="ph" name="phone" type="tel" required aria-required="true"></div>
<div data-automation-id="formField-addressSection_city"><label for="city">City</label><input id="city" name="city"></div>"""),
    2: ("My Experience", """
<div data-automation-id="attachments-FileUpload"><label for="cv">Resume/CV*</label><input id="cv" name="resume" type="file" required aria-required="true"></div>
<div data-automation-id="formField-linkedin"><label for="li">LinkedIn</label><input id="li" name="linkedin"></div>"""),
    3: ("Application Questions", """
<div data-automation-id="formField-auth"><label for="q1">Are you legally authorized to work in the United States?*</label>
<select id="q1" name="authorized" required aria-required="true"><option value="">Select One</option><option>Yes</option><option>No</option></select></div>
<div data-automation-id="formField-sql"><label for="q2">How many years of experience do you have with SQL?*</label><input id="q2" name="sqlYears" required aria-required="true"></div>"""),
    4: ("Review", "<p>Please review your application, then submit.</p><div id='review'></div>"),
}


def app_page(step, data):
    title, fields = STEPS[step]
    label = "Submit" if step == 4 else "Save and Continue"
    review = "".join(f"<p><b>{k}</b>: {v}</p>" for k, v in data.items()) if step == 4 else ""
    return page(f"Apply - {title}", f"""<div data-automation-id="progressBar">Step {step} of 4</div>
<h2 data-automation-id="pageHeader">{title}</h2><form id="f" onsubmit="return false">{fields}{review}</form>
<p class="err" data-automation-id="errorMessage" id="err" hidden></p>
<button data-automation-id="bottom-navigation-next-button" id="next">{label}</button>
<script>
document.getElementById('next').onclick=async()=>{{const f=document.getElementById('f');const e=document.getElementById('err');e.hidden=true;
 const miss=[...f.querySelectorAll('[required]')].filter(x=>x.type==='file'?!x.files.length:!x.value.trim());
 if(miss.length){{e.textContent='Errors found: '+miss.map(x=>f.querySelector('label[for='+x.id+']').textContent).join(', ');e.hidden=false;return;}}
 const d={{}};for(const x of f.querySelectorAll('input,select')){{d[x.name]=x.type==='file'?(x.files[0]||{{}}).name:x.value;}}
 const r=await fetch('/api/step?step={step}',{{method:'POST',headers:{{'Content-Type':'application/json'}},body:JSON.stringify(d)}}).then(r=>r.json());
 if(!r.ok){{e.textContent=r.message;e.hidden=false;return;}}
 location.href=r.next;}};
</script>""")


class H(http.server.BaseHTTPRequestHandler):
    def sid(self):
        c = SimpleCookie(self.headers.get("Cookie", ""))
        return c["wd"].value if "wd" in c and c["wd"].value in sessions else None

    def html(self, body, code=200, cookie=None):
        self.send_response(code)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(body.encode())

    def json(self, obj, cookie=None):
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(json.dumps(obj).encode())

    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        if u.path == JOB:
            return self.html(page("Reporting Analyst", f"""<h1>Reporting Analyst</h1><p>Acme · Remote</p>
<button data-automation-id="adventureButton" onclick="document.getElementById('m').hidden=false">Apply</button>
<div id="m" hidden><a data-automation-id="applyManually" href="{JOB}/apply/applyManually">Apply Manually</a></div>"""))
        if u.path == JOB + "/apply/applyManually":
            s = self.sid()
            if not s:
                return self.html(page("Sign In", SIGNIN.replace("CAPTCHA", '<iframe class="h-captcha" src="https://hcaptcha.com/x" style="width:300px;height:80px"></iframe>' if CAPTCHA else "")))
            step = int((q.get("step") or ["1"])[0])
            if step == 5:
                return self.html(page("Done", "<h2 data-automation-id='pageHeader'>Application Submitted</h2><p>Thank you for applying to Acme. We received your application.</p>"))
            return self.html(app_page(step, sessions[s]["data"]))
        if u.path.endswith("_GONE"):
            return self.html(page("Careers", "<div data-automation-id=errorContainer><p data-automation-id=errorMessage>The page you are looking for doesn't exist.</p></div>"))
        if u.path == "/reset":
            accounts.clear()
            return self.html(page("Reset", "<p>ok</p>"))
        if u.path == "/verify":
            t = (q.get("token") or [""])[0]
            for em, a in accounts.items():
                if a["token"] == t:
                    a["verified"] = True
                    return self.html(page("Verified", "<p>Your account is verified. You can sign in now.</p>"))
            return self.html(page("Bad link", "<p>That link is not valid.</p>"), 400)
        self.html(page("Not found", "not found"), 404)

    def do_POST(self):
        u = urlparse(self.path)
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        if u.path == "/api/create":
            em = body.get("email", "").strip().lower()
            pw = body.get("password", "")
            if em in accounts:
                return self.json({"ok": False, "message": "An account with this email already exists."})
            if len(pw) < 8 or pw.lower() == pw or not any(c.isdigit() for c in pw):
                return self.json({"ok": False, "message": "Password does not meet the requirements."})
            tok = secrets.token_urlsafe(16)
            accounts[em] = {"password": pw, "verified": False, "token": tok}
            send(em, "Verify your candidate account", f"Welcome to Acme careers.\n\nPlease verify your email address to activate your account:\n{BASE}/verify?token={tok}\n\nThanks,\nAcme")
            return self.json({"ok": True})
        if u.path == "/api/signin":
            em = body.get("email", "").strip().lower()
            a = accounts.get(em)
            if not a or a["password"] != body.get("password"):
                return self.json({"ok": False, "message": "Wrong email or password."})
            if not a["verified"]:
                return self.json({"ok": False, "message": "Verify your email first."})
            sid = secrets.token_urlsafe(16)
            sessions[sid] = {"email": em, "data": {}}
            return self.json({"ok": True}, cookie=f"wd={sid}; Path=/; HttpOnly")
        if u.path == "/api/step":
            s = self.sid()
            if not s:
                return self.json({"ok": False, "message": "Signed out."})
            step = int(parse_qs(u.query).get("step", ["1"])[0])
            sessions[s]["data"].update({k: v for k, v in body.items() if v})
            if step == 4:
                data = json.loads(LOG.read_text()) if LOG.exists() else []
                data.append({"at": time.time(), "account": sessions[s]["email"], "values": sessions[s]["data"]})
                LOG.write_text(json.dumps(data, indent=1))
                send(sessions[s]["email"], "Thank you for applying to Acme", "Hi,\n\nThank you for applying for the Reporting Analyst role at Acme. We have received your application and will be in touch.\n\nAcme Talent Team")
            return self.json({"ok": True, "next": f"{JOB}/apply/applyManually?step={step + 1}"})
        self.json({"ok": False, "message": "not found"})

    def log_message(self, *a):
        pass


print("wd site on", BASE + JOB, "captcha" if CAPTCHA else "", flush=True)
http.server.ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
