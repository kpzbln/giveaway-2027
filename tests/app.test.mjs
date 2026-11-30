import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createApp } from "../server/app.mjs";
import { sessionCookie } from "../server/auth.mjs";
import { createDatabase, readCatalog } from "../server/db.mjs";

const catalog = JSON.parse(await fs.readFile(path.join(process.cwd(), "content", "gifts.json"), "utf8"));
const giftCode = (number) => catalog.gifts.find((gift) => gift.number === number).code;

test("recipient can select a unique gift and redeem its code", async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "giveaway-test-"));
  const { server, db, config } = await createApp({
    seasonYear: 2025,
    timezone: "Europe/Moscow",
    dbPath: path.join(temp, "test.sqlite"),
    sessionSecret: "test-session-secret",
    recipientPassword: "recipient-test",
    adminPassword: "admin-test",
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = await request(`${base}/api/login`, { method: "POST", body: { role: "recipient", password: "recipient-test" } });
    assert.equal(login.response.status, 200);
    const cookie = login.response.headers.get("set-cookie").split(";", 1)[0];

    const before = await request(`${base}/api/state`, { headers: { Cookie: cookie } });
    assert.equal(before.response.status, 200);
    assert.equal(before.data.gifts.length, 31);
    assert.equal(before.data.slots[0].state, "available");
    assert.equal(db.prepare("PRAGMA table_info(gift_states)").all().find((column) => column.name === "gift_number").pk, 1);

    const selection = await request(`${base}/api/select`, { method: "POST", headers: { Cookie: cookie }, body: { slotDate: "2025-12-01", giftNumber: 1 } });
    assert.equal(selection.response.status, 200);
    assert.equal(selection.data.giftNumber, 1);

    const duplicate = await request(`${base}/api/select`, { method: "POST", headers: { Cookie: cookie }, body: { slotDate: "2025-12-02", giftNumber: 1 } });
    assert.equal(duplicate.response.status, 400);

    const code = giftCode(1);
    const redeemed = await request(`${base}/api/redeem`, { method: "POST", headers: { Cookie: cookie }, body: { code } });
    assert.equal(redeemed.response.status, 200);
    assert.equal(redeemed.data.gift.number, 1);
    assert.equal(redeemed.data.gift.title, "Zielinski & Rozen Black Vanilla");
    const image = await fetch(`${base}/api/gifts/1`, { headers: { Cookie: cookie } });
    assert.equal(image.status, 200);
    assert.match(image.headers.get("content-type"), /image\/webp/);

    const after = await request(`${base}/api/state`, { headers: { Cookie: cookie } });
    assert.equal(after.data.gifts[0].redeemed, true);
    assert.equal(after.data.slots[0].state, "redeemed");

    const secondSelection = await request(`${base}/api/select`, { method: "POST", headers: { Cookie: cookie }, body: { slotDate: "2025-12-02", giftNumber: 2 } });
    assert.equal(secondSelection.response.status, 200);

    const adminLogin = await request(`${base}/api/login`, { method: "POST", body: { role: "admin", password: "admin-test" } });
    assert.equal(adminLogin.response.status, 200);
    const adminCookie = adminLogin.response.headers.get("set-cookie").split(";", 1)[0];
    const recipientStillWorks = await request(`${base}/api/state`, { headers: { Cookie: cookie } });
    assert.equal(recipientStillWorks.response.status, 200);
    const overview = await request(`${base}/api/admin/overview`, { headers: { Cookie: adminCookie } });
    assert.match(overview.data.gifts[1].code_value, /^\d{6}$/);
    assert.equal(overview.data.gifts[0].activated, true);
    assert.equal(overview.data.gifts[1].activated, false);
    assert.equal(overview.data.batches, undefined);
    const removed = await request(`${base}/api/admin/batches`, { method: "POST", headers: { Cookie: adminCookie }, body: {} });
    assert.equal(removed.response.status, 404);
    const random = await request(`${base}/api/select-random`, { method: "POST", headers: { Cookie: cookie }, body: { slotDate: "2025-12-03" } });
    assert.equal(random.response.status, 404);
    const csv = await fetch(`${base}/api/admin/export.csv`, { headers: { Cookie: adminCookie } });
    assert.equal(csv.status, 404);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'delivery_batches'").get(), undefined);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'delivery_batch_items'").get(), undefined);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test("concurrent redemption can open a gift only once", async () => {
  const { server, db, config } = await createApp({ dbPath: ":memory:", seasonYear: 2025 });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = await request(`${base}/api/login`, { method: "POST", body: { password: config.recipientPassword } });
    const headers = { Cookie: login.response.headers.get("set-cookie").split(";", 1)[0] };
    const selected = await request(`${base}/api/select`, { method: "POST", headers, body: { slotDate: "2025-12-01", giftNumber: 1 } });
    assert.equal(selected.response.status, 200);
    const results = await Promise.all([
      request(`${base}/api/redeem`, { method: "POST", headers, body: { code: giftCode(1) } }),
      request(`${base}/api/redeem`, { method: "POST", headers, body: { code: giftCode(1) } }),
    ]);
    assert.equal(results.filter((result) => result.response.status === 200).length, 1);
    assert.equal(results.filter((result) => result.response.status === 400).length, 1);
    assert.equal(db.prepare("SELECT status FROM gift_states WHERE gift_number = ?").get(1).status, "redeemed");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test("out-of-order gift redemption updates only its selection and reveals its date", async () => {
  const { server, db, config } = await createApp({ dbPath: ":memory:", seasonYear: 2025 });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = await request(`${base}/api/login`, { method: "POST", body: { password: config.recipientPassword } });
    const headers = { Cookie: login.response.headers.get("set-cookie").split(";", 1)[0] };
    for (const [slotDate, giftNumber] of [["2025-12-01", 10], ["2025-12-02", 1]]) {
      const result = await request(`${base}/api/select`, { method: "POST", headers, body: { slotDate, giftNumber } });
      assert.equal(result.response.status, 200);
    }
    const before = await request(`${base}/api/state`, { headers });
    const pending = before.data.gifts.find((gift) => gift.number === 10);
    assert.equal(before.data.slots[0].state, "selected");
    assert.ok(pending.clueTitle && pending.clueText);
    assert.equal(pending.title, undefined);
    assert.equal(pending.details, undefined);
    assert.equal(pending.image, undefined);

    const redeemed = await request(`${base}/api/redeem`, { method: "POST", headers, body: { code: giftCode(10) } });
    assert.equal(redeemed.response.status, 200);
    const after = await request(`${base}/api/state`, { headers });
    assert.equal(after.data.slots[0].state, "redeemed");
    assert.equal(after.data.slots[1].state, "selected");
    const opened = after.data.gifts.find((gift) => gift.number === 10);
    assert.equal(opened.redeemed, true);
    for (const key of ["number", "title", "details", "image"]) {
      assert.equal(opened[key], redeemed.data.gift[key]);
    }
    assert.equal(after.data.gifts.find((gift) => gift.number === 1).redeemed, false);
    const image = await fetch(`${base}${opened.image}`, { headers });
    assert.equal(image.status, 200);
    await image.arrayBuffer();
    const repeated = await request(`${base}/api/redeem`, { method: "POST", headers, body: { code: giftCode(10) } });
    assert.equal(repeated.response.status, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test("all 31 optimized gift images load after redemption", async () => {
  const { server, db, config } = await createApp({ dbPath: ":memory:", seasonYear: 2025 });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { Cookie: sessionCookie("recipient", config)[0].split(";", 1)[0] };
  try {
    const locked = await fetch(`${base}/api/gifts/28`, { headers });
    assert.equal(locked.status, 403);
    await locked.arrayBuffer();
    const insert = db.prepare("INSERT INTO gift_states (gift_number, slot_id, selected_at, status) VALUES (?, ?, ?, 'redeemed')");
    for (let day = 1; day <= 31; day++) {
      insert.run(day, day, new Date().toISOString());
      const image = await fetch(`${base}/api/gifts/${day}`, { headers });
      assert.equal(image.status, 200, `Gift ${day}`);
      assert.match(image.headers.get("content-type"), /image\/webp/);
      const bytes = Buffer.from(await image.arrayBuffer());
      assert.equal(bytes.subarray(0, 4).toString(), "RIFF");
      assert.equal(bytes.subarray(8, 12).toString(), "WEBP");
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

async function request(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { ...(options.headers || {}), ...(options.body ? { "Content-Type": "application/json" } : {}) }, body: options.body ? JSON.stringify(options.body) : undefined });
  return { response, data: await response.json() };
}

test("recipient visits are recorded once, use proxy IP and are visible only to admin", async () => {
  const { server, db, config } = await createApp({ dbPath: ":memory:" });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const recipient = { Cookie: sessionCookie("recipient", config)[0].split(";", 1)[0], "X-Forwarded-For": "203.0.113.9, 198.51.100.42" };
  const admin = { Cookie: sessionCookie("admin", config)[0].split(";", 1)[0] };
  try {
    assert.equal((await request(`${base}/api/visit`, { method: "POST" })).response.status, 403);
    assert.equal((await request(`${base}/api/visit`, { method: "POST", headers: admin })).response.status, 403);
    for (let i = 0; i < 3; i++) {
      const state = await request(`${base}/api/state`, { headers: recipient });
      assert.equal(state.response.status, 200);
      assert.equal(state.data.visits, undefined);
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM visits").get().count, 0);
    for (let i = 0; i < 3; i++) {
      const visit = await request(`${base}/api/visit`, { method: "POST", headers: recipient });
      assert.equal(visit.response.status, 200);
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM visits").get().count, 1);
    const recorded = db.prepare("SELECT * FROM visits").get();
    assert.equal(recorded.ip, "198.51.100.42");
    assert.ok(Math.abs(Date.now() - Date.parse(recorded.visited_at)) < 5000);
    assert.equal((await request(`${base}/api/admin/overview`, { headers: recipient })).response.status, 403);
    db.prepare("UPDATE visits SET visited_at = ?").run("2020-01-01T00:00:00.000Z");
    await request(`${base}/api/visit`, { method: "POST", headers: recipient });
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM visits").get().count, 2);
    const overview = await request(`${base}/api/admin/overview`, { headers: admin });
    assert.equal(overview.data.visits.total, 2);
    assert.ok(overview.data.visits.items[0].id > overview.data.visits.items[1].id);
    await request(`${base}/api/visit`, { method: "POST", headers: { ...recipient, "X-Forwarded-For": "not-an-ip" } });
    assert.equal(db.prepare("SELECT ip FROM visits ORDER BY id DESC LIMIT 1").get().ip, "127.0.0.1");
    const insert = db.prepare("INSERT INTO visits (ip, visited_at) VALUES (?, ?)");
    for (let i = 0; i < 101; i++) insert.run("2001:db8::1", new Date(Date.UTC(2021, 0, 1, 0, 0, i)).toISOString());
    const capped = await request(`${base}/api/admin/overview`, { headers: admin });
    assert.equal(capped.data.visits.total, 104);
    assert.equal(capped.data.visits.items.length, 100);
    const times = capped.data.visits.items.map((item) => item.visited_at);
    assert.deepEqual(times, [...times].sort().reverse());
    assert.equal(capped.response.headers.get("cache-control"), "no-store");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test("images revalidate without downloading again and still require authorization", async () => {
  const { server, db, config } = await createApp({ dbPath: ":memory:", seasonYear: 2025 });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { Cookie: sessionCookie("recipient", config)[0].split(";", 1)[0] };
  try {
    await request(`${base}/api/select`, { method: "POST", headers, body: { slotDate: "2025-12-01", giftNumber: 1 } });
    await request(`${base}/api/redeem`, { method: "POST", headers, body: { code: giftCode(1) } });
    const image = await fetch(`${base}/api/gifts/1`, { headers });
    assert.equal(image.status, 200);
    const etag = image.headers.get("etag");
    assert.ok(etag);
    assert.equal(image.headers.get("cache-control"), "private, no-cache");
    await image.arrayBuffer();
    const cached = await fetch(`${base}/api/gifts/1`, { headers: { ...headers, "If-None-Match": etag } });
    assert.equal(cached.status, 304);
    assert.equal((await cached.arrayBuffer()).byteLength, 0);
    const forbidden = await fetch(`${base}/api/gifts/1`, { headers: { "If-None-Match": etag } });
    assert.equal(forbidden.status, 401);
    const state = await fetch(`${base}/api/state`, { headers });
    assert.equal(state.headers.get("cache-control"), "no-store");
    await state.arrayBuffer();
    for (const file of ["/", "/styles.css", "/app.js", "/manifest.webmanifest", "/icons/icon-192.webp"]) {
      const response = await fetch(base + file, { method: "HEAD" });
      assert.equal(response.status, 200, file);
      assert.equal((await response.arrayBuffer()).byteLength, 0);
      const revalidated = await fetch(base + file, { headers: { "If-None-Match": response.headers.get("etag") } });
      assert.equal(revalidated.status, 304, file);
    }
    const latest = await request(`${base}/api/state`, { headers });
    const versionedImage = await fetch(base + latest.data.gifts[0].image, { headers });
    assert.equal(versionedImage.status, 200);
    assert.equal(versionedImage.headers.get("cache-control"), "private, max-age=31536000, immutable");
    await versionedImage.arrayBuffer();
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test("locked days, malformed requests and unused endpoints do not change progress", async () => {
  const { server, db, config } = await createApp({ dbPath: ":memory:", seasonYear: 2099 });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { Cookie: sessionCookie("recipient", config)[0].split(";", 1)[0] };
  try {
    const locked = await request(`${base}/api/select`, { method: "POST", headers, body: { slotDate: "2099-12-01", giftNumber: 1 } });
    assert.equal(locked.response.status, 400);
    const malformed = await fetch(`${base}/api/select`, { method: "POST", headers, body: "{" });
    assert.equal(malformed.status, 400);
    const invalidCode = await request(`${base}/api/redeem`, { method: "POST", headers, body: { code: "abc123" } });
    assert.equal(invalidCode.response.status, 400);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM gift_states").get().count, 0);
    for (const endpoint of ["/api/admin/generate-codes", "/api/admin/selections/1/status"]) {
      const response = await request(base + endpoint, { method: "POST", headers, body: {} });
      assert.equal(response.response.status, 404);
    }
    const image = await fetch(`${base}/content/gifts/01.webp`);
    assert.equal(image.status, 404);
    for (const name of ["codes", "settings", "selections"]) {
      assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name), undefined);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test("only an admin can confirm a reset; choices and activations clear while catalog and visits remain", async () => {
  const { server, db, config } = await createApp({ dbPath: ":memory:", seasonYear: 2025 });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const recipient = { Cookie: sessionCookie("recipient", config)[0].split(";", 1)[0] };
  const admin = { Cookie: sessionCookie("admin", config)[0].split(";", 1)[0] };
  const reset = (headers, body = { confirm: true }) => request(`${base}/api/admin/reset-progress`, { method: "POST", headers, body });
  try {
    await request(`${base}/api/select`, { method: "POST", headers: recipient, body: { slotDate: "2025-12-01", giftNumber: 1 } });
    await request(`${base}/api/redeem`, { method: "POST", headers: recipient, body: { code: giftCode(1) } });
    await request(`${base}/api/select`, { method: "POST", headers: recipient, body: { slotDate: "2025-12-02", giftNumber: 2 } });
    await request(`${base}/api/visit`, { method: "POST", headers: recipient });
    const catalogBefore = db.prepare("SELECT * FROM gifts ORDER BY number").all();
    const visitsBefore = db.prepare("SELECT * FROM visits").all();
    for (const headers of [{}, recipient]) assert.equal((await reset(headers)).response.status, 403);
    assert.equal((await reset(admin, {})).response.status, 400);
    assert.equal((await reset({ ...admin, Origin: "https://foreign.test" })).response.status, 403);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM gift_states").get().count, 2);
    const result = await reset(admin);
    assert.equal(result.response.status, 200);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM gift_states").get().count, 0);
    assert.deepEqual(db.prepare("SELECT * FROM gifts ORDER BY number").all(), catalogBefore);
    assert.deepEqual(db.prepare("SELECT * FROM visits").all(), visitsBefore);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE action = 'reset_progress'").get().count, 1);
    const state = await request(`${base}/api/state`, { headers: recipient });
    assert.ok(state.data.gifts.every((gift) => !gift.selected && !gift.redeemed && !gift.image));
    assert.ok(state.data.slots.every((slot) => slot.state === "available"));
    const chosenAgain = await request(`${base}/api/select`, { method: "POST", headers: recipient, body: { slotDate: "2025-12-01", giftNumber: 1 } });
    assert.equal(chosenAgain.response.status, 200);
    const redeemedAgain = await request(`${base}/api/redeem`, { method: "POST", headers: recipient, body: { code: giftCode(1) } });
    assert.equal(redeemedAgain.response.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test("restarting with an existing database preserves choices and activations", async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "giveaway-restart-"));
  const config = { dbPath: path.join(temp, "test.sqlite"), seasonYear: 2025, timezone: "Europe/Moscow" };
  let db;
  try {
    db = await createDatabase(config, await readCatalog());
    // The deployed database has extra columns with defaults; they need no migration.
    db.exec("ALTER TABLE gift_states ADD COLUMN mode TEXT NOT NULL DEFAULT 'manual'");
    db.exec("ALTER TABLE gift_states ADD COLUMN delivery_status TEXT NOT NULL DEFAULT 'pending'");
    db.prepare("INSERT INTO gift_states (gift_number, slot_id, selected_at, status, redeemed_at) VALUES (1, 1, ?, 'redeemed', ?)").run("2025-12-01T10:00:00Z", "2025-12-01T11:00:00Z");
    db.prepare("INSERT INTO gift_states (gift_number, slot_id, selected_at) VALUES (2, 2, ?)").run("2025-12-02T10:00:00Z");
    const before = db.prepare("SELECT * FROM gift_states ORDER BY gift_number").all();
    db.prepare("INSERT INTO visits (ip, visited_at) VALUES (?, ?)").run("198.51.100.1", "2025-12-01T12:00:00Z");
    db.close();
    db = await createDatabase(config, await readCatalog());
    assert.deepEqual(db.prepare("SELECT * FROM gift_states ORDER BY gift_number").all(), before);
    assert.equal(db.prepare("SELECT ip FROM visits").get().ip, "198.51.100.1");
    assert.equal(db.prepare("SELECT image_path FROM gifts WHERE number = 1").get().image_path, "content/gifts/01.webp");
    assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);
  } finally {
    db?.close();
    await fs.rm(temp, { recursive: true, force: true });
  }
});
