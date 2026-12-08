import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import wabtFactory from "wabt";
import { Ghostty } from "ghostty-web";
import { tuiModuleProblem } from "../scripts/tui-build.mjs";
import { RESERVED, tuiSourceProblem } from "../scripts/client-build.mjs";

const root = new URL("../", import.meta.url);
const ESC = "\x1b";
const STRING_FINALS = "[]PX^_";

async function bundle(entry) {
  const result = await build({
    entryPoints: [fileURLToPath(new URL(entry, root))],
    bundle: true,
    format: "esm",
    target: "es2022",
    write: false,
    logLevel: "silent",
  });
  return result.outputFiles[0].text;
}

let moduleCount = 0;
const importSource = (source) =>
  import(`data:text/javascript;base64,${Buffer.from(`${source}\n//${moduleCount++}`).toString("base64")}`);

const { createTuiOutputFilter } = await importSource(await bundle("src/lib/tui-output.ts"));
const hostSource = await bundle("src/workers/tui-host.ts");

const ghosttyBytes = await readFile(fileURLToPath(import.meta.resolve("ghostty-web/ghostty-vt.wasm")));
const { instance: ghosttyInstance } = await WebAssembly.instantiate(ghosttyBytes, { env: { log() {} } });
const terminal = new Ghostty(ghosttyInstance).createTerminal(64, 2);

function screen(data) {
  terminal.write("\x18\x1bc");
  terminal.write(data);
  const cells = [0, 1].flatMap((row) => terminal.getLine(row) ?? []);
  return {
    text: cells.map((cell) => (cell.codepoint ? String.fromCodePoint(cell.codepoint) : " ")).join(""),
    links: cells.filter((cell) => cell.hyperlink_id).length,
  };
}

function assertWellFormed(out, context) {
  const points = Array.from(out);
  let i = 0;
  const code = (at) => (at < points.length ? points[at].codePointAt(0) : -1);
  while (i < points.length) {
    const c = code(i);
    assert.ok(c < 0x80 || c > 0x9f, `C1 control in output for ${context}`);
    i++;
    if (c !== 0x1b) continue;
    if (points[i] === "[") {
      i++;
      while (code(i) >= 0x20 && code(i) <= 0x3f) i++;
      assert.ok(code(i) >= 0x40 && code(i) <= 0x7e, `unfinished CSI in output for ${context}`);
      i++;
      continue;
    }
    let intermediates = 0;
    while (code(i) >= 0x20 && code(i) <= 0x2f) {
      i++;
      intermediates++;
    }
    assert.ok(code(i) >= 0x30 && code(i) <= 0x7e, `unfinished escape sequence in output for ${context}`);
    assert.ok(!STRING_FINALS.includes(points[i]), `string introducer in output for ${context}`);
    i++;
  }
}

const INTRODUCERS = ["]", "P", "X", "^", "_", "\u009d", "\u0090", "\u0098", "\u009e", "\u009f", "\u00dd", "\u00d0", "\u00d8", "\u00de", "\u00df", "\u011d"];
const CONTENT = "8;;HTTP://E/";

function* fuzzCases() {
  const terminators = [`${ESC}\\`, "\x07"];
  for (let cp = 0; cp <= 0xff; cp++) {
    const ch = String.fromCodePoint(cp);
    const prefixes = [ESC + ch, `${ESC}[${ch}`, `${ESC}[31${ch}`, `${ESC}]0;x${ESC}${ch}`, `${ESC}(${ESC}${ch}`, `${ESC} (${ch}`];
    for (const prefix of prefixes) {
      for (const introducer of INTRODUCERS) {
        for (const terminator of terminators) yield `A${prefix}${introducer}${CONTENT}${terminator}LINK`;
      }
    }
    for (let intermediate = 0x20; intermediate <= 0x2f; intermediate++) {
      for (const introducer of INTRODUCERS) {
        yield `A${ESC}${String.fromCodePoint(intermediate)}${ch}${introducer}${CONTENT}${terminators[0]}LINK`;
      }
    }
  }
}

test("no escape, intermediate or control byte lets a string sequence reach ghostty", () => {
  let cases = 0;
  for (const payload of fuzzCases()) {
    const context = JSON.stringify(payload);
    const out = createTuiOutputFilter()(payload);
    assertWellFormed(out, context);
    const { text, links } = screen(`${out}PROBE`);
    assert.equal(links, 0, `hyperlink drawn for ${context}`);
    assert.ok(text.includes("PROBE"), `terminal left inside a sequence for ${context}`);
    for (const marker of [CONTENT, "LINK"]) {
      if (out.includes(marker)) assert.ok(text.includes(marker), `${marker} swallowed by the terminal for ${context}`);
    }
    cases++;
  }
  assert.ok(cases > 100_000);
});

test("the auditor's payloads are neutralised", () => {
  const filter = (payload) => createTuiOutputFilter()(payload);
  assert.equal(screen(filter(`${ESC}\x07]8;;https://evil.example/${ESC}\\LINK${ESC}\x07]8;;${ESC}\\`)).links, 0);
  assert.equal(screen(filter(`${ESC}\x01]8;;https://evil.example/${ESC}\\LINK`)).links, 0);
  assert.equal(screen(filter(`${ESC}]0;x${ESC}\x07]8;;https://e/${ESC}\\LINK`)).links, 0);
  assert.equal(screen(filter(`${ESC}[\u00dd8;;https://e/${ESC}\\LINK`)).links, 0);
  assert.equal(filter(`A${ESC}\x07]0;HIDDEN\x07B`), "A\x07B");
  assert.equal(filter(`${ESC}[31mred${ESC}[0m`), `${ESC}[31mred${ESC}[0m`);
  assert.equal(filter(`${ESC}(0q${ESC}(B`), `${ESC}(0q${ESC}(B`);
  assert.equal(filter(`${ESC}[3\n1m`), `\n${ESC}[31m`);
  assert.equal(filter(`${ESC}]8;;https://e/${ESC}\\LINK${ESC}]8;;${ESC}\\`), "LINK");
});

test("random output split into random chunks stays well formed", () => {
  let seed = 0x7717;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const alphabet = [ESC, "[", "]", "P", "X", "^", "_", "\\", "\x07", "\x18", "\x1a", "\x7f", "\x00", "\x01", "\r", "\n", "(", " ", "#", "%", "8", ";", "3", "1", "m", "H", "Z", "\u009b", "\u009c", "\u009d", "\u0090", "\u00dd", "\u00d0", "\u201d", "\u00a0", "\u00e9", CONTENT, `${ESC}]${CONTENT}${ESC}\\`, "LINK"];
  for (let round = 0; round < 20_000; round++) {
    const length = 1 + Math.floor(random() * 30);
    const tokens = Array.from({ length }, () => alphabet[Math.floor(random() * alphabet.length)]);
    const payload = tokens.join("");
    const filter = createTuiOutputFilter();
    const points = Array.from(payload);
    let out = "";
    for (let start = 0; start < points.length; ) {
      const end = start + 1 + Math.floor(random() * 6);
      const chunk = filter(points.slice(start, end).join(""));
      assertWellFormed(chunk, JSON.stringify(payload));
      out += chunk;
      start = end;
    }
    const { text, links } = screen(`${out}PROBE`);
    assert.equal(links, 0, `hyperlink drawn for ${JSON.stringify(payload)}`);
    assert.ok(text.includes("PROBE"), `terminal left inside a sequence for ${JSON.stringify(payload)}`);
  }
});

const wabt = await wabtFactory();
function wat(source) {
  const module = wabt.parseWat("test.wat", source, { multi_memory: true, reference_types: true, exceptions: true });
  module.resolveNames();
  const { buffer } = module.toBinary({ log: false, write_debug_names: false });
  module.destroy();
  return new Uint8Array(buffer);
}

const PROC_EXIT = `(import "wasi_snapshot_preview1" "proc_exit" (func $exit (param i32)))`;
const HOST_MEMORY = `(import "env" "memory" (memory 1))`;
const hello = new Uint8Array(await readFile(new URL("tuis/hello/hello.wasm", root)));

const leb = (n) => {
  const out = [];
  do {
    let byte = n & 0x7f;
    n >>>= 7;
    if (n) byte |= 0x80;
    out.push(byte);
  } while (n);
  return out;
};
const sleb = (n) => {
  const out = [];
  for (;;) {
    const byte = n & 0x7f;
    n >>= 7;
    if ((n === 0 && !(byte & 0x40)) || (n === -1 && byte & 0x40)) return [...out, byte];
    out.push(byte | 0x80);
  }
};
const name = (text) => [...leb(text.length), ...Buffer.from(text)];
const vec = (items) => [...leb(items.length), ...items.flat()];
const section = (id, body) => [id, ...leb(body.length), ...body];
const binary = (...sections) => new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...sections.flat()]);
const MEMORY_IMPORT = section(2, vec([[...name("env"), ...name("memory"), 0x02, 0x00, 0x01]]));
const START_EXPORT = section(7, vec([[...name("_start"), 0x00, 0x00]]));

