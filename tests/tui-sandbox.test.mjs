import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import wabtFactory from "wabt";
import { Ghostty } from "ghostty-web";
import { tuiModuleProblem } from "../scripts/tui-build.mjs";
import { RESERVED } from "../scripts/client-build.mjs";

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
  const module = wabt.parseWat("test.wat", source, { multi_memory: true });
  module.resolveNames();
  const { buffer } = module.toBinary({ log: false, write_debug_names: false });
  module.destroy();
  return new Uint8Array(buffer);
}

const PROC_EXIT = `(import "wasi_snapshot_preview1" "proc_exit" (func $exit (param i32)))`;
const HOST_MEMORY = `(import "env" "memory" (memory 1))`;
const hello = new Uint8Array(await readFile(new URL("tuis/hello/hello.wasm", root)));
const BAD_MODULES = {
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

test("the build check accepts hello and rejects modules that break the memory rules", async () => {
  assert.equal(await tuiModuleProblem(hello), null);
  for (const [label, bytes] of Object.entries(BAD_MODULES)) {
    assert.ok(await tuiModuleProblem(bytes), `build accepted a module with ${label}`);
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
