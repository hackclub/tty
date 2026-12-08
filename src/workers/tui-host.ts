type StartMessage = { type: "start"; url: string; cols: number; rows: number };
type InputMessage = { type: "key"; data: string };
type ResizeMessage = { type: "resize"; cols: number; rows: number };
type StopMessage = { type: "stop" };
type WorkerMessage = StartMessage | InputMessage | ResizeMessage | StopMessage;

const ctx = self as unknown as {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent<WorkerMessage>) => void) | null;
};

const MAX_OUTPUT_PER_SECOND = 1_000_000;
const MAX_IOVS = 1024;
const EXIT = Symbol("exit");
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
const TYPE_PROBLEM = "module declares a type that is not a function type";
const TABLE_PROBLEM = "module has an unbounded or oversized table";
const IMPORT_PROBLEM = "module has an unsupported import";

class OutputLimitError extends Error {}

let memory = new WebAssembly.Memory({ initial: 16, maximum: 256 });
let cols = 80;
let rows = 24;
let windowStart = Date.now();
let windowBytes = 0;
let started = false;
let exited = false;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const input: number[] = [];

function post(message: unknown) {
  ctx.postMessage(message);
}

function view() {
  return new DataView(memory.buffer);
}

function write(bytes: Uint8Array) {
  const now = Date.now();
  if (now - windowStart > 1000) {
    windowStart = now;
    windowBytes = 0;
  }
  windowBytes += bytes.length;
  if (windowBytes > MAX_OUTPUT_PER_SECOND) throw new OutputLimitError();
  post({ type: "out", data: decoder.decode(bytes, { stream: true }) });
}

const wasi = {
  fd_write(fd: number, iovs: number, iovsLen: number, nwrittenPtr: number) {
    if (fd !== 1 && fd !== 2) return 8;
    if (iovsLen > MAX_IOVS) return 28;
    const dv = view();
    const lengths: number[] = [];
    let total = 0;
    for (let i = 0; i < iovsLen; i++) {
      const len = dv.getUint32(iovs + i * 8 + 4, true);
      total += len;
      if (total > MAX_OUTPUT_PER_SECOND) throw new OutputLimitError();
      lengths.push(len);
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (let i = 0; i < iovsLen; i++) {
      const ptr = dv.getUint32(iovs + i * 8, true);
      if (ptr + lengths[i] > memory.buffer.byteLength) return 21;
      merged.set(new Uint8Array(memory.buffer, ptr, lengths[i]), offset);
      offset += lengths[i];
    }
    write(merged);
    dv.setUint32(nwrittenPtr, total, true);
    return 0;
  },
  fd_read(fd: number, iovs: number, iovsLen: number, nreadPtr: number) {
    if (fd !== 0) return 8;
    const dv = view();
    let read = 0;
    for (let i = 0; i < iovsLen && input.length; i++) {
      const ptr = dv.getUint32(iovs + i * 8, true);
      const len = dv.getUint32(iovs + i * 8 + 4, true);
      const count = Math.min(len, input.length);
      for (let j = 0; j < count; j++) dv.setUint8(ptr + j, input.shift()!);
      read += count;
    }
    dv.setUint32(nreadPtr, read, true);
    return 0;
  },
  proc_exit(code: number) {
    post({ type: "exit", code });
    exited = true;
    throw EXIT;
  },
  clock_time_get(clock: number, _precision: number, ptr: number) {
    const ns = clock === 1 ? BigInt(Math.floor(performance.now() * 1e6)) : BigInt(Date.now()) * 1_000_000n;
    view().setBigInt64(ptr, ns, true);
    return 0;
  },
  random_get(ptr: number, len: number) {
    if (ptr + len > memory.buffer.byteLength) return 28;
    crypto.getRandomValues(new Uint8Array(memory.buffer, ptr, len));
    return 0;
  },
  environ_sizes_get(countPtr: number, sizePtr: number) {
    view().setUint32(countPtr, 0, true);
    view().setUint32(sizePtr, 0, true);
    return 0;
  },
  environ_get() {
    return 0;
  },
  args_sizes_get(countPtr: number, sizePtr: number) {
    view().setUint32(countPtr, 0, true);
    view().setUint32(sizePtr, 0, true);
    return 0;
  },
  args_get() {
    return 0;
  },
  fd_close() {
    return 0;
  },
  fd_seek() {
    return 29;
  },
  fd_fdstat_get(ptr: number) {
    view().setUint8(ptr, 2);
    return 0;
  },
  poll_oneoff() {
    return 0;
  },
  sched_yield() {
    return 0;
  },
};

const env = {
  memory,
  tui_size(ptr: number) {
    view().setUint32(ptr, cols, true);
    view().setUint32(ptr + 4, rows, true);
  },
};

type Reader = ReturnType<typeof reader>;

function reader(bytes: Uint8Array, start: number, end: number) {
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
    skip(count: number) {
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

function sections(bytes: Uint8Array) {
  const top = reader(bytes, 8, bytes.length);
  const list: { id: number; body: Reader }[] = [];
  while (!top.done) {
    const id = top.byte();
    const size = top.u32();
    list.push({ id, body: reader(bytes, top.offset, top.offset + size) });
    top.skip(size);
  }
  return list;
}

function layoutProblem(bytes: Uint8Array) {
  let entries = 0;
  const tableFits = (body: Reader) => {
    if (!TABLE_TYPES.has(body.byte()) || body.byte() !== LIMITS_WITH_MAX) return false;
    body.u32();
    entries += body.u32();
    return entries <= MAX_TABLE_ENTRIES;
  };
  for (const { id, body } of sections(bytes)) {
    if (id === SECTION_MEMORY) return "module defines its own memory";
    if (id === SECTION_START) return "module has a start section";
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
          if (flags > LIMITS_WITH_MAX) return "module imports a shared or 64-bit memory";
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

function moduleProblem(bytes: Uint8Array, module: WebAssembly.Module) {
  const problem = layoutProblem(bytes);
  if (problem) return problem;
  const memories = WebAssembly.Module.imports(module).filter((entry) => entry.kind === "memory");
  if (memories.length !== 1 || memories[0].module !== "env" || memories[0].name !== "memory") {
    return "module must import env.memory and no other memory";
  }
  if (WebAssembly.Module.exports(module).some((entry) => entry.kind === "memory")) return "module exports a memory";
  return null;
}

function failureMessage(err: unknown) {
  if (err instanceof OutputLimitError) return "tui exceeded output limit";
  return started ? "tui crashed" : "tui failed to start";
}

async function start(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`tui fetch failed: ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const module = await WebAssembly.compile(bytes);
  const problem = moduleProblem(bytes, module);
  if (problem) throw new Error(problem);
  const imports = { wasi_snapshot_preview1: wasi, env };
  const instance = await WebAssembly.instantiate(module, imports);
  started = true;
  post({ type: "ready", cols, rows });
  const entry = instance.exports._start ?? instance.exports.main;
  if (typeof entry === "function") (entry as () => void)();
  if (!exited) post({ type: "exit", code: 0 });
}

ctx.onmessage = (event) => {
  const message = event.data;
  if (message.type === "start") {
    start(message.url).catch((err: unknown) => {
      if (exited) return;
      console.error(err);
      post({ type: "error", error: failureMessage(err) });
    });
  } else if (message.type === "key") {
    for (const byte of encoder.encode(message.data)) input.push(byte);
  } else if (message.type === "resize") {
    cols = message.cols;
    rows = message.rows;
  }
};
