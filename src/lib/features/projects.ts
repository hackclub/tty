import { accountGet, dateText, wrap } from "../account-api";
import { bold, dim, error, green, link, red, yellow } from "../ansi";
import { sanitize } from "../chat-types";
import type { Command, Shell } from "../shell";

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
  usedAi: boolean | null;
  aiUsage: string;
  makerNote?: string;
  updatedAt: string;
};

const STATUS_COLOR: Record<string, (s: string) => string> = { approved: green, rejected: red, changes: yellow, submitted: yellow };

const statusText = (project: Project) => (STATUS_COLOR[project.status] ?? dim)(project.status);

function note(shell: Shell, project: Project, indent: string) {
  if (!project.makerNote) return;
  const lines = wrap(project.makerNote, Math.max(20, shell.cols - indent.length - 8));
  shell.println(`${indent}${dim("reviewer note:")} ${lines[0]}`);
  for (const line of lines.slice(1)) shell.println(`${indent}${" ".repeat(15)}${line}`);
}

function list(shell: Shell, projects: Project[]) {
  if (!projects.length) return shell.println(dim(`no projects yet, add one at ${link(new URL("/me/projects", location.origin).href, "/me/projects")}`));
  const width = Math.max(...projects.map((p) => sanitize(p.name).length));
  for (const [i, project] of projects.entries()) {
    const hours = project.status === "approved" ? `${project.approvedHours}h approved` : "";
    shell.println(`  ${yellow(`[${i + 1}]`.padEnd(5))}${bold(sanitize(project.name).padEnd(width))}  ${statusText(project)}${hours ? `  ${dim(hours)}` : ""}`);
    note(shell, project, "       ");
  }
  shell.println(dim(`tip: ${yellow("hc projects <n>")}${dim(" for details")}`));
}

function detail(shell: Shell, project: Project) {
  const width = Math.max(20, shell.cols - 14);
  const row = (label: string, value: string) => shell.println(`${label.padEnd(12)}${value}`);
  shell.println(bold(sanitize(project.name)));
  row("status", statusText(project));
  if (project.status === "approved") row("approved", `${project.approvedHours}h`);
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
    const data = await accountGet<{ projects: Project[] }>(shell, "/api/projects");
    if (!data) return;
    if (!args[0]) return list(shell, data.projects);
    const n = Number(args[0]);
    const project = data.projects[n - 1];
    if (!Number.isInteger(n) || !project) return shell.println(error(`no project #${sanitize(args[0])}, pick 1-${data.projects.length}`));
    detail(shell, project);
  },
};
