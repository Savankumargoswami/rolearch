# Practice employer site with markup Rolearch has never seen. One port per scenario (so each is its own "site"):
# Started by run.py. Nothing leaves this machine.
# 8771 account+code  8772 plain multi-page  8773 captcha  8774 closed  8775 unanswerable question  8776 no confirmation
# 8777 hands over to Workday  8778 email-first with a drawn terms box  8779 terms behind a link  8780 password, dates and rich text inside the form  8781 emailed "confirm you're a human" code
import http.server, json, secrets, smtplib, threading, time, os, tempfile
from email.message import EmailMessage
from http.cookies import SimpleCookie
from pathlib import Path
from urllib.parse import urlparse, parse_qs
LOG = Path(os.environ.get("PRACTICE_DIR") or tempfile.gettempdir()) / "practice-sent.json"; LOCK = threading.Lock()
KIND = {8771: "account", 8772: "plain", 8773: "captcha", 8774: "closed", 8775: "ask", 8776: "silent", 8777: "careers", 8778: "oracle", 8779: "sflink", 8780: "inline", 8781: "human"}
S, ACC = {}, {}
CSS = "<style>body{font:16px sans-serif;max-width:720px;margin:24px auto}.r{margin:14px 0}.t{display:block}.go{background:#175;color:#fff;padding:10px 18px;border-radius:6px;display:inline-block;cursor:pointer}.ck{position:fixed;bottom:0;left:0;right:0;background:#222;color:#fff;padding:16px}.code input{width:34px;font-size:22px;margin:3px}</style>"
def mail(to, subj, body):
    m = EmailMessage(); m["From"] = "Northwind Hiring <talent@northwind-hiring.com>"; m["To"] = to; m["Subject"] = subj; m.set_content(body)
    with smtplib.SMTP("127.0.0.1", 2525, timeout=20) as s: s.send_message(m)
BADGE = "<div class=grecaptcha-badge style='position:fixed;right:0;bottom:14px;width:256px;height:60px'><iframe title=reCAPTCHA src='/recaptcha/api2/anchor?size=invisible' width=256 height=60></iframe></div>"
def P(t, b): return f"<!doctype html><title>{t}</title>{CSS}<body>{b}{BADGE}</body>"
def form(fields, nxt, btn):
    return f"<form method=post enctype='multipart/form-data' action='{nxt}'>{fields}<div class=r><button class=go>{btn}</button></div></form>"
