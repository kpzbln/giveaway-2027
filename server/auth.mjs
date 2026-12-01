import crypto from "node:crypto";

const COOKIE_NAMES = {
  admin: "giveaway_admin_session",
  recipient: "giveaway_recipient_session",
  legacy: "giveaway_session",
};
const MAX_AGE = 60 * 60 * 24 * 30;

export function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password, stored) {
  const [salt, expected] = String(stored || "").split(":");
  if (!salt || !expected) return false;
  const actual = crypto.scryptSync(password, salt, 64).toString("hex");
  return crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}

export function sessionCookie(role, config) {
  const payload = Buffer.from(JSON.stringify({ role, expiresAt: Date.now() + MAX_AGE * 1000 })).toString("base64url");
  const signature = crypto.createHmac("sha256", config.sessionSecret).update(payload).digest("base64url");
  const secure = config.isProduction ? "; Secure" : "";
  const path = role === "admin" ? "/api/admin" : "/";
  return [
    `${COOKIE_NAMES[role]}=${payload}.${signature}; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE}${secure}`,
    `${COOKIE_NAMES.legacy}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
  ];
}

export function clearSessionCookie() {
  return [
    `${COOKIE_NAMES.admin}=; Path=/api/admin; HttpOnly; SameSite=Lax; Max-Age=0`,
    `${COOKIE_NAMES.recipient}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
    `${COOKIE_NAMES.legacy}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
  ];
}

export function roleFromRequest(request, config) {
  const cookies = new Map((request.headers.cookie || "").split(";").map((part) => part.trim().split("=")).filter(([name, value]) => name && value));
  for (const [role, name] of [["admin", COOKIE_NAMES.admin], ["recipient", COOKIE_NAMES.recipient]]) {
    const value = cookies.get(name);
    if (!value) continue;
    const [payload, signature] = value.split(".");
    if (!payload || !signature) continue;
    const expected = crypto.createHmac("sha256", config.sessionSecret).update(payload).digest("base64url");
    if (signature.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) continue;
    try {
      const session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      if (session.expiresAt <= Date.now()) continue;
      return role;
    } catch {
      continue;
    }
  }
  return null;
}

export function hashCode(code, config) {
  const normalized = normalizeCode(code);
  return crypto.createHmac("sha256", config.sessionSecret).update(normalized).digest("hex");
}

export function normalizeCode(code) {
  return String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function codeHint(code) {
  const normalized = normalizeCode(code);
  return normalized.slice(-4).padStart(4, "•");
}
