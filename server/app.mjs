import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { contentRoot, projectRoot, adminRoot, publicRoot, readConfig } from "./config.mjs";
import { createDatabase, readCatalog } from "./db.mjs";
import { clearSessionCookie, normalizeCode, roleFromRequest, sessionCookie } from "./auth.mjs";

const MIME_TYPES = { ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json; charset=utf-8", ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg" };
class ClientError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

export async function createApp(overrides = {}) {
  const config = { ...readConfig(), ...overrides };
  const catalog = await readCatalog();
  for (const gift of catalog.gifts) {
    gift.revision = createHash("sha256").update(await fs.readFile(path.resolve(projectRoot, gift.image))).digest("hex").slice(0, 16);
  }
  const db = await createDatabase(config, catalog);
  const attempts = { login: new Map(), redeem: new Map() };
  const server = http.createServer((request, response) => handleRequest(request, response, db, config, catalog, attempts));
  return { server, db, config, catalog };
}

async function handleRequest(request, response, db, config, catalog, attempts) {
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  try {
    if (url.pathname.startsWith("/api/")) return await handleApi(request, response, url, db, config, catalog, attempts);
    if (!["GET", "HEAD"].includes(request.method)) return sendJson(response, 405, { error: "Метод не поддерживается" });
    if (url.pathname === "/" || url.pathname === "/index.html") return serveFile(request, response, path.join(publicRoot, "index.html"), publicRoot);
    if (url.pathname === "/admin" || url.pathname === "/admin/") return serveFile(request, response, path.join(adminRoot, "index.html"), adminRoot);
    const base = url.pathname.startsWith("/admin/") ? adminRoot : publicRoot;
    const relative = url.pathname.replace(/^\/admin\//, "/").replace(/^\//, "");
    return serveFile(request, response, path.join(base, relative), base);
  } catch (error) {
    if (!(error instanceof ClientError)) console.error(error);
    return sendJson(response, error instanceof ClientError ? error.status : 500, { error: error instanceof ClientError ? error.message : "Внутренняя ошибка сервера" });
  }
}

async function handleApi(request, response, url, db, config, catalog, attempts) {
  if (url.pathname === "/api/login" && request.method === "POST") {
    const body = await readJson(request);
    const role = body.role === "admin" ? "admin" : "recipient";
    const key = `${role}:${clientIp(request)}`;
    enforceRateLimit(attempts.login, key, 8, 15 * 60 * 1000, "Слишком много попыток входа");
    const password = role === "admin" ? config.adminPassword : config.recipientPassword;
    if (body.password !== password) {
      recordFailedAttempt(attempts.login, key);
      return sendJson(response, 401, { error: "Неверный пароль" });
    }
    attempts.login.delete(key);
    writeAuditSafe(db, "login", "user", role, { ip: clientIp(request) });
    response.setHeader("Set-Cookie", sessionCookie(role, config));
    return sendJson(response, 200, { role });
  }
  if (url.pathname === "/api/logout" && request.method === "POST") {
    response.setHeader("Set-Cookie", clearSessionCookie());
    return sendJson(response, 200, { ok: true });
  }
  const role = roleFromRequest(request, config);
  enforceSameOrigin(request);
  if (url.pathname === "/api/visit" && request.method === "POST") {
    if (role !== "recipient") return sendJson(response, 403, { error: "Недостаточно прав" });
    const now = new Date();
    const ip = clientIp(request);
    // A refresh or a pair of foreground events is one visit, not several.
    db.prepare(`INSERT INTO visits (ip, visited_at)
      SELECT ?, ? WHERE NOT EXISTS (
        SELECT 1 FROM visits WHERE ip = ? AND visited_at >= ?
      )`).run(ip, now.toISOString(), ip, new Date(now.getTime() - 30_000).toISOString());
    return sendJson(response, 200, { ok: true });
  }
  if (url.pathname === "/api/state" && request.method === "GET") {
    if (role !== "recipient" && role !== "admin") return sendJson(response, 401, { error: "Требуется вход" });
    return sendJson(response, 200, buildState(db, config, catalog, new Date(), role));
  }
  if (url.pathname === "/api/select" && request.method === "POST") {
    if (role !== "recipient") return sendJson(response, 403, { error: "Недостаточно прав" });
    return sendJson(response, 200, selectGift(db, await readJson(request)));
  }
  if (url.pathname === "/api/redeem" && request.method === "POST") {
    if (role !== "recipient") return sendJson(response, 403, { error: "Недостаточно прав" });
    const body = await readJson(request);
    const key = clientIp(request);
    enforceRateLimit(attempts.redeem, key, 12, 15 * 60 * 1000, "Слишком много попыток ввода кода");
    try {
      return sendJson(response, 200, redeemCode(db, catalog, body));
    } catch (error) {
      if (error instanceof ClientError) recordFailedAttempt(attempts.redeem, key);
      throw error;
    }
  }
  if (url.pathname === "/api/admin/overview" && request.method === "GET") {
    if (role !== "admin") return sendJson(response, 403, { error: "Недостаточно прав" });
    return sendJson(response, 200, buildAdminOverview(db, config, catalog, new Date()));
  }
  if (url.pathname === "/api/admin/reset-progress" && request.method === "POST") {
    if (role !== "admin") return sendJson(response, 403, { error: "Недостаточно прав" });
    const body = await readJson(request);
    if (body.confirm !== true) throw new ClientError("Подтверди сброс прогресса");
    const { changes } = db.prepare("DELETE FROM gift_states").run();
    writeAuditSafe(db, "reset_progress", "user", "recipient", { selections: changes });
    return sendJson(response, 200, { ok: true });
  }
  if (/^\/api\/gifts\/\d+$/.test(url.pathname) && ["GET", "HEAD"].includes(request.method)) {
    if (role !== "recipient" && role !== "admin") return sendJson(response, 401, { error: "Требуется вход" });
    const number = Number(url.pathname.split("/").pop());
    const gift = db.prepare("SELECT * FROM gifts WHERE number = ?").get(number);
    if (!gift) return sendJson(response, 404, { error: "Подарок не найден" });
    if (role === "recipient" && !db.prepare("SELECT 1 FROM gift_states WHERE gift_number = ? AND status = 'redeemed'").get(number)) return sendJson(response, 403, { error: "Подарок ещё не открыт" });
    return serveFile(request, response, path.resolve(projectRoot, gift.image_path), contentRoot);
  }
  return sendJson(response, 404, { error: "Маршрут не найден" });
}

function buildState(db, config, catalog, now, role) {
  const gifts = db.prepare("SELECT g.*, x.selected_at, x.status FROM gifts g LEFT JOIN gift_states x ON x.gift_number = g.number ORDER BY g.number").all();
  const selections = db.prepare(`SELECT s.slot_date, s.opens_at, x.selected_at, x.status, x.redeemed_at, x.gift_number FROM slots s LEFT JOIN gift_states x ON x.slot_id = s.id ORDER BY s.slot_date`).all();
  return {
    serverNow: now.toISOString(),
    season: { year: config.seasonYear, timezone: config.timezone },
    gifts: gifts.map((gift) => {
      const selected = Boolean(gift.selected_at);
      const redeemed = gift.status === "redeemed";
      const revealClue = role === "admin" || selected;
      return {
        number: gift.number, selected, redeemed,
        clueTitle: revealClue ? gift.clue_title : undefined,
        clueText: revealClue ? gift.clue_text : undefined,
        title: role === "admin" || redeemed ? gift.title : undefined,
        details: role === "admin" || redeemed ? gift.details : undefined,
        image: redeemed ? giftImage(catalog, gift.number) : undefined,
      };
    }),
    slots: selections.map((slot) => ({ ...slot, state: slot.status ? (slot.status === "redeemed" ? "redeemed" : "selected") : (new Date(slot.opens_at) <= now ? "available" : "locked") })),
  };
}

function giftImage(catalog, number) {
  return `/api/gifts/${number}?v=${catalog.gifts.find((gift) => gift.number === number).revision}`;
}

function buildAdminOverview(db, config, catalog, now) {
  const codes = new Map(catalog.gifts.map((gift) => [gift.number, gift.code]));
  const gifts = db.prepare(`SELECT g.*, x.gift_number AS selection_id, s.slot_date, x.selected_at, x.status, x.redeemed_at FROM gifts g LEFT JOIN gift_states x ON x.gift_number = g.number LEFT JOIN slots s ON s.id = x.slot_id ORDER BY g.number`).all();
  for (const gift of gifts) {
    gift.code_value = codes.get(gift.number) || null;
    gift.activated = Boolean(gift.redeemed_at || gift.status === "redeemed");
  }
  const visits = {
    total: db.prepare("SELECT COUNT(*) AS count FROM visits").get().count,
    items: db.prepare("SELECT id, ip, visited_at FROM visits ORDER BY visited_at DESC, id DESC LIMIT 100").all(),
  };
  return { serverNow: now.toISOString(), season: { year: config.seasonYear, timezone: config.timezone }, gifts, visits };
}

function clientIp(request) {
  const peer = (request.socket.remoteAddress || "").replace(/^::ffff:/, "");
  // Caddy is on the same host. Ignore forwarded headers on direct external connections.
  if (peer === "127.0.0.1" || peer === "::1") {
    const forwarded = request.headers["x-forwarded-for"]?.split(",").at(-1)?.trim().replace(/^::ffff:/, "");
    if (isIP(forwarded || "")) return forwarded;
  }
  return isIP(peer) ? peer : "неизвестен";
}

function selectGift(db, body) {
  const now = new Date();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.slotDate || ""))) throw new ClientError("Некорректная дата");
  db.exec("BEGIN IMMEDIATE");
  try {
    const slot = db.prepare("SELECT * FROM slots WHERE slot_date = ?").get(body.slotDate);
    if (!slot) throw new ClientError("Слот не найден");
    if (new Date(slot.opens_at) > now) throw new ClientError("Этот выбор ещё закрыт");
    if (db.prepare("SELECT 1 FROM gift_states WHERE slot_id = ?").get(slot.id)) throw new ClientError("Для этого дня подарок уже выбран");
    const gift = db.prepare("SELECT * FROM gifts WHERE number = ?").get(Number(body.giftNumber));
    if (!gift) throw new ClientError("Подарок не найден");
    if (db.prepare("SELECT 1 FROM gift_states WHERE gift_number = ?").get(gift.number)) throw new ClientError("Этот подарок уже выбран");
    db.prepare("INSERT INTO gift_states (gift_number, slot_id, selected_at) VALUES (?, ?, ?)").run(gift.number, slot.id, now.toISOString());
    writeAudit(db, "select_gift", "selection", gift.number, { slotDate: slot.slot_date, giftNumber: gift.number });
    db.exec("COMMIT");
    return { ok: true, slotDate: slot.slot_date, giftNumber: gift.number };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function redeemCode(db, catalog, body) {
  const now = new Date();
  db.exec("BEGIN IMMEDIATE");
  try {
    const normalized = normalizeCode(body.code);
    if (!/^\d{6}$/.test(normalized)) throw new ClientError("Введи шестизначный код");
    const gift = catalog.gifts.find((item) => normalizeCode(item.code) === normalized);
    if (!gift) throw new ClientError("Код не найден");
    const selection = db.prepare("SELECT s.gift_number AS selection_id, s.status, g.* FROM gift_states s JOIN gifts g ON g.number = s.gift_number WHERE g.number = ?").get(gift.number);
    if (!selection) throw new ClientError("Сначала выбери этот подарок на сайте");
    if (selection.status === "redeemed") throw new ClientError("Этот подарок уже открыт");
    const updated = db.prepare("UPDATE gift_states SET status = 'redeemed', redeemed_at = ? WHERE gift_number = ? AND status != 'redeemed'").run(now.toISOString(), selection.selection_id);
    if (Number(updated.changes) !== 1) throw new ClientError("Этот подарок уже открыт");
    writeAudit(db, "redeem_gift_code", "selection", selection.selection_id, { giftNumber: selection.number });
    db.exec("COMMIT");
    return { ok: true, gift: { number: selection.number, title: selection.title, details: selection.details, image: giftImage(catalog, selection.number) } };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function writeAudit(db, action, entityType, entityId, details) {
  db.prepare("INSERT INTO audit_log (action, entity_type, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?)").run(action, entityType, entityId == null ? null : String(entityId), JSON.stringify(details || {}), new Date().toISOString());
}

function writeAuditSafe(db, action, entityType, entityId, details) {
  try { writeAudit(db, action, entityType, entityId, details); } catch { /* audit failure must not block login */ }
}

function enforceRateLimit(store, key, max, windowMs, message) {
  const now = Date.now();
  const attempts = (store.get(key) || []).filter((timestamp) => timestamp > now - windowMs);
  if (attempts.length >= max) throw new ClientError(message, 429);
  if (attempts.length) store.set(key, attempts);
  else store.delete(key);
}

function recordFailedAttempt(store, key) {
  const attempts = store.get(key) || [];
  attempts.push(Date.now());
  store.set(key, attempts);
}

function enforceSameOrigin(request) {
  if (!request.headers.origin) return;
  const origin = new URL(request.headers.origin);
  if (origin.host !== request.headers.host) throw new ClientError("Запрос отклонён", 403);
}

async function readJson(request) {
  let raw = "";
  for await (const chunk of request) {
    raw += chunk;
    if (raw.length > 64 * 1024) throw new ClientError("Слишком большой запрос");
  }
  try {
    const body = raw ? JSON.parse(raw) : {};
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new ClientError("Некорректный JSON");
  }
}

async function serveFile(request, response, filePath, root) {
  const absoluteRoot = path.resolve(root);
  const absoluteFile = path.resolve(filePath);
  if (absoluteFile !== absoluteRoot && !absoluteFile.startsWith(`${absoluteRoot}${path.sep}`)) return sendJson(response, 403, { error: "Доступ запрещён" });
  try {
    const data = await fs.readFile(absoluteFile);
    const etag = `"${createHash("sha256").update(data).digest("hex")}"`;
    const version = new URL(request.url, "http://localhost").searchParams.get("v");
    const immutable = /^\/api\/gifts\//.test(request.url) && version === etag.slice(1, 17);
    const headers = { "Content-Type": MIME_TYPES[path.extname(absoluteFile).toLowerCase()] || "application/octet-stream", "Cache-Control": immutable ? "private, max-age=31536000, immutable" : "private, no-cache", ETag: etag, "X-Content-Type-Options": "nosniff" };
    if (request.headers["if-none-match"]?.split(",").map((value) => value.trim()).includes(etag)) {
      response.writeHead(304, headers);
      return response.end();
    }
    response.writeHead(200, { ...headers, "Content-Length": data.length });
    return response.end(request.method === "HEAD" ? undefined : data);
  } catch {
    return sendJson(response, 404, { error: "Файл не найден" });
  }
}

function sendJson(response, status, payload) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(payload));
}