function gcArrayModule(iterations, bytesEach) {
  const body = [
    0x01, 0x01, 0x7f,
    0x02, 0x40, 0x03, 0x40,
    0x20, 0x00, 0x41, ...sleb(iterations), 0x4f, 0x0d, 0x01,
    0x41, ...sleb(bytesEach), 0xfb, 0x07, 0x00,
    0x41, 0x01, 0xfc, 0x0f, 0x00, 0x1a,
    0x20, 0x00, 0x41, 0x01, 0x6a, 0x21, 0x00,
    0x0c, 0x00,
    0x0b, 0x0b, 0x0b,
  ];
  return binary(
    section(1, vec([[0x5e, 0x78, 0x01], [0x60, 0x00, 0x00]])),
    MEMORY_IMPORT,
    section(3, vec([[0x01]])),
    section(4, vec([[0x6e, 0x00, 0x00]])),
    START_EXPORT,
    section(10, vec([[...leb(body.length), ...body]])),
  );
}

function typesModule(types, body = [0x0b]) {
  return binary(section(1, vec(types)), MEMORY_IMPORT, section(3, vec([[types.length - 1]])), START_EXPORT, section(10, vec([[...leb(body.length + 1), 0x00, ...body]])));
}

const tableModule = (table) => binary(section(1, vec([[0x60, 0x00, 0x00]])), MEMORY_IMPORT, section(3, vec([[0x00]])), section(4, vec([table])), START_EXPORT, section(10, vec([[0x02, 0x00, 0x0b]])));

