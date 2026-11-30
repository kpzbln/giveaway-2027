import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { contentRoot, seasonDates } from "./config.mjs";

const schema = `
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS gifts (
    id INTEGER PRIMARY KEY,
    number INTEGER UNIQUE NOT NULL,
    title TEXT NOT NULL,
    details TEXT,
    clue_title TEXT NOT NULL,
    clue_text TEXT NOT NULL,
    image_path TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS slots (
    id INTEGER PRIMARY KEY,
    slot_date TEXT UNIQUE NOT NULL,
    opens_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS gift_states (
    gift_number INTEGER PRIMARY KEY REFERENCES gifts(number),
    slot_id INTEGER UNIQUE NOT NULL REFERENCES slots(id),
    selected_at TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'manual' CHECK (mode = 'manual'),
    status TEXT NOT NULL DEFAULT 'selected' CHECK (status IN ('selected', 'delivered', 'redeemed')),
    delivery_status TEXT NOT NULL DEFAULT 'pending' CHECK (delivery_status IN ('pending', 'packed', 'delivered')),
    redeemed_at TEXT
  );
  CREATE TABLE IF NOT EXISTS codes (
    id INTEGER PRIMARY KEY,
    code_hash TEXT UNIQUE NOT NULL,
    code_hint TEXT NOT NULL,
    code_value TEXT,
    gift_id INTEGER UNIQUE REFERENCES gifts(id),
    is_main INTEGER NOT NULL DEFAULT 0 CHECK (is_main IN (0, 1)),
    redeemed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS gift_states_status_idx ON gift_states(status);
  CREATE INDEX IF NOT EXISTS codes_main_idx ON codes(is_main);
  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT,
    details TEXT,
    created_at TEXT NOT NULL
  );
`;

export async function createDatabase(config) {
  await fs.mkdir(path.dirname(config.dbPath), { recursive: true });
  const db = new DatabaseSync(config.dbPath);
  db.exec(schema);
  await seedCatalog(db, config);
  return db;
}

export async function readCatalog() {
  const file = await fs.readFile(path.join(contentRoot, "gifts.json"), "utf8");
  const catalog = JSON.parse(file);
  if (!Array.isArray(catalog.gifts) || catalog.gifts.length !== 31) {
    throw new Error("content/gifts.json must contain exactly 31 gifts");
  }
  return catalog;
}

async function seedCatalog(db, config) {
  const catalog = await readCatalog();
  const insertGift = db.prepare(`
    INSERT INTO gifts (number, title, details, clue_title, clue_text, image_path)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(number) DO UPDATE SET
      title = excluded.title,
      details = excluded.details,
      clue_title = excluded.clue_title,
      clue_text = excluded.clue_text,
      image_path = excluded.image_path
  `);
  for (const gift of catalog.gifts) {
    insertGift.run(gift.number, gift.title, gift.details ?? null, gift.clueTitle, gift.clueText, gift.image);
  }
  // Gift codes live in the catalog; only the separate main-gift code remains in this table.
  db.exec("DELETE FROM codes WHERE is_main = 0");
  const dates = seasonDates(config);
  const insertSlot = db.prepare("INSERT OR IGNORE INTO slots (slot_date, opens_at) VALUES (?, ?)");
  for (const slot of dates.slots) insertSlot.run(slot.date, slot.openAt.toISOString());
  migrateLegacySelections(db);
  const setSetting = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  setSetting.run("season", JSON.stringify({ year: config.seasonYear, timezone: config.timezone }));
  setSetting.run("main_gift", JSON.stringify(catalog.mainGift ?? null));
}

function migrateLegacySelections(db) {
  const legacy = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'selections'").get();
  if (!legacy) return;
  db.exec(`
    INSERT OR IGNORE INTO gift_states (gift_number, slot_id, selected_at, mode, status, delivery_status, redeemed_at)
    SELECT g.number, s.slot_id, s.selected_at, s.mode, s.status, s.delivery_status, s.redeemed_at
    FROM selections s
    JOIN gifts g ON g.id = s.gift_id
  `);
  db.exec("DROP TABLE selections");
}

export function readSetting(db, key) {
  return db.prepare("SELECT value FROM settings WHERE key = ?").get(key)?.value ?? null;
}
