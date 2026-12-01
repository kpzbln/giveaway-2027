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
    const body = await readJson(request);
    const generated = generateCodes(db, config, Boolean(body.rotateUnused));
    writeAudit(db, "generate_codes", "codes", null, { count: generated.length });
    return sendJson(response, 200, { ok: true, codes: generated });
  }
  if (url.pathname === "/api/admin/batches" && request.method === "POST") {
    if (role !== "admin") return sendJson(response, 403, { error: "Недостаточно прав" });
    const batch = createBatch(db, await readJson(request));
    writeAudit(db, "create_batch", "delivery_batch", batch.id, batch);
    return sendJson(response, 200, { ok: true, batch });
  }
  const batchMatch = url.pathname.match(/^\/api\/admin\/batches\/(\d+)$/);
  if (batchMatch && request.method === "PUT") {
    if (role !== "admin") return sendJson(response, 403, { error: "Недостаточно прав" });
    const batch = updateBatch(db, Number(batchMatch[1]), await readJson(request));
    writeAudit(db, "update_batch", "delivery_batch", batch.id, batch);
    return sendJson(response, 200, { ok: true, batch });
  }
  if (batchMatch && request.method === "DELETE") {
    if (role !== "admin") return sendJson(response, 403, { error: "Недостаточно прав" });
    const batch = deleteBatch(db, Number(batchMatch[1]));
    writeAudit(db, "delete_batch", "delivery_batch", batch.id, batch);
    return sendJson(response, 200, { ok: true, batch });
  }
  if (url.pathname === "/api/admin/batches/deliver" && request.method === "POST") {
    if (role !== "admin") return sendJson(response, 403, { error: "Недостаточно прав" });
    const batch = deliverBatch(db, (await readJson(request)).batchId);
    writeAudit(db, "deliver_batch", "delivery_batch", batch.id, batch);
    return sendJson(response, 200, { ok: true, batch });
  }
  if (url.pathname === "/api/admin/export.csv" && request.method === "GET") {
    if (role !== "admin") return sendJson(response, 403, { error: "Недостаточно прав" });
    response.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": "attachment; filename=giveaway-gifts.csv", "Cache-Control": "no-store" });
    return response.end(exportCsv(db));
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
    gifts: gifts.map((gift) => { const redeemed = Boolean(db.prepare("SELECT 1 FROM selections WHERE gift_id = ? AND status = 'redeemed'").get(gift.id)); return { number: gift.number, clueTitle: gift.clue_title, clueText: gift.clue_text, selected: Boolean(db.prepare("SELECT 1 FROM selections WHERE gift_id = ?").get(gift.id)), redeemed, title: role === "admin" || redeemed ? gift.title : undefined, details: role === "admin" || redeemed ? gift.details : undefined, image: redeemed ? `/api/gifts/${gift.number}` : undefined }; }),
    slots: selections.map((slot) => ({ ...slot, state: slot.status || (new Date(slot.opens_at) <= now ? "available" : "locked") })),
    mainGift: { ...mainGift, state: mainCode?.redeemed_at ? "redeemed" : now >= seasonDates(config).mainOpenAt ? "available" : "locked", redeemedAt: mainCode?.redeemed_at || null },
  };
}

