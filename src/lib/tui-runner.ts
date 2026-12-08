import { dim, error } from "./ansi";
import { sanitize } from "./chat-types";
import { createTuiOutputFilter } from "./tui-output";
import type { Command, PassthroughMode } from "./shell";
import type { TuiEntry } from "../client/tui-registry.generated";

declare const TUI_WORKER_URL: string;
const WORKER_URL = TUI_WORKER_URL;

type WorkerEvent =
  | { type: "ready"; cols: number; rows: number }
  | { type: "out"; data: string }
  | { type: "exit"; code: number }
  | { type: "error"; error: string };

export function wasmTuiCommand(tui: TuiEntry): Command {
  return {
    name: tui.name,
    help: [[tui.name, tui.summary]],
    run(_args, { shell }) {
      let worker: Worker;
      let active = false;
      let closing = false;
      let ready = false;
      const filterOutput = createTuiOutputFilter();

      const leave = (message?: string) => {
        if (!active) return;
        active = false;
        worker.terminate();
        shell.exitPassthrough(message ?? dim(`tui ${tui.name} exited`));
      };

      const mode: PassthroughMode = {
        onData(data) {
          if (closing) return;
          if (data === "\x03") {
            closing = true;
            leave();
            return;
          }
          if (ready) worker.postMessage({ type: "key", data });
        },
        onResize(cols, rows) {
          if (!closing) worker.postMessage({ type: "resize", cols, rows });
        },
        exit() {
          closing = true;
          worker.terminate();
        },
      };

      try {
        worker = new Worker(WORKER_URL, { type: "module" });
      } catch {
        shell.println(error("could not start the tui sandbox"));
        return;
      }

      active = true;
      shell.enterPassthrough(mode);

      const timeout = setTimeout(() => {
        if (!ready) {
          closing = true;
          leave(error("tui did not start in time"));
        }
      }, 10_000);

      worker.onmessage = (event: MessageEvent<WorkerEvent>) => {
        const message = event.data;
        if (message.type === "ready") {
          ready = true;
          clearTimeout(timeout);
        } else if (message.type === "out") {
          shell.write(filterOutput(message.data));
        } else if (message.type === "exit") {
          clearTimeout(timeout);
          if (message.code !== 0) leave(error(`tui exited with code ${Number(message.code) | 0}`));
          else leave();
        } else if (message.type === "error") {
          clearTimeout(timeout);
          leave(error(sanitize(String(message.error)) || "tui failed to start"));
        }
      };
      worker.onerror = () => {
        clearTimeout(timeout);
        leave(error("tui sandbox crashed"));
      };

      worker.postMessage({ type: "start", url: tui.url, cols: shell.cols, rows: shell.rows });
    },
  };
}
