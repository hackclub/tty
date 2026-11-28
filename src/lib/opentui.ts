import { dim, error } from "./ansi";
import { OPEN_TUI_PATH } from "./chat-shared.mjs";
import type { Command, PassthroughMode } from "./shell";

const decoder = new TextDecoder();

export function openTuiCommand(): Command {
  return {
    name: "submit",
    help: [["hc submit", "draft a ysws project submission"]],
    async run(_args, { shell }) {
      const protocol = location.protocol === "https:" ? "wss:" : "ws:";
      const url = `${protocol}//${location.host}${OPEN_TUI_PATH}?cols=${shell.cols}&rows=${shell.rows}`;
      const socket = new WebSocket(url);
      socket.binaryType = "arraybuffer";

      let active = false;
      let closing = false;
      let ready = false;
      const setArt = (on: boolean) => document.body.classList.toggle("tui-passthrough", on);

      const leave = (message?: string) => {
        if (!active) return;
        active = false;
        setArt(false);
        if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) socket.close();
        shell.exitPassthrough(message ?? dim("tui submit exited"));
      };

      const mode: PassthroughMode = {
        onData(data) {
          if (closing || !ready) return;
          if (data === "\x03") {
            closing = true;
            leave();
            return;
          }
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "key", data }));
        },
        onResize(cols, rows) {
          if (!closing && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "resize", cols, rows }));
        },
        exit() {
          closing = true;
          setArt(false);
          if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) socket.close();
        },
      };

      const timeout = setTimeout(() => {
        if (!ready) leave(error("opentui did not start in time"));
      }, 10_000);

      active = true;
      setArt(true);
      shell.enterPassthrough(mode);

      socket.onopen = () => {
        ready = true;
        clearTimeout(timeout);
        socket.send(JSON.stringify({ type: "resize", cols: shell.cols, rows: shell.rows }));
      };
      socket.onmessage = (event) => {
        if (!active) return;
        if (event.data instanceof ArrayBuffer) shell.write(decoder.decode(event.data));
        else if (typeof event.data === "string") shell.write(event.data);
      };
      socket.onerror = () => {
        clearTimeout(timeout);
        leave(error("opentui connection failed"));
      };
      socket.onclose = () => {
        clearTimeout(timeout);
        leave();
      };
    },
  };
}