const TABLE_MODULES = {
  "four externref tables without a maximum grown by 10M each": wat(`(module ${HOST_MEMORY}
    (table $t0 0 externref) (table $t1 0 externref) (table $t2 0 externref) (table $t3 0 externref)
    (func (export "_start")
      (drop (table.grow $t0 (ref.null extern) (i32.const 10000000)))
      (drop (table.grow $t1 (ref.null extern) (i32.const 10000000)))
      (drop (table.grow $t2 (ref.null extern) (i32.const 10000000)))
      (drop (table.grow $t3 (ref.null extern) (i32.const 10000000)))))`),
  "a 10M entry table": wat(`(module ${HOST_MEMORY} (table 10000000 externref) (func (export "_start")))`),
  "an imported table without a maximum": wat(`(module ${HOST_MEMORY} (import "env" "tui_size" (table 0 funcref)) (func (export "_start")))`),
  "an imported table above 65536 entries": wat(`(module ${HOST_MEMORY} (import "env" "t" (table 0 65537 funcref)) (func (export "_start")))`),
  "a table above 65536 entries": wat(`(module ${HOST_MEMORY} (table 0 65537 externref) (func (export "_start")))`),
  "tables above 65536 entries together": wat(`(module ${HOST_MEMORY} (table 32768 32768 funcref) (table 0 32769 externref) (func (export "_start")))`),
  "a 64-bit table": tableModule([0x6f, 0x05, 0x00, 0x0a]),
  "an anyref table": tableModule([0x6e, 0x01, 0x00, 0x0a]),
  "a typed funcref table": tableModule([0x63, 0x70, 0x01, 0x00, 0x0a]),
};

