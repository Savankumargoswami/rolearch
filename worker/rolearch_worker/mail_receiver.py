"""Apply Inbox mail receiver (db/076). Receives mail for members' private addresses on apply.rolearch.com and keeps it
in the database, on Rolearch's own server: nothing passes through an outside email service.

A small SMTP server (standard library only): it accepts mail only for addresses that exist, turns each message into
plain text, finds one-time codes and "confirm your email" links (the cloud apply worker uses them when it makes an
employer account for the member), and notices employers' "we received your application" emails, which count an
application as confirmed.

Run:  python -m rolearch_worker.mail_receiver                (DATABASE_URL, MAIL_DOMAIN=apply.rolearch.com, PORT=25)
      python -m rolearch_worker.mail_receiver --port 2525    (local tests)
"""

from __future__ import annotations

import argparse
import asyncio
import datetime as dt
import email
import email.policy
import email.utils
import html
import os
import re
import ssl
import sys
import tempfile
import time
from pathlib import Path

import psycopg
from psycopg.rows import dict_row

DOMAIN = os.environ.get("MAIL_DOMAIN", "apply.rolearch.com").lower()
HOSTNAME = os.environ.get("MAIL_HOSTNAME", "inbound.rolearch.com")
MAX_BYTES = 3_000_000
MAX_RCPT = 20
IDLE = 120  # seconds a client may stay quiet
KEEP_DAYS = 120


def log(*parts: object) -> None:
    print(time.strftime("%Y-%m-%d %H:%M:%S"), *parts, flush=True)


# ---------------------------------------------------------------- reading a message

CODE_NEAR = re.compile(r"(?:code|passcode|pin|one[- ]time|verification|verify|otp|security)\D{0,60}?\b(?=[A-Z0-9]*\d)([A-Z0-9]{4,8})\b", re.I)
CODE_ALONE = re.compile(r"^\s*([0-9]{4,8})\s*$", re.M)
LINK = re.compile(r"https?://[^\s\"'<>)\]]+", re.I)
VERIFY_LINK = re.compile(r"verif|confirm|activat|validat|token|registration|emailcheck", re.I)
VERIFY_SUBJECT = re.compile(r"verif|confirm (your|my)? ?(e-?mail|account)|activate|validate|complete (your )?registration", re.I)
CONFIRM = re.compile(
    r"thank(s| you) for (applying|your application|your interest in)|application (has been |was )?(submitted|received)|"
    r"we('ve| have) received your application|received your application|your application (to|for) .{0,80} (has been|was) (submitted|received)|"
    r"successfully (applied|submitted)",
    re.I,
)
NOT_CONFIRM = re.compile(r"verif|activate your|confirm your (e-?mail|account)|reset your password", re.I)
# A person at the employer writing back (an interview, a question, a decision), even if it starts "thanks for applying".
REPLY = re.compile(
    r"\binterview|schedule (a|an|some) |set up (a|an) (call|chat|time)|phone screen|availability|are you (free|available)|would .{0,40} work for you|"
    r"next steps? (in|of) (the|our) process|unfortunately|not (to )?(be )?moving forward|decided to (move|pursue|proceed)|other candidates|"
    r"pleased to (offer|extend)|job offer|offer letter|assessment|take-?home|coding (test|challenge)",
    re.I,
)


def to_text(markup: str) -> str:
    markup = re.sub(r"(?is)<(script|style|head)\b.*?</\1>", " ", markup)
    markup = re.sub(r"(?i)<a\b[^>]*href=[\"']([^\"']+)[\"'][^>]*>(.*?)</a>", r"\2 ( \1 )", markup)
    markup = re.sub(r"(?i)<br\s*/?>|</p>|</div>|</tr>|</h\d>|</li>", "\n", markup)
    markup = re.sub(r"<[^>]+>", " ", markup)
    text = html.unescape(markup)
    text = re.sub(r"[ \t\u00a0]+", " ", text)
    return re.sub(r"\n\s*\n+", "\n\n", text).strip()


