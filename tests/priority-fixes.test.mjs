import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../server/app.mjs";
import { sessionCookie } from "../server/auth.mjs";

async function fixture(t) {
  const app = await createApp({ dbPath: ":memory:", seasonYear: 2025, isProduction: false });
  await new Promise(resolve => app.server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise(resolve => app.server.close(resolve));
    app.db.close();
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  return {
    ...app,
    cookie: role => sessionCookie(role, app.config)[0].split(";", 1)[0],
    async request(url, { body, ...options } = {}) {
      const response = await fetch(base + url, {
        ...options, method: body ? "POST" : "GET",
        headers: { "Content-Type": "application/json", ...options.headers },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: response.status, data: await response.json() };
    },
  };
}

test("login limits separate proxy clients and roles, ignore spoofed chain prefixes and expire", async t => {
  const f = await fixture(t);
  const login = (ip, password, role = "recipient") => f.request("/api/login", {
    headers: { "X-Forwarded-For": ip }, body: { role, password },
  });
  for (let i = 0; i < 8; i++) assert.equal((await login("198.51.100.10", "wrong")).status, 401);
  assert.equal((await login("198.51.100.10", f.config.recipientPassword)).status, 429);
  assert.equal((await login("203.0.113.99, 198.51.100.10", f.config.recipientPassword)).status, 429);
  assert.equal((await login("198.51.100.20", f.config.recipientPassword)).status, 200);
  assert.equal((await login("198.51.100.10", f.config.adminPassword, "admin")).status, 200);
  const later = Date.now() + 16 * 60 * 1000;
  t.mock.method(Date, "now", () => later);
  assert.equal((await login("198.51.100.10", f.config.recipientPassword)).status, 200);
});

test("all 31 correct codes can be redeemed together without consuming the failure limit", async t => {
  const f = await fixture(t);
  const headers = { Cookie: f.cookie("recipient") };
  for (const gift of f.catalog.gifts) {
    assert.equal((await f.request("/api/select", {
      headers, body: { giftNumber: gift.number, slotDate: `2025-12-${String(gift.number).padStart(2, "0")}` },
    })).status, 200);
    assert.equal((await f.request("/api/redeem", { headers, body: { code: gift.code } })).status, 200);
  }
  assert.equal(f.db.prepare("SELECT COUNT(*) AS count FROM gift_states WHERE status = 'redeemed'").get().count, 31);
});

test("invalid codes remain limited per proxy client even with successful activations between failures", async t => {
  const f = await fixture(t);
  const headers = { Cookie: f.cookie("recipient"), "X-Forwarded-For": "198.51.100.10" };
  for (let n = 1; n <= 2; n++) await f.request("/api/select", { headers, body: { giftNumber: n, slotDate: `2025-12-0${n}` } });
  for (let i = 0; i < 6; i++) assert.equal((await f.request("/api/redeem", { headers, body: { code: "bad" } })).status, 400);
  assert.equal((await f.request("/api/redeem", { headers, body: { code: f.catalog.gifts[0].code } })).status, 200);
  for (let i = 0; i < 6; i++) assert.equal((await f.request("/api/redeem", { headers, body: { code: "bad" } })).status, 400);
  assert.equal((await f.request("/api/redeem", { headers, body: { code: f.catalog.gifts[1].code } })).status, 429);
  assert.equal((await f.request("/api/redeem", {
    headers: { ...headers, "X-Forwarded-For": "198.51.100.20" }, body: { code: f.catalog.gifts[1].code },
  })).status, 200);
});

test("clues appear only after selection; gift details wait for redemption and reset hides everything again", async t => {
  const f = await fixture(t);
  const headers = { Cookie: f.cookie("recipient") };
  const admin = { Cookie: f.cookie("admin") };
  const hidden = gift => {
    for (const key of ["clueTitle", "clueText", "title", "details", "image"]) assert.equal(key in gift, false, key);
  };
  const before = await f.request("/api/state", { headers });
  before.data.gifts.forEach(hidden);
  const overview = await f.request("/api/admin/overview", { headers: admin });
  assert.equal(overview.data.gifts[1].clue_text, f.catalog.gifts[1].clueText);
  assert.equal(overview.data.gifts[1].code_value, f.catalog.gifts[1].code);
  await f.request("/api/select", { headers, body: { giftNumber: 2, slotDate: "2025-12-01" } });
  const selected = (await f.request("/api/state", { headers })).data.gifts;
  hidden(selected[0]);
  assert.equal(selected[1].clueText, f.catalog.gifts[1].clueText);
  assert.equal(selected[1].clueTitle, f.catalog.gifts[1].clueTitle);
  for (const key of ["title", "details", "image"]) assert.equal(key in selected[1], false);
  await f.request("/api/redeem", { headers, body: { code: f.catalog.gifts[1].code } });
  const redeemed = (await f.request("/api/state", { headers })).data.gifts[1];
  assert.equal(redeemed.title, f.catalog.gifts[1].title);
  assert.equal(redeemed.clueText, f.catalog.gifts[1].clueText);
  await f.request("/api/admin/reset-progress", { headers: admin, body: { confirm: true } });
  (await f.request("/api/state", { headers })).data.gifts.forEach(hidden);
});
