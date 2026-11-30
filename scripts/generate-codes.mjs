import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { readConfig, projectRoot } from "../server/config.mjs";
import { createDatabase } from "../server/db.mjs";
import { codeHint, hashCode } from "../server/auth.mjs";

const config = readConfig();
const db = await createDatabase(config);
const existing = db.prepare("SELECT 1 FROM codes WHERE is_main = 1").get();
if (existing) {
  console.log("Main-gift code already exists");
} else {
  const code = makeCode();
  db.prepare("INSERT INTO codes (code_hash, code_hint, code_value, is_main) VALUES (?, ?, ?, 1)").run(hashCode(code, config), codeHint(code), code);
  const outputPath = path.join(projectRoot, "data", "generated-codes.txt");
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.appendFile(outputPath, `Главный подарок\t${code}\n`, "utf8");
  console.log("Generated main-gift code in data/generated-codes.txt");
}

db.close();

function makeCode() {
  return String(crypto.randomInt(1_000_000)).padStart(6, "0");
}
