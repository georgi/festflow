import crypto from "node:crypto";
import type http from "node:http";
import type { Response } from "express";

type SessionPayload = {
  uid: string;
  exp: number;
  nonce: string;
};

export type SessionUser = {
  id: string;
};

let generatedProductionSecret: string | null = null;

function getSessionSecret(): string {
  const envSecret = process.env.SESSION_SECRET;
  if (envSecret && envSecret.trim().length > 0) {
    return envSecret;
  }

  if (process.env.NODE_ENV !== "production") {
    return "dev-only-change-me";
  }

  if (!generatedProductionSecret) {
    generatedProductionSecret = crypto.randomBytes(32).toString("hex");
    console.warn(
      "[auth] SESSION_SECRET is not set in production; generated an ephemeral per-process secret. Sessions will reset on restart."
    );
  }
  return generatedProductionSecret;
}

function isCookieSecure(): boolean {
  return process.env.COOKIE_SECURE === "true";
}

function base64UrlEncode(buf: Buffer) {
  return buf
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function base64UrlDecode(input: string) {
  const padded = input.replaceAll("-", "+").replaceAll("_", "/") + "===".slice((input.length + 3) % 4);
  return Buffer.from(padded, "base64");
}

function sign(dataB64: string) {
  return base64UrlEncode(crypto.createHmac("sha256", getSessionSecret()).update(dataB64).digest());
}

function getCookie(req: Pick<http.IncomingMessage, "headers">, name: string) {
  const header = req.headers.cookie;
  if (!header) return null;
  const parts = header.split(";").map((p) => p.trim());
  for (const part of parts) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx);
    const v = part.slice(idx + 1);
    if (k === name) {
      try {
        return decodeURIComponent(v);
      } catch {
        return null;
      }
    }
  }
  return null;
}

const COOKIE_NAME = "ff_session";
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export function setSessionCookie(res: Response, user: SessionUser) {
  const payload: SessionPayload = {
    uid: user.id,
    exp: Date.now() + ONE_DAY_MS,
    nonce: crypto.randomBytes(12).toString("hex")
  };

  const dataB64 = base64UrlEncode(Buffer.from(JSON.stringify(payload), "utf8"));
  const token = `${dataB64}.${sign(dataB64)}`;

  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: isCookieSecure(),
    maxAge: ONE_DAY_MS,
    path: "/"
  });
}

export function clearSessionCookie(res: Response) {
  res.cookie(COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: isCookieSecure(),
    maxAge: 0,
    path: "/"
  });
}

export function readSessionUser(req: Pick<http.IncomingMessage, "headers">): SessionUser | null {
  const token = getCookie(req, COOKIE_NAME);
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [dataB64, sig] = parts;
  if (!dataB64 || !sig) return null;

  const expectedSig = sign(dataB64);
  const sigBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(base64UrlDecode(dataB64).toString("utf8")) as SessionPayload;
    if (typeof payload.uid !== "string") return null;
    if (typeof payload.exp !== "number") return null;
    if (payload.exp < Date.now()) return null;
    return { id: payload.uid };
  } catch {
    return null;
  }
}
