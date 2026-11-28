import { dim, error } from "./ansi";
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

type Profile = { firstName: string; lastName: string; email: string; name: string; slackId: string };

const EMPTY_PROFILE: Profile = { firstName: "", lastName: "", email: "", name: "", slackId: "" };

type SessionProfile = { profile: Profile; loggedIn: boolean };

async function fetchProfile(): Promise<SessionProfile> {
  try {
    const res = await fetch("/api/auth/me", { cache: "no-store" });
    if (!res.ok) return { profile: { ...EMPTY_PROFILE }, loggedIn: false };
    const me = (await res.json()) as { user?: Partial<Profile> | null };
    if (!me.user) return { profile: { ...EMPTY_PROFILE }, loggedIn: false };
    const user = me.user;
    const str = (value: unknown) => (typeof value === "string" ? value : "");
    return {
      profile: {
        firstName: str(user.firstName),
        lastName: str(user.lastName),
        email: str(user.email),
        name: str(user.name),
        slackId: str(user.slackId),
      },
      loggedIn: true,
    };
  } catch {
    return { profile: { ...EMPTY_PROFILE }, loggedIn: false };
  }
}

export function wasmTuiCommand(tui: TuiEntry): Command {
  return {
    name: tui.name,
    help: [[tui.name, tui.summary]],
    async run(_args, { shell }) {
      let profile: Profile = { ...EMPTY_PROFILE };
      if (tui.requiresAuth) {
        const session = await fetchProfile();
        if (!session.loggedIn) {
          shell.println(error("run hc auth login first to draft a submission"));
          return;
        }
        profile = session.profile;
      }
      let worker: Worker;
      let active = false;
      let closing = false;
      let ready = false;
      const filterOutput = createTuiOutputFilter();
      const setArt = (on: boolean) => document.body.classList.toggle("tui-passthrough", on);

      const leave = (message?: string) => {
        if (!active) return;
        active = false;
        setArt(false);
        worker.terminate();
        shell.exitPassthrough(message ?? dim(`tui ${tui.name} exited`));
      };

      const mode: PassthroughMode = {
        onData(data) {
          if (closing || !ready) return;
          if (data === "\x03") {
            closing = true;
            leave();
            return;
          }
          worker.postMessage({ type: "key", data });
        },
        onResize(cols, rows) {
          if (!closing) worker.postMessage({ type: "resize", cols, rows });
        },
        exit() {
          closing = true;
          setArt(false);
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
      setArt(true);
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
          if (message.code !== 0) leave(error(`tui exited with code ${message.code}`));
          else leave();
        } else if (message.type === "error") {
          clearTimeout(timeout);
          leave(error(message.error));
        }
      };
      worker.onerror = () => {
        clearTimeout(timeout);
        leave(error("tui sandbox crashed"));
      };

      if (!active || closing) return;
      worker.postMessage({ type: "start", url: tui.url, cols: shell.cols, rows: shell.rows, profile });
    },
  };
}
