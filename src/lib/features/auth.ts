import { bold, cyan, dim, error, link, warning, yellow } from "../ansi";
import { sanitize } from "../chat-types";
import type { Command, Ctx } from "../shell";

export type User = {
  name: string;
  slackId: string;
  firstName: string;
  lastName: string;
  email: string;
};
export type SlackResult = { ok: true; already?: boolean } | { ok: false; reason?: string };
type Me = { user: User | null; slack?: SlackResult; channelUrl?: string | null };
type MeResponse = { user: Partial<User> | null; slack?: SlackResult; channelUrl?: string | null };

const POLL_MS = 1000;
const LOGIN_TIMEOUT_MS = 10 * 60_000;
const CLOSED_GRACE_MS = 3000;
const SPINNER = "|/-\\";

async function fetchMe(): Promise<Me | null> {
  try {
    const res = await fetch("/api/auth/me", { cache: "no-store" });
    if (!res.ok) return null;
    const data = (await res.json()) as MeResponse;
    return {
      ...data,
      user: data.user
        ? {
            name: data.user.name ?? "",
            slackId: data.user.slackId ?? "",
            firstName: data.user.firstName ?? "",
            lastName: data.user.lastName ?? "",
            email: data.user.email ?? "",
          }
        : null,
    };
  } catch {
    return null;
  }
}

export async function currentUser(): Promise<User | null> {
  return (await fetchMe())?.user ?? null;
}

const channel = (url: string | null | undefined) => (url ? link(url, "#tty") : bold("#tty"));

function printSlack(shell: Ctx["shell"], me: Me) {
  const { slack } = me;
  if (!slack) return;
  if (slack.ok) shell.println(`${slack.already ? "already in" : "added to"} ${channel(me.channelUrl)} on the Hack Club Slack`);
  else shell.println(warning(`could not add you to ${channel(me.channelUrl)}: ${sanitize(slack.reason ?? "unknown error")}`));
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

const loggedInAs = (u: User) => `${bold(sanitize(u.name))} ${dim(`(slack ${sanitize(u.slackId)})`)}`;

async function login({ shell, signal }: Ctx) {
  const existing = await currentUser();
  if (existing) {
    shell.println(`already logged in as ${loggedInAs(existing)}`);
    shell.println(dim(`run ${yellow("hc auth logout")}${dim(" to switch accounts")}`));
    return;
  }

  shell.println(`logging in with ${bold("Hack Club Auth")}`);
  const url = new URL("/api/auth/login", location.origin).href;
  const popup = window.open(url, "hca-login", "popup,width=520,height=760");
  if (popup) shell.println(`${dim("opening your browser... (did not open? ")}${link(url, "click here")}${dim(")")}`);
  else shell.println(`open this link to log in: ${link(url)}`);

  const started = Date.now();
  let closedAt: number | null = null;
  for (let tick = 0; !signal.aborted; tick++) {
    shell.write(`\r\x1b[2K${cyan(SPINNER[tick % SPINNER.length])} waiting for you to log in in the browser ${dim("(ctrl+c to cancel)")}`);
    await sleep(POLL_MS, signal);
    if (signal.aborted) break;

    const me = await fetchMe();
    const user = me?.user;
    if (me && user) {
      shell.write("\r\x1b[2K");
      shell.println(`logged in as ${loggedInAs(user)}`);
      printSlack(shell, me);
      shell.println(dim(`try ${yellow("hc chat")}${dim(" to talk with everyone here")}`));
      return;
    }

    if (popup?.closed) closedAt ??= Date.now();
    if (closedAt && Date.now() - closedAt > CLOSED_GRACE_MS) {
      shell.write("\r\x1b[2K");
      return shell.println(error("login window closed before finishing"));
    }
    if (Date.now() - started > LOGIN_TIMEOUT_MS) {
      shell.write("\r\x1b[2K");
      return shell.println(error(`login timed out, run ${yellow("hc auth login")} to try again`));
    }
  }
  shell.write("\r\x1b[2K");
  popup?.close();
}

async function logout({ shell }: Ctx) {
  const user = await currentUser();
  if (!user) return shell.println("you're not logged in");
  await fetch("/api/auth/logout", { method: "POST" });
  shell.println(`logged out ${dim(`(was ${sanitize(user.name)})`)}`);
}

async function status({ shell }: Ctx) {
  const user = await currentUser();
  if (user) shell.println(`logged in as ${loggedInAs(user)}`);
  else shell.println(`not logged in, run ${yellow("hc auth login")}`);
}

export const authCommand: Command = {
  name: "auth",
  help: [
    ["hc auth login", "log in with Hack Club Auth"],
    ["hc auth status", "who you're logged in as"],
    ["hc auth logout", "log out"],
  ],
  run(args, ctx) {
    switch (args[0]) {
      case "login":
        return login(ctx);
      case "logout":
        return logout(ctx);
      case "status":
      case undefined:
        return status(ctx);
      default:
        ctx.shell.println(`usage: hc auth ${yellow("login")}|${yellow("status")}|${yellow("logout")}`);
    }
  },
};
