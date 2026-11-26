import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { readConfig, projectRoot } from "../server/config.mjs";
import { createDatabase } from "../server/db.mjs";
import { codeHint, hashCode } from "../server/auth.mjs";

const config = readConfig();
const db = await createDatabase(config);
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const output = [];

for (const gift of db.prepare("SELECT id, number FROM gifts ORDER BY number").all()) {
  if (db.prepare("SELECT 1 FROM codes WHERE gift_id = ?").get(gift.id)) continue;
  const code = makeCode("GFT");
  db.prepare("INSERT INTO codes (code_hash, code_hint, gift_id) VALUES (?, ?, ?)").run(hashCode(code, config), codeHint(code), gift.id);
  output.push(`Подарок ${gift.number}\t${code}`);
}
if (!db.prepare("SELECT 1 FROM codes WHERE is_main = 1").get()) {
  const code = makeCode("MAIN");
  db.prepare("INSERT INTO codes (code_hash, code_hint, is_main) VALUES (?, ?, 1)").run(hashCode(code, config), codeHint(code));
  output.push(`Главный подарок\t${code}`);
}
if (output.length) {
  const outputPath = path.join(projectRoot, "data", "generated-codes.txt");
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.appendFile(outputPath, `${output.join("\n")}\n`, "utf8");
}
console.log(output.length ? `Generated ${output.length} new codes in data/generated-codes.txt` : "All codes already exist");
db.close();

function makeCode(prefix) {
  const part = () => Array.from({ length: 4 }, () => alphabet[crypto.randomInt(alphabet.length)]).join("");
  return `${prefix}-${part()}-${part()}`;
}
