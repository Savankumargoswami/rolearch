import { createHmac, timingSafeEqual } from "node:crypto";

const TOLERANCE_S = 300; // a signed request older than 5 minutes is refused (replays)

/** Paddle-Signature: "ts=1671552777;h1=<hex>" (h1 may repeat while a secret is being rotated). */
export function verifyPaddle(header: string, body: string, secret: string, now = Date.now()): boolean {
  const parts = header.split(";").map((p) => p.split("=", 2) as [string, string]);
  const ts = parts.find(([k]) => k === "ts")?.[1] ?? "";
  const sigs = parts.filter(([k]) => k === "h1").map(([, v]) => v ?? "");
  if (!/^\d+$/.test(ts) || !sigs.length || Math.abs(now / 1000 - Number(ts)) > TOLERANCE_S) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(`${ts}:${body}`).digest("hex"));
  return sigs.some((s) => s.length === expected.length && timingSafeEqual(Buffer.from(s), expected));
}