def read_message(raw: bytes) -> dict:
    msg = email.message_from_bytes(raw, policy=email.policy.default)
    plain, rich = "", ""
    for part in msg.walk() if msg.is_multipart() else [msg]:
        if part.get_content_maintype() == "multipart" or part.get_filename():
            continue
        ctype = part.get_content_type()
        try:
            content = part.get_content()
        except Exception:  # noqa: BLE001 - odd charsets
            payload = part.get_payload(decode=True) or b""
            content = payload.decode("utf-8", "replace")
        if not isinstance(content, str):
            continue
        if ctype == "text/plain" and not plain:
            plain = content
        elif ctype == "text/html" and not rich:
            rich = content
    hrefs = re.findall(r"(?i)href=[\"'](https?://[^\"']+)[\"']", rich)
    body = plain.strip() or to_text(rich)
    name, addr = email.utils.parseaddr(str(msg.get("From", "")))
    subject = str(msg.get("Subject", "") or "")
    host = addr.rsplit("@", 1)[-1].lower() if "@" in addr else ""
    seen = body + "\n" + subject
    codes: list[str] = []
    for m in [*CODE_NEAR.finditer(seen), *CODE_ALONE.finditer(body)]:
        c = m.group(1)
        # A code has a digit (words like "your" or "account" aren't codes) and isn't a year.
        if re.search(r"\d", c) and not re.fullmatch(r"(19|20)\d\d", c) and c not in codes:
            codes.append(c)
    links: list[str] = []
    for u in [*hrefs, *LINK.findall(body)]:
        u = html.unescape(u).rstrip(".,;")
        if VERIFY_LINK.search(u) and not re.search(r"unsubscribe|privacy|terms|\.(png|jpe?g|gif)(\?|$)", u, re.I) and u not in links:
            links.append(u)
    if REPLY.search(seen) and not NOT_CONFIRM.search(subject):
        kind = "reply"
    elif CONFIRM.search(seen) and not NOT_CONFIRM.search(subject):
        kind = "confirm"
    elif links and (VERIFY_SUBJECT.search(subject) or VERIFY_SUBJECT.search(body[:1500])):
        kind = "verify"
    elif codes:
        kind = "code"
    else:
        kind = "other"
    return {
        "mail_from": addr[:320],
        "from_name": (name or "")[:200],
        "subject": subject[:500],
        "body": body[:20000],
        "codes": codes[:5],
        "links": links[:5],
        "kind": kind,
        "host": host[:200],
    }


# ---------------------------------------------------------------- database

def connect() -> psycopg.Connection:
    return psycopg.connect(os.environ["DATABASE_URL"], autocommit=True, row_factory=dict_row, prepare_threshold=None)


