import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { randomBytes, randomInt } from "node:crypto";
import { contentRoot, adminRoot, publicRoot, readConfig, seasonDates } from "./config.mjs";
import { createDatabase, readSetting } from "./db.mjs";
import { clearSessionCookie, codeHint, hashCode, roleFromRequest, sessionCookie } from "./auth.mjs";

const MIME_TYPES = { ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg" };
class ClientError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
const loginAttempts = new Map();
const redeemAttempts = new Map();

export async function createApp(overrides = {}) {
  const config = { ...readConfig(), ...overrides };
  const db = await createDatabase(config);
  const server = http.createServer((request, response) => handleRequest(request, response, db, config));
  return { server, db, config };
}

async function handleRequest(request, response, db, config) {
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  try {
    if (url.pathname.startsWith("/api/")) return await handleApi(request, response, url, db, config);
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

async function handleApi(request, response, url, db, config) {
  if (url.pathname === "/api/login" && request.method === "POST") {
    enforceRateLimit(loginAttempts, request.socket.remoteAddress || "unknown", 8, 15 * 60 * 1000, "Слишком много попыток входа");
    const body = await readJson(request);
    const role = body.role === "admin" ? "admin" : "recipient";
    const password = role === "admin" ? config.adminPassword : config.recipientPassword;
    if (body.password !== password) return sendJson(response, 401, { error: "Неверный пароль" });
    loginAttempts.delete(request.socket.remoteAddress || "unknown");
    response.setHeader("Set-Cookie", sessionCookie(role, config));
    return sendJson(response, 200, { role });
  }
  if (url.pathname === "/api/logout" && request.method === "POST") {
    response.setHeader("Set-Cookie", clearSessionCookie());
    return sendJson(response, 200, { ok: true });
  }
  const role = roleFromRequest(request, config);
  if (url.pathname === "/api/state" && request.method === "GET") {
    if (role !== "recipient" && role !== "admin") return sendJson(response, 401, { error: "Требуется вход" });
    return sendJson(response, 200, buildState(db, config, new Date(), role));
  }
  if (url.pathname === "/api/select" && request.method === "POST") {
    if (role !== "recipient") return sendJson(response, 403, { error: "Недостаточно прав" });
    return sendJson(response, 200, selectGift(db, config, await readJson(request), "manual"));
  }
  if (url.pathname === "/api/select-random" && request.method === "POST") {
    if (role !== "recipient") return sendJson(response, 403, { error: "Недостаточно прав" });
    const body = await readJson(request);
    return sendJson(response, 200, selectGift(db, config, { slotDate: body.slotDate }, "random"));
  }
  if (url.pathname === "/api/redeem" && request.method === "POST") {
    if (role !== "recipient") return sendJson(response, 403, { error: "Недостаточно прав" });
    enforceRateLimit(redeemAttempts, request.socket.remoteAddress || "unknown", 12, 15 * 60 * 1000, "Слишком много попыток ввода кода");
    return sendJson(response, 200, redeemCode(db, config, await readJson(request)));
  }
  if (url.pathname === "/api/admin/overview" && request.method === "GET") {
    if (role !== "admin") return sendJson(response, 403, { error: "Недостаточно прав" });
    return sendJson(response, 200, buildAdminOverview(db, config, new Date()));
  }
  if (url.pathname === "/api/admin/generate-codes" && request.method === "POST") {
    if (role !== "admin") return sendJson(response, 403, { error: "Недостаточно прав" });
    const generated = generateCodes(db, config);
    writeAudit(db, "generate_codes", "codes", null, { count: generated.length });
    return sendJson(response, 200, { ok: true, codes: generated });
  }
  if (url.pathname === "/api/admin/batches" && request.method === "POST") {
    if (role !== "admin") return sendJson(response, 403, { error: "Недостаточно прав" });
    const batch = createBatch(db, await readJson(request));
    writeAudit(db, "create_batch", "delivery_batch", batch.id, batch);
    return sendJson(response, 200, { ok: true, batch });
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
    if (role === "recipient" && !db.prepare("SELECT 1 FROM selections WHERE gift_id = (SELECT id FROM gifts WHERE number = ?) AND status = 'redeemed'").get(number)) return sendJson(response, 403, { error: "Подарок ещё не открыт" });
    return serveFile(response, path.resolve(path.join(contentRoot, gift.image_path.replace(/^content[\\/]/, ""))), contentRoot);
  }
  return sendJson(response, 404, { error: "Маршрут не найден" });
}

function buildState(db, config, now, role) {
  const gifts = db.prepare("SELECT * FROM gifts ORDER BY number").all();
  const selections = db.prepare(`SELECT s.slot_date, s.opens_at, x.selected_at, x.status, x.delivery_status, x.redeemed_at, g.number AS gift_number FROM slots s LEFT JOIN selections x ON x.slot_id = s.id LEFT JOIN gifts g ON g.id = x.gift_id ORDER BY s.slot_date`).all();
  const mainGift = JSON.parse(readSetting(db, "main_gift") || "null");
  const mainCode = db.prepare("SELECT redeemed_at FROM codes WHERE is_main = 1").get();
  return {
    serverNow: now.toISOString(),
    season: { year: config.seasonYear, timezone: config.timezone },
    gifts: gifts.map((gift) => ({ number: gift.number, clueTitle: gift.clue_title, clueText: gift.clue_text, selected: Boolean(db.prepare("SELECT 1 FROM selections WHERE gift_id = ?").get(gift.id)), redeemed: Boolean(db.prepare("SELECT 1 FROM selections WHERE gift_id = ? AND status = 'redeemed'").get(gift.id)), title: role === "admin" ? gift.title : undefined, details: role === "admin" ? gift.details : undefined })),
    slots: selections.map((slot) => ({ ...slot, state: slot.status || (new Date(slot.opens_at) <= now ? "available" : "locked") })),
    mainGift: { ...mainGift, state: mainCode?.redeemed_at ? "redeemed" : now >= seasonDates(config).mainOpenAt ? "available" : "locked", redeemedAt: mainCode?.redeemed_at || null },
  };
}

function buildAdminOverview(db, config, now) {
  const gifts = db.prepare(`SELECT g.*, x.id AS selection_id, s.slot_date, x.selected_at, x.status, x.delivery_status, x.redeemed_at, c.redeemed_at AS code_redeemed_at, c.code_hint, b.id AS batch_id, b.label AS batch_label FROM gifts g LEFT JOIN selections x ON x.gift_id = g.id LEFT JOIN slots s ON s.id = x.slot_id LEFT JOIN codes c ON c.gift_id = g.id LEFT JOIN delivery_batch_items bi ON bi.selection_id = x.id LEFT JOIN delivery_batches b ON b.id = bi.batch_id ORDER BY g.number`).all();
  const batches = db.prepare(`SELECT b.id, b.label, b.created_at, b.status, COUNT(bi.selection_id) AS item_count FROM delivery_batches b LEFT JOIN delivery_batch_items bi ON bi.batch_id = b.id GROUP BY b.id ORDER BY b.created_at DESC`).all();
  return { serverNow: now.toISOString(), season: { year: config.seasonYear, timezone: config.timezone }, gifts, batches, mainGift: JSON.parse(readSetting(db, "main_gift") || "null"), mainCode: db.prepare("SELECT code_hint, redeemed_at FROM codes WHERE is_main = 1").get() || null };
}

function selectGift(db, config, body, mode) {
  const now = new Date();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.slotDate || ""))) throw new ClientError("Некорректная дата");
  db.exec("BEGIN IMMEDIATE");
  try {
    const slot = db.prepare("SELECT * FROM slots WHERE slot_date = ?").get(body.slotDate);
    if (!slot) throw new ClientError("Слот не найден");
    if (new Date(slot.opens_at) > now) throw new ClientError("Этот выбор ещё закрыт");
    if (db.prepare("SELECT 1 FROM selections WHERE slot_id = ?").get(slot.id)) throw new ClientError("Для этого дня подарок уже выбран");
    let gift;
    if (mode === "random") {
      const free = db.prepare("SELECT * FROM gifts WHERE id NOT IN (SELECT gift_id FROM selections)").all();
      if (!free.length) throw new ClientError("Свободных подарков больше нет");
      gift = free[randomInt(free.length)];
    } else {
      gift = db.prepare("SELECT * FROM gifts WHERE number = ?").get(Number(body.giftNumber));
      if (!gift) throw new ClientError("Подарок не найден");
      if (db.prepare("SELECT 1 FROM selections WHERE gift_id = ?").get(gift.id)) throw new ClientError("Этот подарок уже выбран");
    }
    const result = db.prepare("INSERT INTO selections (slot_id, gift_id, selected_at, mode) VALUES (?, ?, ?, ?)").run(slot.id, gift.id, now.toISOString(), mode);
    db.exec("COMMIT");
    writeAudit(db, "select_gift", "selection", result.lastInsertRowid, { slotDate: slot.slot_date, giftNumber: gift.number, mode });
    return { ok: true, slotDate: slot.slot_date, giftNumber: gift.number, mode };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function redeemCode(db, config, body) {
  const code = db.prepare("SELECT * FROM codes WHERE code_hash = ?").get(hashCode(body.code, config));
  if (!code) throw new ClientError("Код не найден");
  if (code.redeemed_at) throw new ClientError("Этот код уже использован");
  const now = new Date();
  if (code.is_main) {
    const openAt = seasonDates(config).mainOpenAt;
    if (now < openAt) throw new ClientError("Главный подарок ещё закрыт");
    db.prepare("UPDATE codes SET redeemed_at = ? WHERE id = ?").run(now.toISOString(), code.id);
    writeAudit(db, "redeem_main_code", "code", code.id, {});
    return { ok: true, mainGift: JSON.parse(readSetting(db, "main_gift") || "null") };
  }
  const selection = db.prepare("SELECT s.id, s.status, g.* FROM selections s JOIN gifts g ON g.id = s.gift_id WHERE s.gift_id = ?").get(code.gift_id);
  if (!selection) throw new ClientError("Сначала выбери этот подарок на сайте");
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE codes SET redeemed_at = ? WHERE id = ?").run(now.toISOString(), code.id);
    db.prepare("UPDATE selections SET status = 'redeemed', redeemed_at = ? WHERE id = ?").run(now.toISOString(), selection.id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  writeAudit(db, "redeem_gift_code", "selection", selection.id, { giftNumber: selection.number });
  return { ok: true, gift: { number: selection.number, title: selection.title, details: selection.details, image: `/api/gifts/${selection.number}` } };
}

function generateCodes(db, config) {
  const generated = [];
  const insert = db.prepare("INSERT INTO codes (code_hash, code_hint, gift_id, is_main) VALUES (?, ?, ?, ?)");
  for (const gift of db.prepare("SELECT id, number FROM gifts ORDER BY number").all()) {
    if (db.prepare("SELECT 1 FROM codes WHERE gift_id = ?").get(gift.id)) continue;
    const code = makeCode("GFT", db, config);
    insert.run(hashCode(code, config), codeHint(code), gift.id, 0);
    generated.push({ type: "gift", number: gift.number, code });
  }
  if (!db.prepare("SELECT 1 FROM codes WHERE is_main = 1").get()) {
    const code = makeCode("MAIN", db, config);
    insert.run(hashCode(code, config), codeHint(code), null, 1);
    generated.push({ type: "main", code });
  }
  return generated;
}

function makeCode(prefix, db, config) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  for (;;) {
    const part = () => Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join("");
    const code = `${prefix}-${part()}-${part()}`;
    if (!db.prepare("SELECT 1 FROM codes WHERE code_hash = ?").get(hashCode(code, config))) return code;
  }
}

function createBatch(db, body) {
  const label = String(body.label || "").trim();
  const selectionIds = [...new Set((Array.isArray(body.selectionIds) ? body.selectionIds : []).map(Number).filter(Number.isInteger))];
  if (!label) throw new ClientError("Укажи название партии");
  if (!selectionIds.length) throw new ClientError("Выбери хотя бы один подарок");
  db.exec("BEGIN IMMEDIATE");
  try {
    const now = new Date().toISOString();
    const batch = db.prepare("INSERT INTO delivery_batches (label, created_at) VALUES (?, ?)").run(label, now);
    const insert = db.prepare("INSERT INTO delivery_batch_items (batch_id, selection_id) VALUES (?, ?)");
    const update = db.prepare("UPDATE selections SET delivery_status = 'packed' WHERE id = ? AND status != 'redeemed'");
    for (const selectionId of selectionIds) {
      if (!db.prepare("SELECT 1 FROM selections WHERE id = ?").get(selectionId)) throw new ClientError(`Выбор ${selectionId} не найден`);
      insert.run(batch.lastInsertRowid, selectionId);
      update.run(selectionId);
    }
    db.exec("COMMIT");
    return { id: Number(batch.lastInsertRowid), label, selectionIds };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function updateDeliveryStatus(db, selectionId, status) {
  if (!["pending", "packed", "delivered"].includes(status)) throw new ClientError("Некорректный статус передачи");
  const selection = db.prepare("SELECT id FROM selections WHERE id = ?").get(selectionId);
  if (!selection) throw new ClientError("Выбор не найден");
  db.prepare("UPDATE selections SET delivery_status = ? WHERE id = ?").run(status, selectionId);
  return { selectionId, status };
}

function writeAudit(db, action, entityType, entityId, details) {
  db.prepare("INSERT INTO audit_log (action, entity_type, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?)").run(action, entityType, entityId == null ? null : String(entityId), JSON.stringify(details || {}), new Date().toISOString());
}

function enforceRateLimit(store, key, max, windowMs, message) {
  const now = Date.now();
  const attempts = (store.get(key) || []).filter((timestamp) => timestamp > now - windowMs);
  if (attempts.length >= max) throw new ClientError(message, 429);
  attempts.push(now);
  store.set(key, attempts);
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
