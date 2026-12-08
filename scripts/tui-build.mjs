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

const SECTION_TYPE = 1;
const SECTION_IMPORT = 2;
const SECTION_TABLE = 4;
const SECTION_MEMORY = 5;
const SECTION_START = 8;
const FUNC_TYPE = 0x60;
const VALUE_TYPES = new Set([0x7f, 0x7e, 0x7d, 0x7c, 0x7b, 0x70, 0x6f]);
const TABLE_TYPES = new Set([0x70, 0x6f]);
const LIMITS_WITH_MAX = 0x01;
const MAX_TABLE_ENTRIES = 65536;
const TYPE_PROBLEM = "may only declare function types, wasm gc types are not supported";
const TABLE_PROBLEM = `needs a maximum on every funcref or externref table, at most ${MAX_TABLE_ENTRIES} entries in all`;
const IMPORT_PROBLEM = "has an unsupported import";

function reader(bytes, start, end) {
  let offset = start;
  const byte = () => {
    if (offset >= end) throw new Error("truncated section");
    return bytes[offset++];
  };
  return {
    byte,
    u32() {
      let value = 0;
      for (let shift = 0; shift <= 28; shift += 7) {
        const next = byte();
        value += (next & 0x7f) * 2 ** shift;
        if (next < 0x80) return value;
      }
      throw new Error("malformed integer");
    },
    skip(count) {
      if (count > end - offset) throw new Error("truncated section");
      offset += count;
    },
    get offset() {
      return offset;
    },
    get done() {
      return offset === end;
    },
  };
}

function sections(bytes) {
  const top = reader(bytes, 8, bytes.length);
  const list = [];
  while (!top.done) {
    const id = top.byte();
    const size = top.u32();
    list.push({ id, body: reader(bytes, top.offset, top.offset + size) });
    top.skip(size);
  }
  return list;
}

function layoutProblem(bytes) {
  let entries = 0;
  const tableFits = (body) => {
    if (!TABLE_TYPES.has(body.byte()) || body.byte() !== LIMITS_WITH_MAX) return false;
    body.u32();
    entries += body.u32();
    return entries <= MAX_TABLE_ENTRIES;
  };
  for (const { id, body } of sections(bytes)) {
    if (id === SECTION_MEMORY) return "defines its own memory, link with --import-memory";
    if (id === SECTION_START) return "has a start section, export _start instead";
    if (id === SECTION_TYPE) {
      for (let count = body.u32(); count > 0; count--) {
        if (body.byte() !== FUNC_TYPE) return TYPE_PROBLEM;
        for (let list = 0; list < 2; list++) {
          for (let n = body.u32(); n > 0; n--) if (!VALUE_TYPES.has(body.byte())) return TYPE_PROBLEM;
        }
      }
    }
    if (id === SECTION_IMPORT) {
      for (let count = body.u32(); count > 0; count--) {
        body.skip(body.u32());
        body.skip(body.u32());
        const kind = body.byte();
        if (kind === 0) body.u32();
        else if (kind === 1) {
          if (!tableFits(body)) return TABLE_PROBLEM;
        } else if (kind === 2) {
          const flags = body.byte();
          if (flags > LIMITS_WITH_MAX) return "must import env.memory as an unshared 32-bit memory";
          body.u32();
          if (flags === LIMITS_WITH_MAX) body.u32();
        } else if (kind === 3) {
          if (!VALUE_TYPES.has(body.byte())) return IMPORT_PROBLEM;
          body.byte();
        } else if (kind === 4) {
          body.byte();
          body.u32();
        } else return IMPORT_PROBLEM;
      }
    }
    if (id === SECTION_TABLE) {
      for (let count = body.u32(); count > 0; count--) if (!tableFits(body)) return TABLE_PROBLEM;
    }
  }
  return null;
}

export async function tuiModuleProblem(bytes) {
  let module;
  try {
    module = await WebAssembly.compile(bytes);
  } catch {
    return "is not a valid WebAssembly module";
  }
  let problem;
  try {
    problem = layoutProblem(bytes);
  } catch {
    return "is not a valid WebAssembly module";
  }
  if (problem) return problem;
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
