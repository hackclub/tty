import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import wabtFactory from "wabt";
import { assertRegularFile } from "./safe-fs.mjs";

const root = new URL("../", import.meta.url);
const tuisDir = new URL("tuis/", root);

const isPresent = (file) =>
  assertRegularFile(file, tuisDir).then(
    () => true,
    (err) => {
      if (err.code === "ENOENT") return false;
      throw err;
    },
  );

const SECTION_MEMORY = 5;
const SECTION_START = 8;

function sectionIds(bytes) {
  const ids = [];
  let offset = 8;
  while (offset < bytes.length) {
    ids.push(bytes[offset++]);
    let size = 0;
    for (let shift = 0; ; shift += 7) {
      if (offset >= bytes.length || shift > 28) throw new Error("malformed section header");
      const byte = bytes[offset++];
      size += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) break;
    }
    offset += size;
  }
  if (offset !== bytes.length) throw new Error("malformed section size");
  return ids;
}

export async function tuiModuleProblem(bytes) {
  let module;
  try {
    module = await WebAssembly.compile(bytes);
  } catch {
    return "is not a valid WebAssembly module";
  }
  const ids = sectionIds(bytes);
  if (ids.includes(SECTION_MEMORY)) return "defines its own memory, link with --import-memory";
  if (ids.includes(SECTION_START)) return "has a start section, export _start instead";
  const memories = WebAssembly.Module.imports(module).filter((entry) => entry.kind === "memory");
  if (memories.length !== 1 || memories[0].module !== "env" || memories[0].name !== "memory") {
    return "must import env.memory and no other memory";
  }
  if (WebAssembly.Module.exports(module).some((entry) => entry.kind === "memory")) return "must not export a memory";
  return null;
}

export async function buildTuiWat() {
  const dirs = await readdir(tuisDir, { withFileTypes: true }).catch(() => []);
  const watFiles = [];
  for (const dir of dirs) {
    if (dir.isSymbolicLink()) throw new Error(`tuis/${dir.name}: symlinks are not allowed`);
    if (!dir.isDirectory()) continue;
    const wat = new URL(`${dir.name}/${dir.name}.wat`, tuisDir);
    if (await isPresent(wat)) watFiles.push(wat);
  }
  if (!watFiles.length) return;
  const wabt = await wabtFactory();
  for (const wat of watFiles) {
    const source = await readFile(wat, "utf8");
    const module = wabt.parseWat(path.basename(wat.pathname), source);
    module.resolveNames();
    module.validate();
    const { buffer } = module.toBinary({ log: false, write_debug_names: false });
    module.destroy();
    const wasm = new URL(`${path.basename(path.dirname(wat.pathname))}.wasm`, new URL("./", wat));
    const bytes = Buffer.from(buffer);
    await isPresent(wasm);
    const existing = await readFile(wasm).catch(() => null);
    if (existing && existing.equals(bytes)) continue;
    await writeFile(wasm, bytes);
    console.log(`compiled ${path.basename(wat.pathname)}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildTuiWat();
}