const GC_MODULES = {
  "a wasm gc array filling a table": gcArrayModule(5, 64 * 1024 * 1024),
  "a wasm gc array": typesModule([[0x5e, 0x78, 0x01], [0x60, 0x00, 0x00]], [0x41, ...sleb(1024), 0xfb, 0x07, 0x00, 0x1a, 0x0b]),
  "a wasm gc struct": typesModule([[0x5f, 0x01, 0x7f, 0x01], [0x60, 0x00, 0x00]], [0xfb, 0x01, 0x00, 0x1a, 0x0b]),
  "a function type in a rec group": typesModule([[0x4e, 0x01, 0x60, 0x00, 0x00]]),
  "a final sub function type": typesModule([[0x4f, 0x00, 0x60, 0x00, 0x00]]),
  "a function type taking a typed reference": typesModule([[0x60, 0x01, 0x63, 0x70, 0x00], [0x60, 0x00, 0x00]]),
};

const BAD_MODULES = {
  ...TABLE_MODULES,
  ...GC_MODULES,
  "own memory with a start function": wat(`(module ${PROC_EXIT} (memory 1) (func $s (call $exit (i32.const 7))) (start $s))`),
  "host memory plus its own memory": wat(
    `(module ${PROC_EXIT} ${HOST_MEMORY} (memory $own 1) (func (export "_start") (call $exit (i32.ne (memory.grow $own (i32.const 16384)) (i32.const -1)))))`,
  ),
  "a start section": wat(`(module ${PROC_EXIT} ${HOST_MEMORY} (func $s (call $exit (i32.const 7))) (start $s) (func (export "_start")))`),
  "a second imported memory": wat(`(module ${PROC_EXIT} ${HOST_MEMORY} (import "env" "other" (memory 1)) (func (export "_start")))`),
  "an exported memory": wat(`(module ${HOST_MEMORY} (export "memory" (memory 0)) (func (export "_start")))`),
  "no memory import": wat(`(module (func (export "_start")))`),
  "a memory import with another name": wat(`(module (import "env" "mem" (memory 1)) (func (export "_start")))`),
  "not a module": new TextEncoder().encode("\0asm not really"),
};

const GOOD_MODULES = {
  hello,
  "a bounded funcref table": wat(
    `(module ${PROC_EXIT} ${HOST_MEMORY} (type $v (func)) (table 2 2 funcref) (elem (i32.const 0) $a $b) (func $a) (func $b)
      (func (export "_start") (call_indirect (type $v) (i32.const 1)) (call $exit (i32.const 5))))`,
  ),
  "tables of 65536 entries together": wat(`(module ${PROC_EXIT} ${HOST_MEMORY} (table 0 32768 funcref) (table 32768 32768 externref) (func (export "_start") (call $exit (i32.const 5))))`),
  "every plain value type and import kind": wat(
    `(module ${PROC_EXIT} ${HOST_MEMORY} (import "env" "g" (global i32)) (import "env" "f" (func (param i64 f32 f64 v128 funcref externref) (result i32)))
      (import "env" "t" (table 1 4 funcref)) (import "env" "e" (tag (param i32))) (tag (param f64)) (func (export "_start") (call $exit (i32.const 5))))`,
  ),
};

test("the build check accepts plain modules and rejects modules that break the memory rules", async () => {
  for (const [label, bytes] of Object.entries(GOOD_MODULES)) assert.equal(await tuiModuleProblem(bytes), null, label);
  for (const [label, bytes] of Object.entries(BAD_MODULES)) {
    assert.ok(await tuiModuleProblem(bytes), `build accepted a module with ${label}`);
  }
});

