import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import { createHash } from "node:crypto";
import { publicRoot, adminRoot } from "../server/config.mjs";

const context = vm.createContext({ self: {} });
vm.runInContext(await fs.readFile(path.join(publicRoot, "release.js"), "utf8"), context);
const expected = context.self.GIVEAWAY_ASSETS;
const actual = {};
async function check(directory, prefix) {
  for (const entry of (await fs.readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (["service-worker.js", "release.js"].includes(entry.name)) continue;
    const file = path.join(directory, entry.name);
    const url = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) await check(file, url);
    else actual[url] = createHash("sha256").update(await fs.readFile(file)).digest("hex").slice(0, 16);
  }
}
await check(publicRoot, "");
await check(adminRoot, "/admin");
assert.equal(JSON.stringify(expected), JSON.stringify(actual), "Offline assets are stale; run npm run prepare:release");
const release = createHash("sha256").update(JSON.stringify(actual)).update(await fs.readFile(path.join(publicRoot, "service-worker.js"))).digest("hex").slice(0, 16);
assert.equal(context.self.GIVEAWAY_RELEASE, release, "Offline worker is stale; run npm run prepare:release");
for (const [directory, name] of [[publicRoot, "index.html"], [adminRoot, "index.html"]]) {
  const html = await fs.readFile(path.join(directory, name), "utf8");
  for (const [, ref] of html.matchAll(/(?:src|href)="(\/[^"#]+)"/g)) {
    assert.ok(expected[ref] || ["/", "/admin"].includes(ref), `Missing local HTML resource: ${ref}`);
  }
}
console.log(`Release validation passed (${Object.keys(actual).length} offline resources).`);
