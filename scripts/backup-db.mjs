import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync, backup } from "node:sqlite";
import { readConfig } from "../server/config.mjs";

const config = readConfig();
const source = new DatabaseSync(config.dbPath, { readOnly: true });
const backupRoot = process.env.GIVEAWAY_BACKUP_DIR || path.join(path.dirname(config.dbPath), "backups");
await fs.mkdir(backupRoot, { recursive: true });
const stamp = new Date().toISOString().replaceAll(":", "-").replace(/\.\d{3}Z$/, "Z");
const target = path.join(backupRoot, `giveaway-${stamp}.sqlite`);
await backup(source, target);
source.close();
console.log(`Database backup created: ${target}`);
