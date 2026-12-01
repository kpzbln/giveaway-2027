import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createApp } from "../server/app.mjs";
import { hashCode } from "../server/auth.mjs";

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

    const selection = await request(`${base}/api/select`, { method: "POST", headers: { Cookie: cookie }, body: { slotDate: "2025-12-01", giftNumber: 1 } });
    assert.equal(selection.response.status, 200);
    assert.equal(selection.data.giftNumber, 1);

    const duplicate = await request(`${base}/api/select`, { method: "POST", headers: { Cookie: cookie }, body: { slotDate: "2025-12-02", giftNumber: 1 } });
    assert.equal(duplicate.response.status, 400);

    const code = "GFT-TEST-0001";
    const gift = db.prepare("SELECT id FROM gifts WHERE number = 1").get();
    db.prepare("INSERT INTO codes (code_hash, code_hint, gift_id) VALUES (?, ?, ?)").run(hashCode(code, config), "0001", gift.id);
    const redeemed = await request(`${base}/api/redeem`, { method: "POST", headers: { Cookie: cookie }, body: { code } });
    assert.equal(redeemed.response.status, 200);
    assert.equal(redeemed.data.gift.number, 1);
    assert.equal(redeemed.data.gift.title, "Zielinski & Rozen Black Vanilla");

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
    assert.equal(generated.data.codes.length, 31);
    assert.ok(generated.data.codes.every((item) => /^\d{6}$/.test(item.code)));
    const selectionId = Number(db.prepare("SELECT id FROM selections WHERE gift_id = (SELECT id FROM gifts WHERE number = 2)").get().id);
    const batch = await request(`${base}/api/admin/batches`, { method: "POST", headers: { Cookie: adminCookie }, body: { label: "Первая партия", selectionIds: [selectionId] } });
    assert.equal(batch.response.status, 200);
    const overview = await request(`${base}/api/admin/overview`, { headers: { Cookie: adminCookie } });
    assert.equal(overview.data.gifts[1].delivery_status, "packed");
    assert.match(overview.data.gifts[1].code_value, /^\d{6}$/);
    assert.equal(overview.data.batches[0].items[0].number, 2);
    const editedBatch = await request(`${base}/api/admin/batches/${batch.data.batch.id}`, { method: "PUT", headers: { Cookie: adminCookie }, body: { label: "Изменённая партия", selectionIds: [selectionId] } });
    assert.equal(editedBatch.response.status, 200);
    const deletedBatch = await request(`${base}/api/admin/batches/${batch.data.batch.id}`, { method: "DELETE", headers: { Cookie: adminCookie } });
    assert.equal(deletedBatch.response.status, 200);
    const afterDelete = await request(`${base}/api/admin/overview`, { headers: { Cookie: adminCookie } });
    assert.equal(afterDelete.data.batches.length, 0);
  } finally {
    db.close();
    server.close();
    await fs.rm(temp, { recursive: true, force: true });
  }
});

async function request(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { ...(options.headers || {}), ...(options.body ? { "Content-Type": "application/json" } : {}) }, body: options.body ? JSON.stringify(options.body) : undefined });
  return { response, data: await response.json() };
}
