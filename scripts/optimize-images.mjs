import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { contentRoot, projectRoot } from "../server/config.mjs";

const catalogPath = path.join(contentRoot, "gifts.json");
const catalog = JSON.parse(await fs.readFile(catalogPath, "utf8"));
const outputRoot = path.join(contentRoot, "gifts");
await fs.mkdir(outputRoot, { recursive: true });
let before = 0;
let after = 0;
const originals = new Set();

// 768 px covers even the larger image cards on a Retina screen.
// Do not re-encode existing output: repeated runs must preserve its quality.
for (const gift of catalog.gifts) {
  const source = path.resolve(projectRoot, gift.image);
  if (!source.startsWith(`${contentRoot}${path.sep}`)) throw new Error(`Invalid image path: ${gift.image}`);
  const target = path.join(outputRoot, `${String(gift.number).padStart(2, "0")}.webp`);
  before += (await fs.stat(source)).size;
  if (source !== target) {
    await sharp(source).rotate().resize({ width: 768, height: 768, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 90, alphaQuality: 100, effort: 6 }).toFile(target);
    originals.add(source);
  }
  after += (await fs.stat(target)).size;
  gift.image = `content/gifts/${path.basename(target)}`;
}

await fs.writeFile(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`);
// Only discard sources after every output and the updated catalog are saved.
const used = new Set(catalog.gifts.map((gift) => path.resolve(projectRoot, gift.image)));
for (const source of originals) if (!used.has(source)) await fs.unlink(source);
console.log(`Gift images: ${(before / 1048576).toFixed(2)} → ${(after / 1048576).toFixed(2)} MiB (${(100 - after / before * 100).toFixed(1)}% smaller).`);