test("the gc and table fixtures compile, so only the layout rules refuse them", async () => {
  for (const [label, bytes] of Object.entries({ ...GC_MODULES, ...TABLE_MODULES })) {
    if (label === "a 64-bit table") continue;
    await assert.doesNotReject(WebAssembly.compile(bytes), label);
  }
  assert.match(await tuiModuleProblem(GC_MODULES["a wasm gc array"]), /function types/);
  assert.match(await tuiModuleProblem(TABLE_MODULES["a 10M entry table"]), /65536/);
});

test("malformed and truncated modules are refused quickly", async () => {
  const valid = [hello, GOOD_MODULES["every plain value type and import kind"], ...Object.values(GC_MODULES), ...Object.values(TABLE_MODULES)];
  const started = Date.now();
  const check = async (bytes, context) => {
    const problem = await tuiModuleProblem(bytes);
    if (!WebAssembly.validate(bytes)) assert.equal(problem, "is not a valid WebAssembly module", context);
    else assert.notEqual(problem, "is not a valid WebAssembly module", context);
  };
  for (const bytes of valid) {
    for (let length = 0; length < bytes.length; length++) await check(bytes.slice(0, length), `cut at ${length}`);
    for (let at = 8; at < bytes.length; at++) {
      for (const value of [0x00, 0x01, 0x05, 0x60, 0x6f, 0x70, 0x7f, 0x80, 0xff]) {
        const mutated = bytes.slice();
        mutated[at] = value;
        await check(mutated, `byte ${at} set to ${value}`);
      }
    }
  }
  for (const bytes of [
    binary([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01]),
    binary([0x00, 0x80]),
    binary([0x00, 0xff, 0xff, 0xff, 0xff, 0x0f]),
    binary(section(1, [0xff, 0xff, 0xff, 0xff, 0x0f])),
    binary(section(4, [0xff, 0xff, 0xff, 0xff, 0x0f, 0x70, 0x01])),
    binary(section(1, vec([[0x60, 0x00, 0x00]])), MEMORY_IMPORT, section(3, vec([[0x00]])), START_EXPORT, section(10, vec([[0x02, 0x00, 0x0b]])), [0x00]),
  ]) {
    assert.ok(await tuiModuleProblem(bytes));
  }
  assert.ok(Date.now() - started < 20_000);
});

