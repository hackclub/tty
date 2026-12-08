import { readFile, readdir, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CdnError, cdnConfigured, safeFilename, sniffImage, uploadToCdn } from "../server/cdn.mjs";
import { PRIZE_IMAGES } from "../src/lib/prize-images.mjs";

const dir = fileURLToPath(new URL("../public/prizes/", import.meta.url));
const mapFile = fileURLToPath(new URL("../src/lib/prize-images.mjs", import.meta.url));

if (!cdnConfigured()) {
  console.error("error: HACKCLUB_CDN_API_KEY is not set");
  process.exit(1);
}

const images = { ...PRIZE_IMAGES };
let failed = 0;

for (const file of (await readdir(dir)).sort()) {
  const path = `/prizes/${file}`;
  if (images[path]) {
    console.log(`skip ${path}`);
    continue;
  }
  const bytes = await readFile(join(dir, file));
  const type = sniffImage(bytes);
  if (!type) {
    console.error(`error: ${file} is not a png, jpeg, webp or gif image (${extname(file)})`);
    failed++;
    continue;
  }
  try {
    const { url } = await uploadToCdn({ bytes, filename: safeFilename(file, type), contentType: type });
    images[path] = url;
    console.log(`${path} --> ${url}`);
  } catch (err) {
    console.error(`error: ${file}: ${err instanceof CdnError ? err.message : err}`);
    failed++;
    if (err instanceof CdnError && err.status === 402) break;
  }
}

const body = Object.entries(images)
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([path, url]) => `  ${JSON.stringify(path)}: ${JSON.stringify(url)},`)
  .join("\n");

await writeFile(
  mapFile,
  `export const PRIZE_IMAGES = ${body ? `{\n${body}\n}` : "{}"};\n\nexport const mappedPrizeImage = (path) => (Object.hasOwn(PRIZE_IMAGES, path) ? PRIZE_IMAGES[path] : path);\n`,
);

console.log(`${Object.keys(images).length} mapped, ${failed} failed`);
process.exit(failed ? 1 : 0);