class Store:
    def __init__(self) -> None:
        self.db: psycopg.Connection | None = None
        self.cleaned = 0.0

    def conn(self) -> psycopg.Connection:
        if self.db is None or self.db.closed:
            self.db = connect()
        return self.db

    def owner(self, local: str) -> str | None:
        row = self.conn().execute("select user_id from apply_inboxes where local = %s", (local,)).fetchone()
        return str(row["user_id"]) if row else None

    def match_pick(self, user_id: str, m: dict) -> dict | None:
        """The application this message is about: a recent one whose company the message names."""
        rows = self.conn().execute(
            """select id, company, status, confirmed_by from agent_picks
               where user_id = %s and status in ('approved', 'ready', 'submitted') and updated_at > now() - interval '45 days'
               order by updated_at desc limit 200""",
            (user_id,),
        ).fetchall()
        hay = f"{m['from_name']} {m['subject']} {m['mail_from']} {m['body'][:3000]}".lower()
        best = None
        for r in rows:
            company = re.sub(r"[,.]?\s+(inc|llc|ltd|corp|corporation|co|plc|gmbh|group)\.?$", "", (r["company"] or "").strip(), flags=re.I).lower()
            if len(company) >= 3 and re.search(r"(?<![a-z0-9])" + re.escape(company) + r"(?![a-z0-9])", hay):
                if best is None or len(company) > len(best[1]):
                    best = (r, company)
        return best[0] if best else None

    def keep(self, user_id: str, m: dict) -> None:
        db = self.conn()
        pick = self.match_pick(user_id, m) if m["kind"] in ("confirm", "other", "reply") else None
        if m["kind"] == "reply" and not pick and re.search(r"no-?reply|newsletter|digest|alerts?@", m["mail_from"], re.I):
            m = {**m, "kind": "other"}  # a job board's mailing about interviews, not an employer writing to the member
        kind = m["kind"]
        if kind == "other" and pick and not re.search(r"no-?reply|newsletter|alerts?@|jobs?@.*digest", m["mail_from"], re.I):
            kind = "reply"  # an employer writing about one of the member's applications
        db.execute(
            """insert into apply_mail (user_id, mail_from, from_name, subject, body, codes, links, kind, host, pick_id)
               values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
            (user_id, m["mail_from"], m["from_name"], m["subject"], m["body"], m["codes"], m["links"], kind, m["host"], pick["id"] if pick else None),
        )
        if kind == "confirm" and pick:
            by = "page+email" if pick["confirmed_by"] in ("page", "page+email") else "email"
            # Only the confirmation: marking it applied (and moving it in the tracker) is the website's job, when the
            # worker or the extension reports sending it.
            db.execute("update agent_picks set confirmed_at = coalesce(confirmed_at, now()), confirmed_by = %s where id = %s", (by, pick["id"]))
        log("kept", kind, m["host"], "pick" if pick else "-")
        if time.time() - self.cleaned > 6 * 3600:
            self.cleaned = time.time()
            db.execute("delete from apply_mail where received_at < now() - make_interval(days => %s)", (KEEP_DAYS,))


# ---------------------------------------------------------------- SMTP

def tls_context() -> ssl.SSLContext | None:
    """STARTTLS with the certificate in MAIL_CERT/MAIL_KEY, else a self-signed one made at start (senders encrypt
    opportunistically and accept it)."""
    cert, key = os.environ.get("MAIL_CERT", ""), os.environ.get("MAIL_KEY", "")
    try:
        if not (cert and key and Path(cert).exists() and Path(key).exists()):
            from cryptography import x509
            from cryptography.hazmat.primitives import hashes, serialization
            from cryptography.hazmat.primitives.asymmetric import ec
            from cryptography.x509.oid import NameOID

            k = ec.generate_private_key(ec.SECP256R1())
            name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, HOSTNAME)])
            now = dt.datetime.now(dt.timezone.utc)
            c = (
                x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(k.public_key()).serial_number(x509.random_serial_number())
                .not_valid_before(now - dt.timedelta(days=1)).not_valid_after(now + dt.timedelta(days=825))
                .add_extension(x509.SubjectAlternativeName([x509.DNSName(HOSTNAME)]), critical=False).sign(k, hashes.SHA256())
            )
            d = Path(tempfile.mkdtemp())
            cert, key = str(d / "cert.pem"), str(d / "key.pem")
            Path(cert).write_bytes(c.public_bytes(serialization.Encoding.PEM))
            Path(key).write_bytes(k.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
        ctx = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
        ctx.load_cert_chain(cert, key)
        return ctx
    except Exception as e:  # noqa: BLE001
        log("no STARTTLS:", type(e).__name__, str(e)[:120])
        return None


ADDR = re.compile(r"<\s*([^<>\s]*)\s*>")


class Session:
    def __init__(self, store: Store, tls: ssl.SSLContext | None, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        self.store, self.tls, self.r, self.w = store, tls, reader, writer
        self.reset()
        self.greeted = False
        self.secure = False
        self.peer = (writer.get_extra_info("peername") or ("?",))[0]

    def reset(self) -> None:
        self.sender: str | None = None
        self.rcpts: list[str] = []  # user ids

    async def say(self, line: str) -> None:
        self.w.write((line + "\r\n").encode())
        await self.w.drain()

    async def line(self) -> bytes:
        got = await asyncio.wait_for(self.r.readline(), IDLE)
        if not got:
            raise ConnectionError
        if len(got) > 2000:
            raise ConnectionError
        return got

    async def run(self) -> None:
        await self.say(f"220 {HOSTNAME} ESMTP Rolearch")
        while True:
            raw = await self.line()
            text = raw.decode("utf-8", "replace").rstrip("\r\n")
            verb, _, arg = text.partition(" ")
            verb = verb.upper()
            if verb in ("EHLO", "HELO"):
                self.greeted = True
                self.reset()
                if verb == "HELO":
                    await self.say(f"250 {HOSTNAME}")
                else:
                    lines = [HOSTNAME, f"SIZE {MAX_BYTES}", "8BITMIME", "SMTPUTF8", "PIPELINING"]
                    if self.tls and not self.secure:
                        lines.append("STARTTLS")
                    for i, x in enumerate(lines):
                        await self.say(("250 " if i == len(lines) - 1 else "250-") + x)
            elif verb == "STARTTLS" and self.tls and not self.secure:
                await self.say("220 Go ahead")
                await self.w.start_tls(self.tls)
                self.secure, self.greeted = True, False
                self.reset()
            elif verb == "MAIL":
                if not self.greeted:
                    await self.say("503 Say EHLO first")
                    continue
                m = ADDR.search(arg)
                size = re.search(r"SIZE=(\d+)", arg, re.I)
                if size and int(size.group(1)) > MAX_BYTES:
                    await self.say("552 Message too big")
                    continue
                self.reset()
                self.sender = m.group(1) if m else ""
                await self.say("250 OK")
            elif verb == "RCPT":
                if self.sender is None:
                    await self.say("503 MAIL first")
                    continue
                m = ADDR.search(arg)
                addr = (m.group(1) if m else "").lower()
                local, _, domain = addr.partition("@")
                local = local.split("+", 1)[0]
                if domain != DOMAIN:
                    await self.say("550 No such domain here")
                    continue
                if len(self.rcpts) >= MAX_RCPT:
                    await self.say("452 Too many recipients")
                    continue
                try:
                    owner = await asyncio.to_thread(self.store.owner, local)
                except psycopg.Error as e:
                    log("database", type(e).__name__)
                    self.store.db = None
                    await self.say("451 Try again later")
                    continue
                if not owner:
                    await self.say("550 No such mailbox")
                    continue
                if owner not in self.rcpts:
                    self.rcpts.append(owner)
                await self.say("250 OK")
            elif verb == "DATA":
                if not self.rcpts:
                    await self.say("503 RCPT first")
                    continue
                await self.say("354 End with <CRLF>.<CRLF>")
                data = bytearray()
                too_big = False
                while True:
                    chunk = await asyncio.wait_for(self.r.readline(), IDLE)
                    if not chunk:
                        raise ConnectionError
                    if chunk in (b".\r\n", b".\n"):
                        break
                    if chunk.startswith(b".."):
                        chunk = chunk[1:]
                    if len(data) + len(chunk) > MAX_BYTES:
                        too_big = True
                    elif not too_big:
                        data += chunk
                if too_big:
                    await self.say("552 Message too big")
                else:
                    try:
                        await asyncio.to_thread(self.deliver, bytes(data))
                        await self.say("250 Kept")
                    except Exception as e:  # noqa: BLE001
                        log("not kept", type(e).__name__, str(e)[:160])
                        self.store.db = None
                        await self.say("451 Try again later")
                self.reset()
            elif verb == "RSET":
                self.reset()
                await self.say("250 OK")
            elif verb == "NOOP":
                await self.say("250 OK")
            elif verb == "QUIT":
                await self.say("221 Bye")
                return
            elif verb == "VRFY":
                await self.say("252 Send some mail and I'll try")
            else:
                await self.say("502 Not here")

    def deliver(self, raw: bytes) -> None:
        m = read_message(raw)
        for user_id in self.rcpts:
            self.store.keep(user_id, m)


async def serve(port: int) -> None:
    store = Store()
    tls = tls_context()

    async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        s = Session(store, tls, reader, writer)
        try:
            await s.run()
        except (ConnectionError, asyncio.TimeoutError, asyncio.IncompleteReadError, ssl.SSLError, OSError):
            pass
        except Exception as e:  # noqa: BLE001
            log("session error", type(e).__name__, str(e)[:160])
        finally:
            try:
                writer.close()
            except Exception:  # noqa: BLE001
                pass

    server = await asyncio.start_server(handle, host="0.0.0.0", port=port, limit=1 << 16)
    log(f"mail receiver up for @{DOMAIN} on port {port}{' with STARTTLS' if tls else ''}")
    async with server:
        await server.serve_forever()


def main() -> int:
    ap = argparse.ArgumentParser(prog="rolearch_worker.mail_receiver")
    ap.add_argument("--port", type=int, default=int(os.environ.get("PORT", "25")))
    args = ap.parse_args()
    asyncio.run(serve(args.port))
    return 0


if __name__ == "__main__":
    sys.exit(main())
