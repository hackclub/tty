import { accountGet, dateText, wrap } from "../account-api";
import { bold, dim, error, green, link, red, yellow } from "../ansi";
import { sanitize } from "../chat-types";
import type { Command, Shell } from "../shell";
import { formatWait } from "../queue-wait.mjs";

type Project = {
  id: string;
  name: string;
  description: string;
  codeUrl: string;
  demoUrl: string;
  screenshotUrl: string;
  hackatimeProjects: string[];
  status: string;
  approvedHours: number;
  approvedShells?: number;
  shellRate?: number | null;
  usedAi: boolean | null;
  aiUsage: string;
  makerNote?: string;
  challengeSlug?: string | null;
  challengeMultiplier?: number | null;
  isUpdate?: boolean;
  updates?: number;
  queue?: { stage: "t1" | "fraud" | "t2"; position: number | null; waitMinutes: number | null; thesis?: { stage: string | null; phase: string | null; sendState?: "failed" | "waiting" } } | null;
  updatedAt: string;
};

type Challenge = { slug: string; title: string; multiplier: number; endsAt: string; baseRate?: number; shellsPerHour?: number };
type Data = { projects: Project[]; queue?: { busy: boolean } | null; challenges?: Challenge[] };

const shells = (value: number) => `${value} ${value === 1 ? "shell" : "shells"}`;

function queueLine(project: Project) {
  if (project.status !== "submitted" || !project.queue) return "";
  const sendState = project.queue.thesis?.sendState;
  if (sendState === "failed") return "not sent to review yet, staff have been notified";
  if (sendState === "waiting") return "sending to review, will retry automatically";
  const stageLabel = project.queue.thesis?.phase ?? project.queue.thesis?.stage;
  const { position, waitMinutes, stage } = project.queue;
  const place = position === null || waitMinutes === null ? "" : `queue #${position} (${stage}), ${formatWait(waitMinutes)}`;
  return [place, stageLabel && `review status: ${stageLabel}`].filter(Boolean).join(", ");
}

function challengeLine(project: Project, challenges: Challenge[]) {
  if (!project.challengeSlug) return "";
  const name = sanitize(challenges.find((c) => c.slug === project.challengeSlug)?.title ?? project.challengeSlug);
  if (typeof project.challengeMultiplier === "number") {
    const base = typeof project.shellRate === "number" ? project.shellRate : challenges.find((c) => c.slug === project.challengeSlug)?.baseRate;
    const per = typeof base === "number" ? `${shells(Math.round(base * project.challengeMultiplier * 100) / 100)} per challenge hour` : "extra shells on challenge hours";
    return `challenge ${name}, ${per} ${project.status === "approved" ? "credited" : "when approved"}`;
  }
  if (project.isUpdate || (project.updates ?? 0) > 0) return `challenge ${name}, the bonus applies to the first approval only`;
  const open = challenges.some((c) => c.slug === project.challengeSlug);
  return project.status === "building" || project.status === "changes" ? `challenge ${name}${open ? ", counts if shipped before it ends" : ", ended, no bonus"}` : `challenge ${name}, shipped too late, no bonus`;
}

const STATUS_COLOR: Record<string, (s: string) => string> = { approved: green, rejected: red, changes: yellow, submitted: yellow };

const statusText = (project: Project) => (STATUS_COLOR[project.status] ?? dim)(project.status);

function note(shell: Shell, project: Project, indent: string) {
  if (!project.makerNote) return;
  const lines = wrap(project.makerNote, Math.max(20, shell.cols - indent.length - 8));
  shell.println(`${indent}${dim("reviewer note:")} ${lines[0]}`);
  for (const line of lines.slice(1)) shell.println(`${indent}${" ".repeat(15)}${line}`);
}

function list(shell: Shell, { projects, queue, challenges = [] }: Data) {
  if (!projects.length) return shell.println(dim(`no projects yet, add one at ${link(new URL("/me/projects", location.origin).href, "/me/projects")}`));
  const width = Math.max(...projects.map((p) => sanitize(p.name).length));
  for (const [i, project] of projects.entries()) {
    const hours = project.status === "approved" ? `${project.approvedShells ?? 0} shells earned` : "";
    shell.println(`  ${yellow(`[${i + 1}]`.padEnd(5))}${bold(sanitize(project.name).padEnd(width))}  ${statusText(project)}${hours ? `  ${dim(hours)}` : ""}`);
    for (const extra of [queueLine(project), challengeLine(project, challenges)]) if (extra) shell.println(`       ${dim(extra)}`);
    note(shell, project, "       ");
  }
  if (queue?.busy && projects.some((p) => p.status === "submitted")) shell.println(dim("reviews are busy right now, waits are longer than usual"));
  const open = challenges[0];
  if (open) {
    const earns = typeof open.shellsPerHour === "number" ? `earns ${shells(open.shellsPerHour)}${typeof open.baseRate === "number" ? ` instead of ${open.baseRate}` : ""}` : "earns extra shells";
    shell.println(dim(`challenge ${sanitize(open.title)}: join it on your project and every hour you track until ${open.endsAt.slice(0, 10)} ${earns}`));
  }
  shell.println(dim(`tip: ${yellow("hc projects <n>")}${dim(" for details")}`));
}

function detail(shell: Shell, project: Project, challenges: Challenge[]) {
  const width = Math.max(20, shell.cols - 14);
  const row = (label: string, value: string) => shell.println(`${label.padEnd(12)}${value}`);
  shell.println(bold(sanitize(project.name)));
  row("status", statusText(project));
  if (project.status === "approved") row("earned", `${project.approvedShells ?? 0} shells (${project.approvedHours}h)`);
  if (typeof project.shellRate === "number" && project.status !== "rejected") row("rate", `${project.shellRate} shells per approved hour, locked in when shipped`);
  const queued = queueLine(project);
  if (queued) row("queue", queued.replace(/^queue /, ""));
  const challenge = challengeLine(project, challenges);
  if (challenge) row("challenge", challenge.replace(/^challenge /, ""));
  row("updated", dateText(project.updatedAt));
  if (project.description) {
    const lines = wrap(project.description, width);
    row("about", lines[0]);
    for (const line of lines.slice(1)) shell.println(`${" ".repeat(12)}${line}`);
  }
  if (project.codeUrl) row("code", link(project.codeUrl));
  if (project.demoUrl) row("demo", link(project.demoUrl));
  if (project.screenshotUrl) row("screenshot", link(project.screenshotUrl));
  if (project.hackatimeProjects.length) row("hackatime", project.hackatimeProjects.map(sanitize).join(", "));
  row("ai", project.usedAi === null ? dim("not declared") : project.usedAi ? `yes${project.aiUsage ? `, ${sanitize(project.aiUsage)}` : ""}` : "no");
  note(shell, project, "");
}

export const projectsCommand: Command = {
  name: "projects",
  help: [["hc projects [n]", "your projects, their status and reviewer notes"]],
  async run(args, { shell }) {
    const data = await accountGet<Data>(shell, "/api/projects");
    if (!data) return;
    if (!args[0]) return list(shell, data);
    const n = Number(args[0]);
    const project = data.projects[n - 1];
    if (!Number.isInteger(n) || !project) return shell.println(error(`no project #${sanitize(args[0])}, pick 1-${data.projects.length}`));
    detail(shell, project, data.challenges ?? []);
  },
};
