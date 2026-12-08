# Contributed TUIs

Every directory in `tuis/` with a `manifest.json` becomes a command in the terminal. The WASM file runs in a Web Worker in the visitor's browser. The server never executes contributed code.

## Add a TUI

```
tuis/my-app/
  manifest.json
  my-app.wasm
  my-app.wat          optional source, compiled by npm run tui:build
```

`manifest.json`:

```json
{
  "name": "my-app",
  "summary": "a short description shown in help",
  "wasm": "my-app.wasm"
}
```

- `name` must match the directory, be lowercase, and use only `a-z`, `0-9` and `-` (max 32 characters).
- `summary` must be 1-80 printable ASCII characters.
- `wasm` must be a `.wasm` file in the same directory, at most 2 MB.
- Reserved names: `hc` and every built-in command and shortcut (`help`, `about`, `clear`, `meow`, `auth`, `chat`, `prizes`, `shop`, `store`, `guide`, `guides`, `ideas`, `balance`, `projects`, `orders`, `refer`, `login`, `logout`, `whoami`). The build fails on a reserved name, and the terminal never lets a TUI replace a built-in command.
- Symlinks are rejected anywhere in a TUI directory: the directory, `manifest.json`, the `.wasm`, any `.wat` and everything else in it must be regular files or directories inside `tuis/`, or the build fails.
- Pull requests must include the source the `.wasm` was built from (C, Rust, Zig, WAT or similar) next to it so it can be reviewed. A PR that adds only a compiled `.wasm` is not accepted.
- The only WAT source allowed is `<name>.wat` next to the manifest. Any other `.wat` or `.wast` file or directory, in any letter case and at any depth, fails the build. When `<name>.wat` exists, the build compiles it to `<name>.wasm` and `wasm` must be `<name>.wasm`, or the build fails.

The command is available as both `my-app` and `hc my-app`. Adding or changing a TUI triggers a rebuild in dev.

## Compile

The worker implements a subset of WASI preview1. Build a `wasm32-wasi` / `wasm32-wasip1` binary exporting `_start` (the default for wasi-sdk, Zig and Rust WASI targets):

Link with `--import-memory` (and without `--export-memory` or `--growable-table`) so the worker supplies the capped 16 MB memory instead of the module defining its own:

```sh
clang --target=wasm32-wasi -Wl,--import-memory -Os -o my-app.wasm my-app.c
zig build-exe my-app.zig -target wasm32-wasi -OReleaseSmall -Wl,--import-memory -femit-bin=my-app.wasm
RUSTFLAGS="-C link-arg=--import-memory" cargo build --target wasm32-wasip1 --release
```

For WAT sources, name the file `<name>.wat` next to the manifest and run `npm run tui:build`. `npm run build` compiles it automatically too.

## Host ABI

Imports are limited to these functions. Anything else fails instantiation.

| Module | Function | Behaviour |
| --- | --- | --- |
| `wasi_snapshot_preview1` | `fd_write(fd, iovs, len, written)` | stdout (1) and stderr (2) render in the terminal. Other fds return `EBADF`. |
| `wasi_snapshot_preview1` | `fd_read(fd, iovs, len, read)` | stdin (0) only. Non-blocking: returns 0 bytes if no key is queued. Poll in a loop. Other fds return `EBADF`. |
| `wasi_snapshot_preview1` | `proc_exit(code)` | Ends the TUI. The prompt returns. |
| `wasi_snapshot_preview1` | `clock_time_get(clock, precision, ptr)` | Nanoseconds since epoch (`clock=0`) or monotonic time (`clock=1`). |
| `wasi_snapshot_preview1` | `random_get(ptr, len)` | Fills memory with cryptographic random bytes. |
| `env` | `tui_size(ptr)` | Writes `u32` columns at `ptr` and `u32` rows at `ptr + 4`. Call again after a resize. |
| `wasi_snapshot_preview1` | `environ_sizes_get`, `environ_get`, `args_sizes_get`, `args_get`, `fd_close`, `fd_seek`, `fd_fdstat_get`, `poll_oneoff`, `sched_yield` | Stubs. No environment variables, arguments or files are available. |

The module must import `env.memory`, which the worker caps at 256 pages (16 MB). Every type must be a plain function type, so Wasm GC structs and arrays are not allowed, and every table, defined or imported, must be a `funcref` or `externref` table with a declared maximum, at most 65536 entries across all tables (wasi-sdk, Rust and Zig emit one fixed-size table). A module that defines its own memory, imports any other memory, exports a memory, has a start section, declares any other type or has an unbounded, 64-bit or larger table is rejected: the build fails, and the worker compiles the module and checks it before instantiating it, so none of its code runs. Beyond `env.memory`, a TUI only gets what its module of at most 2 MB declares (code, globals and those bounded tables). CPU time is not capped: a TUI that never exits keeps its worker busy until Ctrl+C. Output is capped at 1 MB per second. The TUI is terminated when it exits, when Ctrl+C is pressed (also while it is still starting), or if it fails to start within 10 seconds. If it fails, the terminal prints a fixed message (`tui failed to start`, `tui crashed` or `tui exceeded output limit`) and the details go to the browser console. There is no DOM, `fetch`, filesystem, network or persistent storage.

OSC, DCS, APC, PM and SOS escape sequences and 8-bit C1 control bytes are stripped from TUI output before it reaches the terminal, so a TUI cannot draw hyperlinks, set the title or send device strings. CSI sequences (colour, cursor movement, erase, mode set/reset), other escape sequences and plain text pass through, but only as complete sequences of printable ASCII. An escape sequence interrupted by a non-ASCII character or a C1 byte is dropped; DEL inside one is ignored and other control characters are handled as a terminal would. When the TUI exits, the terminal is reset (attributes, scroll region, alternate screen, cursor, mouse and bracketed paste modes), `tui <name> exited` is printed, and the real prompt returns on a fresh line.

Terminal output uses the same conventions as the shell: ASCII, lowercase, no decoration. ANSI colour and cursor escapes are fine.
