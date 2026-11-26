import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const catalogPath = path.join(root, "content", "gifts.json");
const catalog = JSON.parse(await fs.readFile(catalogPath, "utf8"));
if (!Array.isArray(catalog.gifts) || catalog.gifts.length !== 31) throw new Error("Catalog must contain exactly 31 gifts");
const numbers = catalog.gifts.map((gift) => gift.number);
if (new Set(numbers).size !== 31 || numbers.some((number, index) => number !== index + 1)) throw new Error("Gift numbers must be unique and run from 1 to 31");
for (const gift of catalog.gifts) {
  for (const key of ["title", "clueTitle", "clueText", "image"]) {
    if (!gift[key]) throw new Error(`Gift ${gift.number} is missing ${key}`);
  }
  const imagePath = path.resolve(root, gift.image);
  if (!imagePath.startsWith(`${root}${path.sep}`) || !(await exists(imagePath))) throw new Error(`Gift ${gift.number} image is missing: ${gift.image}`);
}
console.log(`Catalog valid: ${catalog.gifts.length} gifts and all images present.`);

async function exists(filePath) {
  try { await fs.access(filePath); return true; } catch { return false; }
}
