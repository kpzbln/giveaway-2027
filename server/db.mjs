import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { contentRoot, seasonDates } from "./config.mjs";

const schema = `
  PRAGMA foreign_keys = ON;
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
    status TEXT NOT NULL DEFAULT 'selected' CHECK (status IN ('selected', 'redeemed')),
    redeemed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS gift_states_status_idx ON gift_states(status);
  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT,
    details TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS visits (
    id INTEGER PRIMARY KEY,
    ip TEXT NOT NULL,
    visited_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS visits_time_idx ON visits(visited_at DESC);
`;

export async function createDatabase(config, catalog) {
  if (config.dbPath !== ":memory:") await fs.mkdir(path.dirname(config.dbPath), { recursive: true });
  const db = new DatabaseSync(config.dbPath);
  db.exec(schema);
  seedCatalog(db, config, catalog);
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

function seedCatalog(db, config, catalog) {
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
}
