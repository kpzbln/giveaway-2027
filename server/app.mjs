import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { randomInt } from "node:crypto";
import { contentRoot, adminRoot, publicRoot, readConfig, seasonDates } from "./config.mjs";
import { createDatabase, readCatalog, readSetting } from "./db.mjs";
import { clearSessionCookie, codeHint, hashCode, normalizeCode, roleFromRequest, sessionCookie } from "./auth.mjs";

const MIME_TYPES = { ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json; charset=utf-8", ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg" };
class ClientError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
const loginAttempts = new Map();
const redeemAttempts = new Map();

export async function createApp(overrides = {}) {
  const config = { ...readConfig(), ...overrides };
  const catalog = await readCatalog();
  const db = await createDatabase(config);
  const server = http.createServer((request, response) => handleRequest(request, response, db, config, catalog));
  return { server, db, config, catalog };
}

async function handleRequest(request, response, db, config, catalog) {
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  try {
    if (url.pathname.startsWith("/api/")) return await handleApi(request, response, url, db, config, catalog);
    if (request.method !== "GET") return sendJson(response, 405, { error: "Метод не поддерживается" });
    if (url.pathname === "/" || url.pathname === "/index.html") return serveFile(response, path.join(publicRoot, "index.html"), publicRoot);
    if (url.pathname === "/admin" || url.pathname === "/admin/") return serveFile(response, path.join(adminRoot, "index.html"), adminRoot);
    const base = url.pathname.startsWith("/admin/") ? adminRoot : publicRoot;
    const relative = url.pathname.replace(/^\/admin\//, "/").replace(/^\//, "");
    return serveFile(response, path.join(base, relative), base);
  } catch (error) {
    if (!(error instanceof ClientError)) console.error(error);
    return sendJson(response, error instanceof ClientError ? error.status : 500, { error: error instanceof ClientError ? error.message : "Внутренняя ошибка сервера" });
  }
}

async function handleApi(request, response, url, db, config, catalog) {
  if (url.pathname === "/api/login" && request.method === "POST") {
    enforceRateLimit(loginAttempts, request.socket.remoteAddress || "unknown", 8, 15 * 60 * 1000, "Слишком много попыток входа");
    const body = await readJson(request);
    const role = body.role === "admin" ? "admin" : "recipient";
    const password = role === "admin" ? config.adminPassword : config.recipientPassword;
    if (body.password !== password) return sendJson(response, 401, { error: "Неверный пароль" });
    loginAttempts.delete(request.socket.remoteAddress || "unknown");
    writeAuditSafe(db, "login", "user", role, { ip: request.socket.remoteAddress || null });
    response.setHeader("Set-Cookie", sessionCookie(role, config));
    return sendJson(response, 200, { role });
  }
  if (url.pathname === "/api/logout" && request.method === "POST") {
    response.setHeader("Set-Cookie", clearSessionCookie());
    return sendJson(response, 200, { ok: true });
  }
  const role = roleFromRequest(request, config);
  enforceSameOrigin(request);
  if (url.pathname === "/api/state" && request.method === "GET") {
    if (role !== "recipient" && role !== "admin") return sendJson(response, 401, { error: "Требуется вход" });
    return sendJson(response, 200, buildState(db, config, catalog, new Date(), role));
  }
  if (url.pathname === "/api/select" && request.method === "POST") {
    if (role !== "recipient") return sendJson(response, 403, { error: "Недостаточно прав" });
    return sendJson(response, 200, selectGift(db, config, await readJson(request), "manual"));
  }
  if (url.pathname === "/api/redeem" && request.method === "POST") {
    if (role !== "recipient") return sendJson(response, 403, { error: "Недостаточно прав" });
    enforceRateLimit(redeemAttempts, request.socket.remoteAddress || "unknown", 12, 15 * 60 * 1000, "Слишком много попыток ввода кода");
    return sendJson(response, 200, redeemCode(db, config, catalog, await readJson(request)));
  }
  if (url.pathname === "/api/admin/overview" && request.method === "GET") {
    if (role !== "admin") return sendJson(response, 403, { error: "Недостаточно прав" });
    return sendJson(response, 200, buildAdminOverview(db, config, catalog, new Date()));
  }
  if (url.pathname === "/api/admin/reset-progress" && request.method === "POST") {
    if (role !== "admin") return sendJson(response, 403, { error: "Недостаточно прав" });
    await readJson(request);
    resetProgress(db);
    return sendJson(response, 200, { ok: true });
  }
  if (url.pathname === "/api/admin/generate-codes" && request.method === "POST") {
    if (role !== "admin") return sendJson(response, 403, { error: "Недостаточно прав" });
    await readJson(request);
    const generated = generateMainCode(db, config);
    writeAudit(db, "generate_codes", "codes", null, { count: generated.length });
    return sendJson(response, 200, { ok: true, codes: generated });
  }
  const statusMatch = url.pathname.match(/^\/api\/admin\/selections\/(\d+)\/status$/);
  if (statusMatch && request.method === "POST") {
    if (role !== "admin") return sendJson(response, 403, { error: "Недостаточно прав" });
    const result = updateDeliveryStatus(db, Number(statusMatch[1]), (await readJson(request)).status);
    writeAudit(db, "update_delivery_status", "selection", result.selectionId, result);
    return sendJson(response, 200, { ok: true, ...result });
  }
  if (url.pathname.startsWith("/api/gifts/") && request.method === "GET") {
    if (role !== "recipient" && role !== "admin") return sendJson(response, 401, { error: "Требуется вход" });
    const number = Number(url.pathname.split("/").pop());
    const gift = db.prepare("SELECT * FROM gifts WHERE number = ?").get(number);
    if (!gift) return sendJson(response, 404, { error: "Подарок не найден" });
    if (role === "recipient" && !db.prepare("SELECT 1 FROM gift_states WHERE gift_number = ? AND status = 'redeemed'").get(number)) return sendJson(response, 403, { error: "Подарок ещё не открыт" });
    const relativeImage = gift.image_path.replaceAll("\\", "/").replace(/^\/?content\//, "");
    return serveFile(response, path.resolve(contentRoot, relativeImage), contentRoot);
  }
  return sendJson(response, 404, { error: "Маршрут не найден" });
}

function buildState(db, config, catalog, now, role) {
  const gifts = db.prepare("SELECT * FROM gifts ORDER BY number").all();
  const selections = db.prepare(`SELECT s.slot_date, s.opens_at, x.selected_at, x.status, x.delivery_status, x.redeemed_at, x.gift_number FROM slots s LEFT JOIN gift_states x ON x.slot_id = s.id ORDER BY s.slot_date`).all();
  const mainGift = JSON.parse(readSetting(db, "main_gift") || "null");
  const mainCode = db.prepare("SELECT redeemed_at FROM codes WHERE is_main = 1").get();
  return {
    serverNow: now.toISOString(),
    season: { year: config.seasonYear, timezone: config.timezone },
    gifts: gifts.map((gift) => { const redeemed = Boolean(db.prepare("SELECT 1 FROM gift_states WHERE gift_number = ? AND status = 'redeemed'").get(gift.number)); return { number: gift.number, clueTitle: gift.clue_title, clueText: gift.clue_text, selected: Boolean(db.prepare("SELECT 1 FROM gift_states WHERE gift_number = ?").get(gift.number)), redeemed, title: role === "admin" || redeemed ? gift.title : undefined, details: role === "admin" || redeemed ? gift.details : undefined, image: redeemed ? `/api/gifts/${gift.number}` : undefined }; }),
    slots: selections.map((slot) => ({ ...slot, state: slot.status || (new Date(slot.opens_at) <= now ? "available" : "locked") })),
    mainGift: { ...mainGift, state: mainCode?.redeemed_at ? "redeemed" : now >= seasonDates(config).mainOpenAt ? "available" : "locked", redeemedAt: mainCode?.redeemed_at || null },
  };
}

function buildAdminOverview(db, config, catalog, now) {
  const codes = new Map(catalog.gifts.map((gift) => [gift.number, gift.code]));
  const gifts = db.prepare(`SELECT g.*, x.gift_number AS selection_id, s.slot_date, x.selected_at, x.mode, x.status, x.delivery_status, x.redeemed_at FROM gifts g LEFT JOIN gift_states x ON x.gift_number = g.number LEFT JOIN slots s ON s.id = x.slot_id ORDER BY g.number`).all();
  for (const gift of gifts) {
    gift.code_value = codes.get(gift.number) || null;
    gift.code_hint = gift.code_value ? gift.code_value.slice(-4) : null;
    gift.activated = Boolean(gift.redeemed_at || gift.status === "redeemed");
  }
  return { serverNow: now.toISOString(), season: { year: config.seasonYear, timezone: config.timezone }, gifts, mainGift: JSON.parse(readSetting(db, "main_gift") || "null"), mainCode: db.prepare("SELECT code_hint, redeemed_at FROM codes WHERE is_main = 1").get() || null };
}

function selectGift(db, config, body) {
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
    const result = db.prepare("INSERT INTO gift_states (gift_number, slot_id, selected_at, mode) VALUES (?, ?, ?, 'manual')").run(gift.number, slot.id, now.toISOString());
    db.exec("COMMIT");
    writeAudit(db, "select_gift", "selection", result.lastInsertRowid, { slotDate: slot.slot_date, giftNumber: gift.number, mode: "manual" });
    return { ok: true, slotDate: slot.slot_date, giftNumber: gift.number, mode: "manual" };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function redeemCode(db, config, catalog, body) {
  const now = new Date();
  db.exec("BEGIN IMMEDIATE");
  try {
    const normalized = normalizeCode(body.code);
    const mainCode = db.prepare("SELECT * FROM codes WHERE is_main = 1").get();
    if (mainCode && hashCode(normalized, config) === mainCode.code_hash) {
      if (mainCode.redeemed_at) throw new ClientError("Этот код уже использован");
      if (now < seasonDates(config).mainOpenAt) throw new ClientError("Главный подарок ещё закрыт");
      const marked = db.prepare("UPDATE codes SET redeemed_at = ? WHERE id = ? AND redeemed_at IS NULL").run(now.toISOString(), mainCode.id);
      if (Number(marked.changes) !== 1) throw new ClientError("Этот код уже использован");
      db.exec("COMMIT");
      writeAudit(db, "redeem_main_code", "code", mainCode.id, {});
      return { ok: true, mainGift: JSON.parse(readSetting(db, "main_gift") || "null") };
    }
    const gift = catalog.gifts.find((item) => normalizeCode(item.code) === normalized);
    if (!gift) throw new ClientError("Код не найден");
    const selection = db.prepare("SELECT s.gift_number AS selection_id, s.status, g.* FROM gift_states s JOIN gifts g ON g.number = s.gift_number WHERE g.number = ?").get(gift.number);
    if (!selection) throw new ClientError("Сначала выбери этот подарок на сайте");
    if (selection.status === "redeemed") throw new ClientError("Этот подарок уже открыт");
    const updated = db.prepare("UPDATE gift_states SET status = 'redeemed', redeemed_at = ?, delivery_status = 'delivered' WHERE gift_number = ? AND status != 'redeemed'").run(now.toISOString(), selection.selection_id);
    if (Number(updated.changes) !== 1) throw new ClientError("Этот подарок уже открыт");
    db.exec("COMMIT");
    writeAudit(db, "redeem_gift_code", "selection", selection.selection_id, { giftNumber: selection.number });
    return { ok: true, gift: { number: selection.number, title: selection.title, details: selection.details, image: "/api/gifts/" + selection.number } };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function resetProgress(db) {
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec("DELETE FROM gift_states");
    db.exec("UPDATE codes SET redeemed_at = NULL WHERE is_main = 1");
    db.exec("DELETE FROM audit_log");
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function generateMainCode(db, config) {
  const generated = [];
  const insert = db.prepare("INSERT INTO codes (code_hash, code_hint, code_value, gift_id, is_main) VALUES (?, ?, ?, ?, ?)");
  if (!db.prepare("SELECT 1 FROM codes WHERE is_main = 1").get()) {
    const code = makeCode(db, config);
    insert.run(hashCode(code, config), codeHint(code), code, null, 1);
    generated.push({ type: "main", code });
  }
  return generated;
}

function makeCode(db, config) {
  for (;;) {
    const code = String(randomInt(1_000_000)).padStart(6, "0");
    if (!db.prepare("SELECT 1 FROM codes WHERE code_hash = ?").get(hashCode(code, config))) return code;
  }
}

function updateDeliveryStatus(db, selectionId, status) {
  if (!["pending", "packed", "delivered"].includes(status)) throw new ClientError("Некорректный статус передачи");
  const selection = db.prepare("SELECT gift_number FROM gift_states WHERE gift_number = ?").get(selectionId);
  if (!selection) throw new ClientError("Выбор не найден");
  db.prepare("UPDATE gift_states SET delivery_status = ? WHERE gift_number = ?").run(status, selectionId);
  return { selectionId, status };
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
  attempts.push(now);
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
  return raw ? JSON.parse(raw) : {};
}

async function serveFile(response, filePath, root) {
  const absoluteRoot = path.resolve(root);
  const absoluteFile = path.resolve(filePath);
  if (absoluteFile !== absoluteRoot && !absoluteFile.startsWith(`${absoluteRoot}${path.sep}`)) return sendJson(response, 403, { error: "Доступ запрещён" });
  try {
    const data = await fs.readFile(absoluteFile);
    response.writeHead(200, { "Content-Type": MIME_TYPES[path.extname(absoluteFile).toLowerCase()] || "application/octet-stream", "Cache-Control": "no-store" });
    return response.end(data);
  } catch {
    return sendJson(response, 404, { error: "Файл не найден" });
  }
}

function sendJson(response, status, payload) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(payload));
}