function buildAdminOverview(db, config, now) {
  const gifts = db.prepare(`SELECT g.*, x.id AS selection_id, s.slot_date, x.selected_at, x.status, x.delivery_status, x.redeemed_at, c.redeemed_at AS code_redeemed_at, c.code_hint, c.code_value, b.id AS batch_id, b.label AS batch_label FROM gifts g LEFT JOIN selections x ON x.gift_id = g.id LEFT JOIN slots s ON s.id = x.slot_id LEFT JOIN codes c ON c.gift_id = g.id LEFT JOIN delivery_batch_items bi ON bi.selection_id = x.id LEFT JOIN delivery_batches b ON b.id = bi.batch_id ORDER BY g.number`).all();
  const batches = db.prepare(`SELECT b.id, b.label, b.created_at, b.status, COUNT(bi.selection_id) AS item_count FROM delivery_batches b LEFT JOIN delivery_batch_items bi ON bi.batch_id = b.id GROUP BY b.id ORDER BY b.created_at DESC`).all();
  for (const batch of batches) {
    batch.items = db.prepare(`SELECT x.id AS selection_id, g.number, g.title, g.details, s.slot_date, x.status, x.delivery_status, x.redeemed_at, c.code_value, c.redeemed_at AS code_redeemed_at FROM delivery_batch_items bi JOIN selections x ON x.id = bi.selection_id JOIN gifts g ON g.id = x.gift_id JOIN slots s ON s.id = x.slot_id LEFT JOIN codes c ON c.gift_id = g.id WHERE bi.batch_id = ? ORDER BY s.slot_date`).all(batch.id);
  }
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

function generateCodes(db, config, rotateUnused = false) {
  const generated = [];
  if (rotateUnused) db.exec("DELETE FROM codes WHERE redeemed_at IS NULL");
  const insert = db.prepare("INSERT INTO codes (code_hash, code_hint, code_value, gift_id, is_main) VALUES (?, ?, ?, ?, ?)");
  for (const gift of db.prepare("SELECT id, number FROM gifts ORDER BY number").all()) {
    if (db.prepare("SELECT 1 FROM codes WHERE gift_id = ?").get(gift.id)) continue;
    const code = makeCode(db, config);
    insert.run(hashCode(code, config), codeHint(code), code, gift.id, 0);
    generated.push({ type: "gift", number: gift.number, code });
  }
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

function updateBatch(db, batchId, body) {
  const id = Number(batchId);
  const label = String(body.label || "").trim();
  const selectionIds = [...new Set((Array.isArray(body.selectionIds) ? body.selectionIds : []).map(Number).filter(Number.isInteger))];
  if (!Number.isInteger(id) || !label || !selectionIds.length) throw new ClientError("Некорректные данные партии");
  if (!db.prepare("SELECT id FROM delivery_batches WHERE id = ?").get(id)) throw new ClientError("Партия не найдена");
  db.exec("BEGIN IMMEDIATE");
  try {
    const oldItems = db.prepare("SELECT selection_id FROM delivery_batch_items WHERE batch_id = ?").all(id);
    db.prepare("DELETE FROM delivery_batch_items WHERE batch_id = ?").run(id);
    const insert = db.prepare("INSERT INTO delivery_batch_items (batch_id, selection_id) VALUES (?, ?)");
    for (const selectionId of selectionIds) {
      if (!db.prepare("SELECT 1 FROM selections WHERE id = ?").get(selectionId)) throw new ClientError(`Выбор ${selectionId} не найден`);
      insert.run(id, selectionId);
    }
    db.prepare("UPDATE delivery_batches SET label = ?, status = 'open' WHERE id = ?").run(label, id);
    for (const item of oldItems) {
      if (!selectionIds.includes(Number(item.selection_id)) && !db.prepare("SELECT 1 FROM delivery_batch_items WHERE selection_id = ?").get(item.selection_id)) db.prepare("UPDATE selections SET delivery_status = 'pending' WHERE id = ? AND status != 'redeemed'").run(item.selection_id);
    }
    db.prepare("UPDATE selections SET delivery_status = 'packed' WHERE id IN (SELECT selection_id FROM delivery_batch_items WHERE batch_id = ?) AND status != 'redeemed'").run(id);
    db.exec("COMMIT");
    return { id, label, selectionIds };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function deleteBatch(db, batchId) {
  const id = Number(batchId);
  const batch = db.prepare("SELECT id, label FROM delivery_batches WHERE id = ?").get(id);
  if (!batch) throw new ClientError("Партия не найдена");
  db.exec("BEGIN IMMEDIATE");
  try {
    const items = db.prepare("SELECT selection_id FROM delivery_batch_items WHERE batch_id = ?").all(id);
    db.prepare("DELETE FROM delivery_batches WHERE id = ?").run(id);
    for (const item of items) if (!db.prepare("SELECT 1 FROM delivery_batch_items WHERE selection_id = ?").get(item.selection_id)) db.prepare("UPDATE selections SET delivery_status = 'pending' WHERE id = ? AND status != 'redeemed'").run(item.selection_id);
    db.exec("COMMIT");
    return { id, label: batch.label, selectionIds: items.map((item) => Number(item.selection_id)) };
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

function deliverBatch(db, batchId) {
  const id = Number(batchId);
  if (!Number.isInteger(id)) throw new ClientError("Некорректная партия");
  const batch = db.prepare("SELECT id, label FROM delivery_batches WHERE id = ?").get(id);
  if (!batch) throw new ClientError("Партия не найдена");
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE delivery_batches SET status = 'delivered' WHERE id = ?").run(id);
    db.prepare("UPDATE selections SET delivery_status = 'delivered' WHERE id IN (SELECT selection_id FROM delivery_batch_items WHERE batch_id = ?) AND status != 'redeemed'").run(id);
    db.exec("COMMIT");
    return { id, label: batch.label, status: "delivered" };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function exportCsv(db) {
  const rows = db.prepare(`SELECT g.number, g.title, g.details, s.slot_date, x.delivery_status, x.status, c.code_value FROM gifts g LEFT JOIN selections x ON x.gift_id = g.id LEFT JOIN slots s ON s.id = x.slot_id LEFT JOIN codes c ON c.gift_id = g.id ORDER BY g.number`).all();
  const header = ["Номер", "Подарок", "Детали", "Дата выбора", "Передача", "Открыт", "Код"];
  const lines = [header, ...rows.map((row) => [row.number, row.title, row.details || "", row.slot_date || "", row.delivery_status || "", row.status === "redeemed" ? "да" : "нет", row.code_value || ""])];
  return `\uFEFF${lines.map((line) => line.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

function csvCell(value) { return `"${String(value ?? "").replaceAll('"', '""')}"`; }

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