def T(q, name, typ="text", req=True): return f"<div class=r><label class=t for={name}>{q}{' *' if req else ''}</label><input id={name} name={name} type={typ} {'required' if req else ''}></div>"
class H(http.server.BaseHTTPRequestHandler):
    def k(self): return KIND[self.server.server_port]
    def sess(self):
        c = SimpleCookie(self.headers.get("Cookie", "")); v = c["nw"].value if "nw" in c else ""
        return S.get(v)
    def out(self, b, code=200, h=()):
        self.send_response(code); self.send_header("Content-Type", "text/html; charset=utf-8")
        for x in h: self.send_header(*x)
        self.end_headers(); self.wfile.write(b.encode())
    def go(self, to, h=()): self.out("", 303, [("Location", to), *h])
    def do_GET(self):
        u = urlparse(self.path); k = self.k(); s = self.sess()
        if u.path.startswith("/recaptcha"): return self.out("<small>protected by reCAPTCHA</small>")
        if u.path == "/jobs/reporting-analyst":
            if k == "careers": return self.out(P("Reporting Analyst - Careers", "<h1>Reporting Analyst</h1><p>Acme, remote. Build SQL reports and dashboards for the finance team.</p><a href='http://127.0.0.1:8767/en-US/External/job/Remote/Reporting-Analyst_R105/apply/applyManually' style='padding:10px;background:#024;color:#fff'>Apply now</a>"))
            if k == "closed": return self.out(P("Reporting Analyst", "<h1>Reporting Analyst</h1><p>This position has been filled and is no longer accepting applications.</p><a href=/all>See other openings</a>"))
            return self.out(P("Reporting Analyst - Northwind", """<h1>Reporting Analyst</h1><p>Northwind Traders, remote. Build SQL reports and dashboards for the finance team. 3+ years with SQL.</p>
<a href="/save">Save this job</a> <span class=go role=button tabindex=0 onclick="document.getElementById('m').hidden=false">I'm interested</span>
<div id=m hidden><h3>How do you want to continue?</h3><p><a class=go href="https://www.linkedin.com/login">Continue with LinkedIn</a></p><p><a class=go href="/start">Continue with my email</a></p></div>
<h3>Similar jobs</h3><a href="/jobs/other">Data Entry Clerk - Apply</a>
<div class=ck id=ck>We use cookies. <button onclick="ck.remove()">Accept all</button> <button onclick="ck.remove()">Only necessary</button></div>"""))
        if u.path == "/start":
            if k == "oracle" and not s: return self.out(P("Get started", """<h2>You don't need to have an account</h2><form method=post action=/email onsubmit="if(!lg.checked){er.hidden=false;return false}"><div class=r><label class=t for=u>Email Address *</label><input id=u name=u type=email required></div><div class=r><div id=row><input type=checkbox id=lg name=lg style="position:absolute;width:1px;height:1px;opacity:0"><span id=dr onclick="lg.click()" style="display:inline-block;width:18px;height:18px;border:1px solid #333"></span> <span>I agree with the terms and conditions *</span></div><p id=er role=alert hidden>You need to agree to the terms and conditions.</p></div><button class=go>Next</button></form>"""))
            if k == "sflink" and not s: return self.out(P("Create an account", """<h2>Create an account</h2><form method=post action=/sf onsubmit="if(!ok.value){er.hidden=false;return false}"><div class=r><label class=t for=u>Email Address *</label><input id=u name=u type=email required></div><div class=r><label class=t for=p>Choose Password *</label><input id=p name=p type=password required></div><div class=r><label class=t for=p2>Retype Password *</label><input id=p2 name=p2 type=password required></div><input type=hidden id=ok name=ok><p><a href="#" onclick="dg.hidden=false;return false">Read and accept the data privacy statement.</a> *</p><p id=er role=alert hidden>You must accept the data privacy statement.</p><button class=go>Create Account</button></form><div id=dg hidden style="position:fixed;inset:80px;background:#fff;border:2px solid #333;padding:20px"><h3>Data Privacy Statement</h3><p>We keep your data to handle your application.</p><button onclick="ok.value=1;dg.hidden=true">Accept</button> <button onclick="dg.hidden=true">Close</button></div>"""))
            if k == "account" and not s: return self.out(P("Welcome back", "<h2>Welcome back</h2><form method=post action=/in><div class=r><label class=t for=u>Email</label><input id=u name=u type=email></div><div class=r><label class=t for=p>Password</label><input id=p name=p type=password></div><button class=go>Log in</button></form><p>New here? <a href=/join>Set up a profile</a></p>"))
            if not s:
                sid = secrets.token_hex(8); S[sid] = {"d": {}}; return self.go("/f/1", [("Set-Cookie", f"nw={sid}; Path=/")])
            return self.go("/f/1")
        if u.path == "/join": return self.out(P("Set up a profile", "<h2>Set up a profile</h2><form method=post action=/join><div class=r><label class=t for=u>Email</label><input id=u name=u type=email required></div><div class=r><label class=t for=p>Choose a password</label><input id=p name=p type=password required></div><div class=r><label class=t for=p2>Type it again</label><input id=p2 name=p2 type=password required></div><div class=r><label><input type=checkbox name=ok required> I accept the candidate terms</label></div><div class=r><label><input type=checkbox name=ads> Send me job news and offers</label></div><button class=go>Create profile</button></form>"))
        if u.path == "/code": return self.out(P("Check your email", "<h2>Check your email</h2><p>We sent a 6-digit code. Enter it to carry on.</p><form method=post action=/code id=f class=code>" + "".join(f"<input name=c{i} maxlength=1 aria-label='Digit {i+1}'>" for i in range(6)) + "<p><button class=go>Confirm</button></p></form><script>const b=[...document.querySelectorAll('.code input')];b.forEach((x,i)=>x.oninput=()=>{if(x.value&&b[i+1])b[i+1].focus()})</script>"))
        if u.path.startswith("/f/"):
            if not s: return self.go("/start")
            n = u.path[3:]
            if n == "1": return self.out(P("About you", "<h2>About you (1/3)</h2>" + form(T("Given name", "gn") + T("Family name", "fam") + T("Best email to reach you", "mail", "email") + T("Mobile", "mob", "tel") + "<div class=r><label class=t for=cv>Upload your CV *</label><input type=file id=cv name=cv required></div>", "/f/1", "Carry on")))
            if n == "2":
                cap = "<iframe class=h-captcha title='hCaptcha challenge' srcdoc='I am human' style='width:300px;height:80px'></iframe>" if k == "captcha" else ""
                more = """<h3>Work Experience</h3><div class=r><label class=t for=sd>Start date *</label><input type=month id=sd name=sd required></div><h3>Responsibilities</h3><div class=r><label class=t for=rs>What did you do in your latest job? *</label><textarea id=rs name=rs style="display:none"></textarea><iframe id=rs_ifr title="Rich text" srcdoc="<body contenteditable=true></body>" style="width:600px;height:120px"></iframe></div><h3>Create an account</h3>""" + T("Password", "pw", "password") + T("Confirm password", "pw2", "password") + "<div class=r><label><input type=checkbox name=cert required> By clicking this checkbox I certify the information is true and consent to the Privacy Policy *</label></div>" if k == "inline" else ""
                odd = T("What is your Northwind partner badge number?", "badge") if k == "ask" else ""
                return self.out(P("A few questions", "<h2>A few questions (2/3)</h2>" + form("<div class=r><label class=t for=wa>Can you legally work in the United States? *</label><select id=wa name=wa required><option value=''>Pick one</option><option>Yes</option><option>No</option></select></div>" + T("Years working with SQL", "sql") + odd + "<div class=r><label class=t for=why>Why does this role suit you? *</label><textarea id=why name=why required rows=4></textarea></div>" + more + cap, "/f/2", "Carry on")))
            if n == "3": return self.out(P("Check and finish", "<h2>Check your details (3/3)</h2>" + "".join(f"<p><b>{a}</b>: {b}</p>" for a, b in s["d"].items()).replace("<script", "") + form("", "/f/3", "Hand in application")))
            if n == "code":
                return self.out(P("One more step", "<h2>Check your details</h2><p>A verification code was sent to you. To submit your application, enter the 8-character code to confirm you're a human.</p>" + "".join(f"<input maxlength=1 size=1 aria-label='c{i}'>" for i in range(8)) + "<p><button class=go disabled>Submit application</button></p>"))
            if n == "done":
                return self.out(P("Northwind", "<h2>Northwind careers</h2><p>See more jobs.</p>" if k == "silent" else "<h2>All done</h2><p>Thank you for applying to Northwind. We have received your application.</p>"))
        self.out(P("Not found", "nothing here"), 404)
    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0)); ct = self.headers.get("Content-Type", ""); p = urlparse(self.path).path; k = self.k(); s = self.sess(); d = {}
        if "multipart" in ct:
            b = ("--" + ct.split("boundary=")[1]).encode()
            for part in raw.split(b)[1:-1]:
                h, _, v = part.partition(b"\r\n\r\n"); h = h.decode(); nm = h.split('name="')[1].split('"')[0]
                d[nm] = h.split('filename="')[1].split('"')[0] if "filename=" in h else v[:-2].decode()
        else: d = {a: b[0] for a, b in parse_qs(raw.decode()).items()}
        if p == "/join":
            em = d["u"].lower()
            if em in ACC: return self.out(P("Profile", "<p role=alert>That email already has a profile.</p>"))
            code = f"{secrets.randbelow(900000)+100000}"; ACC[em] = {"p": d["p"], "code": code, "ads": "ads" in d}
            mail(em, "Your Northwind code", f"Your verification code is {code}. It works for 10 minutes.")
            sid = secrets.token_hex(8); S[sid] = {"d": {}, "em": em, "wait": True}; return self.go("/code", [("Set-Cookie", f"nw={sid}; Path=/")])
        if p == "/code":
            if "".join(d.get(f"c{i}", "") for i in range(6)) == ACC[s["em"]]["code"]: s["wait"] = False; return self.go("/f/1")
            return self.go("/code")
        if p in ("/email", "/sf"):
            sid = secrets.token_hex(8); S[sid] = {"d": {"terms": d.get("lg") or d.get("ok") or "MISSING"}, "em": d["u"].lower()}; return self.go("/f/1", [("Set-Cookie", f"nw={sid}; Path=/")])
        if p == "/in":
            a = ACC.get(d.get("u", "").lower())
            if not a or a["p"] != d.get("p"): return self.out(P("Welcome back", "<p role=alert>Wrong email or password</p>"))
            sid = secrets.token_hex(8); S[sid] = {"d": {}, "em": d["u"].lower()}; return self.go("/f/1", [("Set-Cookie", f"nw={sid}; Path=/")])
        if p in ("/f/1", "/f/2"):
            d.pop("pw2", None); d["pw"] = "set" if d.pop("pw", "") else ""; s["d"].update(d); return self.go("/f/" + str(int(p[3:]) + 1))
        if p == "/f/3" and k == "human": return self.go("/f/code")
        if p == "/f/3":
            with LOCK:
                L = json.loads(LOG.read_text()) if LOG.exists() else []; L.append({"kind": k, "at": time.time(), "v": s["d"], "ads": ACC.get(s.get("em"), {}).get("ads")}); LOG.write_text(json.dumps(L, indent=1))
            return self.go("/f/done")
    def log_message(self, *a): pass
for port in KIND: threading.Thread(target=http.server.ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever, daemon=True).start()
print("up", flush=True); threading.Event().wait()
