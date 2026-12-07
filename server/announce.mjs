import { appStore } from "./app-store.mjs";
import { isSlackId, slackConfig } from "./slack-invite.mjs";

const TIMEOUT_MS = 5000;
const MAX_DESCRIPTION = 160;

const apiBase = () => (process.env.SLACK_API_URL || "https://slack.com/api").replace(/\/+$/, "");
const escape = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const oneLine = (value, max) => {
  const flat = String(value).replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
};
const httpUrl = (value) => (/^https?:\/\/[^\s<>|]+$/i.test(value ?? "") ? value : "");
const appOrigin = () => new URL(process.env.APP_URL || "https://tty.hackclub.com").origin;

export function shipMessage({ project, isUpdate }) {
  const links = [
    httpUrl(project.code_url) && `<${httpUrl(project.code_url)}|code>`,
    httpUrl(project.demo_url) && `<${httpUrl(project.demo_url)}|demo>`,
    `<${appOrigin()}/gallery|gallery>`,
  ].filter(Boolean);
  const head = `<@${project.slack_id}> ${isUpdate ? "shipped an update to" : "shipped"} *${escape(oneLine(project.name, 80))}* on tty`;
  const about = project.description ? `\n${escape(oneLine(project.description, MAX_DESCRIPTION))}` : "";
  return `${head}${about}\n${links.join(" | ")}`;
}

async function post(config, text) {
  const res = await fetch(`${apiBase()}/chat.postMessage`, {
    method: "POST",
    headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ channel: config.channel, text, unfurl_links: false, unfurl_media: false }),
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const data = await res.json().catch(() => null);
  return data?.ok ? { ok: true } : { ok: false, detail: String(data?.error ?? `http_${res.status}`).replace(/[^\w.:() -]/g, "").slice(0, 100) };
}

async function record(db, actor, project, details) {
  await db.query(
    "INSERT INTO admin_log (actor_slack_id, actor_name, action, target, user_slack_id, details) VALUES ($1, $2, 'announce.ship', $3, $4, $5)",
    [actor.slackId, actor.name, `project:${project.id}`, project.slack_id, JSON.stringify({ project: project.name, ...details })],
  );
}

const outboundAllowed = () =>
  process.env.NODE_ENV === "production" || process.env.SLACK_OUTBOUND === "on" || Boolean((process.env.SLACK_API_URL ?? "").trim());

export async function announceShip(projectId, { actor, isUpdate = false } = {}) {
  try {
    const config = slackConfig();
    if (!config || !actor) return { status: "skipped" };
    const db = await appStore.db();
    const { rows } = await db.query("SELECT id, slack_id, name, description, code_url, demo_url, status, show_in_gallery FROM projects WHERE id = $1", [projectId]);
    const project = rows[0];
    if (!project || project.status !== "approved" || !project.show_in_gallery) return { status: "skipped" };
    if (!isSlackId(project.slack_id) || project.slack_id.startsWith("UFAKE")) return { status: "skipped" };
    if (!outboundAllowed()) {
      console.log(`ship announcement for project ${projectId} skipped (dev)`);
      await record(db, actor, project, { status: "skipped", detail: "dev: set SLACK_OUTBOUND=on to post", ...(isUpdate && { update: true }) });
      return { status: "skipped" };
    }
    let result;
    try {
      result = await post(config, shipMessage({ project, isUpdate }));
    } catch (err) {
      result = { ok: false, detail: err?.name === "TimeoutError" ? "Slack took too long to answer" : "couldn't reach Slack" };
    }
    if (!result.ok) console.warn(`ship announcement for project ${projectId} failed: ${result.detail}`);
    await record(db, actor, project, { status: result.ok ? "sent" : "failed", ...(result.detail && { detail: result.detail }), ...(isUpdate && { update: true }) });
    return { status: result.ok ? "sent" : "failed" };
  } catch (err) {
    console.error("ship announcement failed:", err?.message ?? err);
    return { status: "failed" };
  }
}