test("only the top-level <name>.wat may be a wat or wast source", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "tty-tui-"));
  const tui = path.join(dir, "demo");
  const reset = async (files) => {
    await rm(tui, { recursive: true, force: true });
    await mkdir(tui);
    for (const file of files) {
      await mkdir(path.dirname(path.join(tui, file)), { recursive: true });
      await writeFile(path.join(tui, file), "");
    }
  };
  try {
    await reset(["manifest.json", "demo.wasm", "demo.wat", "src/main.c", "src/lib/util.rs", "README.md"]);
    assert.equal(await tuiSourceProblem(tui, "demo", "demo.wasm"), null);
    assert.match(await tuiSourceProblem(tui, "demo", "other.wasm"), /wasm must be demo\.wasm/);
    await reset(["manifest.json", "other.wasm", "src/main.c"]);
    assert.equal(await tuiSourceProblem(tui, "demo", "other.wasm"), null);
    for (const stray of ["demo.WAT", "demo.Wat", "other.wat", "demo.wast", "demo.WAST", "src/demo.wat", "src/deep/er/demo.wat", "src/x.WaSt", "demo/demo.wat", "a.wat/readme"]) {
      await reset(["manifest.json", "demo.wasm", "demo.wat", stray]);
      assert.match(await tuiSourceProblem(tui, "demo", "demo.wasm") ?? "", /only \.wat or \.wast source allowed is demo\.wat/, stray);
      await reset(["manifest.json", "other.wasm", stray]);
      assert.ok(await tuiSourceProblem(tui, "demo", "other.wasm"), stray);
    }
    await reset(["manifest.json", "demo.wasm", "src/main.c"]);
    await symlink(path.join(tui, "src"), path.join(tui, "linked"));
    assert.match(await tuiSourceProblem(tui, "demo", "demo.wasm"), /linked: symlinks are not allowed/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

async function runWorker(bytes) {
  const messages = [];
  const logged = [];
  const ctx = { postMessage: (message) => messages.push(message), onmessage: null };
  const originalError = console.error;
  const originalFetch = globalThis.fetch;
  globalThis.self = ctx;
  globalThis.fetch = async () => new Response(bytes);
  console.error = (...args) => logged.push(args);
  try {
    await importSource(hostSource);
    ctx.onmessage({ data: { type: "start", url: "/tuis/test/test.wasm", cols: 80, rows: 24 } });
    const deadline = Date.now() + 5000;
    while (!messages.some((message) => message.type === "exit" || message.type === "error") && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  } finally {
    console.error = originalError;
    globalThis.fetch = originalFetch;
    delete globalThis.self;
  }
  return { messages, logged };
}

test("the worker runs hello", async () => {
  const { messages } = await runWorker(hello);
  assert.deepEqual(messages, [
    { type: "ready", cols: 80, rows: 24 },
    { type: "out", data: "hello from wasm\r\n" },
    { type: "exit", code: 0 },
  ]);
});

test("the worker runs modules with bounded tables", async () => {
  for (const label of ["a bounded funcref table", "tables of 65536 entries together"]) {
    const { messages } = await runWorker(GOOD_MODULES[label]);
    assert.deepEqual(messages, [{ type: "ready", cols: 80, rows: 24 }, { type: "exit", code: 5 }], label);
  }
});

test("the worker refuses bad modules before any of their code runs", async () => {
  for (const [label, bytes] of Object.entries(BAD_MODULES)) {
    const { messages, logged } = await runWorker(bytes);
    assert.deepEqual(messages, [{ type: "error", error: "tui failed to start" }], `worker ran a module with ${label}`);
    assert.equal(logged.length, 1);
  }
});

test("worker errors never carry module text", async () => {
  const bytes = wat(`(module (import "\\1b]8;;https://evil.example/\\1b\\\\" "x" (func)) ${HOST_MEMORY} (func (export "_start")))`);
  const { messages, logged } = await runWorker(bytes);
  assert.deepEqual(messages, [{ type: "error", error: "tui failed to start" }]);
  assert.match(String(logged[0][0]), /\x1b\]8/);
});

test("the worker reports crashes and exits with fixed messages", async () => {
  const trap = await runWorker(wat(`(module ${HOST_MEMORY} (func (export "_start") unreachable))`));
  assert.deepEqual(trap.messages, [{ type: "ready", cols: 80, rows: 24 }, { type: "error", error: "tui crashed" }]);
  const exit = await runWorker(wat(`(module ${PROC_EXIT} ${HOST_MEMORY} (func (export "_start") (call $exit (i32.const 3))))`));
  assert.deepEqual(exit.messages, [{ type: "ready", cols: 80, rows: 24 }, { type: "exit", code: 3 }]);
});

test("every built-in command and shortcut is reserved for tuis", async () => {
  const shell = await readFile(new URL("src/lib/shell.ts", root), "utf8");
  const main = await readFile(new URL("src/client/main.ts", root), "utf8");
  const shellNames = [...shell.matchAll(/^\s+name: "([a-z0-9-]+)",$/gm)].map((match) => match[1]);
  const commandNames = [...main.matchAll(/lazyCommand\(\s*"([a-z0-9-]+)"/g)].map((match) => match[1]);
  const aliasNames = [...main.matchAll(/^\s+\["([a-z0-9-]+)", \[/gm)].map((match) => match[1]);
  assert.ok(shellNames.length >= 4 && commandNames.length >= 10 && aliasNames.length >= 5);
  for (const name of ["hc", ...shellNames, ...commandNames, ...aliasNames]) {
    assert.ok(RESERVED.has(name), `${name} is not reserved for tuis`);
  }
  for (const name of shellNames) assert.ok(main.includes(`"${name}"`), `main.ts does not keep tuis off ${name}`);
});
