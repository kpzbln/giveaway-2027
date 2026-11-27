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
  CREATE TABLE IF NOT EXISTS selections (
    id INTEGER PRIMARY KEY,
    slot_id INTEGER UNIQUE NOT NULL REFERENCES slots(id),
    gift_id INTEGER UNIQUE NOT NULL REFERENCES gifts(id),
    selected_at TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('manual', 'random')),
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
  CREATE INDEX IF NOT EXISTS selections_status_idx ON selections(status);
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
  migrateDatabase(db);
  await seedCatalog(db, config);
  // Repair selections left behind by the earlier gift/selection ID collision.
  db.exec(`
    UPDATE selections
    SET status = 'redeemed',
        redeemed_at = (SELECT redeemed_at FROM codes WHERE gift_id = selections.gift_id),
        delivery_status = 'delivered'
    WHERE EXISTS (SELECT 1 FROM codes WHERE gift_id = selections.gift_id AND redeemed_at IS NOT NULL)
      AND (status != 'redeemed' OR redeemed_at IS NULL OR delivery_status != 'delivered');
  `);
  return db;
}

function migrateDatabase(db) {
  try {
    db.exec("ALTER TABLE selections ADD COLUMN delivery_status TEXT NOT NULL DEFAULT 'pending'");
  } catch (error) {
    if (!String(error.message).includes("duplicate column name")) throw error;
  }
  try {
    db.exec("ALTER TABLE codes ADD COLUMN code_value TEXT");
  } catch (error) {
    if (!String(error.message).includes("duplicate column name")) throw error;
  }
  // Legacy batch tables are no longer part of the single-season giveaway model.
  db.exec("DROP TABLE IF EXISTS delivery_batch_items; DROP TABLE IF EXISTS delivery_batches;");
}

async function readCatalog() {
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
  const dates = seasonDates(config);
  const insertSlot = db.prepare("INSERT OR IGNORE INTO slots (slot_date, opens_at) VALUES (?, ?)");
  for (const slot of dates.slots) insertSlot.run(slot.date, slot.openAt.toISOString());
  const setSetting = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  setSetting.run("season", JSON.stringify({ year: config.seasonYear, timezone: config.timezone }));
  setSetting.run("main_gift", JSON.stringify(catalog.mainGift ?? null));
}

export function readSetting(db, key) {
  return db.prepare("SELECT value FROM settings WHERE key = ?").get(key)?.value ?? null;
}
