import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createApp } from "../server/app.mjs";
import { sessionCookie } from "../server/auth.mjs";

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
    assert.match(image.headers.get("content-type"), /image\/png/);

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
    const generated = await request(`${base}/api/admin/generate-codes`, { method: "POST", headers: { Cookie: adminCookie }, body: {} });
    assert.equal(generated.response.status, 200);
    assert.equal(generated.data.codes.length, 1);
    assert.ok(generated.data.codes.every((item) => /^\d{6}$/.test(item.code)));
    const selectionId = Number(db.prepare("SELECT gift_number FROM gift_states WHERE gift_number = 2").get().gift_number);
    const packed = await request(`${base}/api/admin/selections/${selectionId}/status`, { method: "POST", headers: { Cookie: adminCookie }, body: { status: "packed" } });
    assert.equal(packed.response.status, 200);
    const overview = await request(`${base}/api/admin/overview`, { headers: { Cookie: adminCookie } });
    assert.equal(overview.data.gifts[1].delivery_status, "packed");
    assert.match(overview.data.gifts[1].code_value, /^\d{6}$/);
    assert.equal(overview.data.gifts[0].activated, true);
    assert.equal(overview.data.gifts[0].delivery_status, "delivered");
    assert.equal(overview.data.gifts[1].activated, false);
    assert.equal(overview.data.gifts[1].mode, "manual");
    const reset = await request(`${base}/api/admin/reset-progress`, { method: "POST", headers: { Cookie: adminCookie }, body: {} });
    assert.equal(reset.response.status, 200);
    const resetState = await request(`${base}/api/state`, { headers: { Cookie: cookie } });
    assert.equal(resetState.data.gifts.some((gift) => gift.selected), false);
    assert.equal(resetState.data.gifts.some((gift) => gift.redeemed), false);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM gift_states").get().count, 0);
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
    db.close();
    server.close();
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
    const giftId = db.prepare("SELECT id FROM gifts WHERE number = 1").get().id;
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

    const giftId = db.prepare("SELECT id FROM gifts WHERE number = 10").get().id;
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

test("all 31 gift images load after redemption, including normalized stored paths", async () => {
  const { server, db, config } = await createApp({ dbPath: ":memory:", seasonYear: 2025 });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { Cookie: sessionCookie("recipient", config)[0].split(";", 1)[0] };
  try {
    const locked = await fetch(`${base}/api/gifts/28`, { headers });
    assert.equal(locked.status, 403);
    await locked.arrayBuffer();
    db.prepare("UPDATE gifts SET image_path = ? WHERE number = 1").run("content\\01.png");
    db.prepare("UPDATE gifts SET image_path = ? WHERE number = 2").run("/content/02.png");
    const insert = db.prepare("INSERT INTO gift_states (gift_number, slot_id, selected_at, mode, status) VALUES (?, ?, ?, 'manual', 'redeemed')");
    for (let day = 1; day <= 31; day++) {
      insert.run(day, day, new Date().toISOString());
      const image = await fetch(`${base}/api/gifts/${day}`, { headers });
      assert.equal(image.status, 200, `Gift ${day}`);
      assert.match(image.headers.get("content-type"), /image\/png/);
      const bytes = Buffer.from(await image.arrayBuffer());
      assert.equal(bytes.subarray(1, 4).toString(), "PNG");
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
