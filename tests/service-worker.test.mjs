import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";

const origin = "https://giveaway.test";
const request = (url, method = "GET") => new Request(origin + url, { method });

function worker(stores = new Map(), changeAsset = false, active = false) {
  const handlers = new Map();
  const key = (input) => typeof input === "string" ? input : input.url;
  let network = async () => new Response("asset");
  let activations = 0;
  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const values = stores.get(name);
      return {
        async match(input) { return values.get(key(input))?.clone(); },
        async put(input, response) { values.set(key(input), response.clone()); },
      };
    },
    async match(input) {
      for (const values of stores.values()) if (values.has(key(input))) return values.get(key(input)).clone();
    },
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); },
  };
  const context = vm.createContext({
    URL, Request, Response, Headers, AbortController, setTimeout, clearTimeout, caches,
    fetch: (...args) => network(...args),
    self: {
      location: { origin },
      registration: { active: active ? {} : null },
      addEventListener: (name, fn) => handlers.set(name, fn),
      skipWaiting: async () => { activations++; }, clients: { claim: async () => {} },
    },
    importScripts(file) {
      vm.runInContext(fs.readFileSync(`public/${file.replace(/^\.\//, "")}`, "utf8"), context);
      if (changeAsset) {
        context.self.GIVEAWAY_ASSETS["/styles.css"] = "changed";
        context.self.GIVEAWAY_RELEASE = "next-release";
      }
    },
  });
  vm.runInContext(fs.readFileSync("public/service-worker.js", "utf8"), context);
  return {
    stores, context,
    activations: () => activations,
    network(fn) { network = fn; },
    async run(type, data) {
      let pending;
      handlers.get(type)({ data, waitUntil(value) { pending = value; } });
      await pending;
    },
    fetch(input) {
      let pending;
      handlers.get("fetch")({ request: input, respondWith(value) { pending = value; } });
      return pending;
    },
  };
}

test("all static pages, icons and scripts work offline without a network check", async () => {
  const sw = worker();
  await sw.run("install");
  let requests = 0;
  sw.network(async () => { requests++; throw Error("offline"); });
  for (const url of ["/", "/admin", "/admin/", ...Object.keys(sw.context.self.GIVEAWAY_ASSETS)]) {
    assert.equal((await sw.fetch(request(url))).status, 200, url);
  }
  assert.equal(requests, 0);
});

test("first installation activates immediately but an update waits for the page to allow it", async () => {
  const first = worker();
  await first.run("install");
  assert.equal(first.activations(), 1);
  const update = worker(first.stores, true, true);
  await update.run("install");
  assert.equal(update.activations(), 0);
  await update.run("message", { type: "ACTIVATE_UPDATE" });
  assert.equal(update.activations(), 1);
});

test("an update downloads only changed assets and preserves the saved progress snapshot", async () => {
  const old = worker();
  await old.run("install");
  old.stores.set("giveaway-private-v1", new Map());
  old.stores.set("unrelated-app", new Map());
  const sw = worker(old.stores, true);
  const downloads = [];
  sw.network(async (url) => { downloads.push(url); return new Response("updated"); });
  await sw.run("install");
  await sw.run("activate");
  assert.equal(downloads.length, 1);
  assert.match(downloads[0], /styles\.css/);
  assert.ok(sw.stores.has("giveaway-private-v1"));
  assert.ok(sw.stores.has("unrelated-app"));
  assert.equal([...sw.stores.keys()].filter((key) => key.startsWith("giveaway-static-")).length, 1);
});

test("offline state is the last successful server response and cannot replace fresh server data", async () => {
  const sw = worker();
  const state = request("/api/state");
  sw.network(async () => Response.json({ selected: 2 }));
  assert.equal((await sw.fetch(state)).headers.get("X-Giveaway-Offline"), null);
  sw.network(async () => { throw Error("offline"); });
  const offline = await sw.fetch(state);
  assert.equal(offline.headers.get("X-Giveaway-Offline"), "1");
  assert.deepEqual(await offline.json(), { selected: 2 });
  sw.network(async () => Response.json({ selected: 3 }));
  assert.deepEqual(await (await sw.fetch(state)).json(), { selected: 3 });
  sw.network(async () => new Response("server error", { status: 500 }));
  assert.deepEqual(await (await sw.fetch(state)).json(), { selected: 3 });
});

test("unauthorized state clears private data and is never replaced with a saved authenticated response", async () => {
  const sw = worker();
  sw.network(async () => Response.json({ selected: 1 }));
  await sw.fetch(request("/api/state"));
  sw.network(async () => new Response("unauthorized", { status: 401 }));
  assert.equal((await sw.fetch(request("/api/state"))).status, 401);
  assert.equal(sw.stores.has("giveaway-private-v1"), false);
  sw.network(async () => { throw Error("offline"); });
  assert.equal((await sw.fetch(request("/api/state"))).status, 503);
});

test("opened versioned photos are cached and logout clears the private cache", async () => {
  const sw = worker();
  let downloads = 0;
  sw.network(async () => { downloads++; return new Response("photo"); });
  const url = "/api/gifts/1?v=0123456789abcdef";
  await sw.run("message", { type: "CACHE_OPENED_GIFTS", urls: [url, "https://foreign.test/api/gifts/2?v=0123456789abcdef", "/api/admin/overview"] });
  assert.equal(await (await sw.fetch(request(url))).text(), "photo");
  assert.equal(downloads, 1);
  await sw.fetch(request("/api/logout", "POST"));
  assert.equal(sw.stores.has("giveaway-private-v1"), false);
});

test("admin data, login and gift mutations are never intercepted or queued", () => {
  const sw = worker();
  for (const input of [request("/api/admin/overview"), request("/api/select", "POST"), request("/api/redeem", "POST"), request("/api/login", "POST")]) {
    assert.equal(sw.fetch(input), undefined);
  }
});
