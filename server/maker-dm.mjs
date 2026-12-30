import { formatShells } from "../src/lib/shells.mjs";
import { isSlackId } from "./slack-invite.mjs";
import { SKIPPED_DEV, slackOutboundAllowed } from "./slack-outbound.mjs";

const TIMEOUT_MS = 5000;
const MAX_DETAIL = 200;

const apiBase = () => (process.env.SLACK_API_URL || "https://slack.com/api").replace(/\/+$/, "");
const escape = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const quote = (value) =>
  escape(value)
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
const clip = (value) => String(value).replace(/[^\w .:,()/-]/g, "").slice(0, MAX_DETAIL);

async function call(method, token, body) {
  const res = await fetch(`${apiBase()}/${method}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const data = await res.json().catch(() => null);
  return data && typeof data === "object" ? data : { ok: false, error: `http_${res.status}` };
}

const slackError = (method, data) => clip(`${method}: ${data.error ?? "error"}${data.needed ? ` (needs ${data.needed})` : ""}`);

export async function sendMakerDm(slackId, text, { blocks, direct = false } = {}) {
  const token = process.env.SLACK_BOT_TOKEN;
  if (!token) return { status: "skipped", detail: "SLACK_BOT_TOKEN is not set" };
  if (!isSlackId(slackId)) return { status: "skipped", detail: "not a Slack user ID" };
  if (slackId.startsWith("UFAKE")) return { status: "skipped", detail: "seeded test account" };
  if (!slackOutboundAllowed()) return { status: "skipped", detail: SKIPPED_DEV };
  try {
    const opened = direct ? { ok: true, channel: { id: slackId } } : await call("conversations.open", token, { users: slackId });
    const channel = opened.ok ? opened.channel?.id : null;
    if (typeof channel !== "string") return { status: "failed", detail: slackError("conversations.open", opened) };
    const posted = await call("chat.postMessage", token, { channel, text, ...(blocks && { blocks }), unfurl_links: false, unfurl_media: false });
    if (!posted.ok) return { status: "failed", detail: slackError("chat.postMessage", posted) };
    return { status: "sent", detail: "" };
  } catch (err) {
    return { status: "failed", detail: err?.name === "TimeoutError" ? "Slack took too long to answer" : "couldn't reach Slack" };
  }
}

export async function progressMessage(slackId) {
  const token = process.env.SLACK_BOT_TOKEN;
  let posted = null;
  return async (text) => {
    if (!token || !slackOutboundAllowed()) return;
    const data = await (posted ? call("chat.update", token, { ...posted, text }) : call("chat.postMessage", token, { channel: slackId, text })).catch(() => null);
    if (!posted && data?.ok) posted = { channel: data.channel, ts: data.ts };
  };
}

export const NOTIFY = new Set(["t1:changes", "t1:rejected", "t2:approved", "t2:changes", "t2:rejected"]);

export function reviewMessage({ decision, project, approvedShells, note, appUrl, isUpdate = false, challengeBonus = 0 }) {
  const name = `"${escape(project)}"`;
  const link = `${appUrl.replace(/\/+$/, "")}/me/projects`;
  const what = isUpdate ? "update to your tty project" : "tty project";
  const lines =
    decision === "approved"
      ? [isUpdate ? `Your update to your tty project ${name} was approved and earned ${formatShells(approvedShells)}. They're added to your balance.` : `Your tty project ${name} was approved and earned ${formatShells(approvedShells)}. They're added to your balance.`]
      : decision === "changes"
        ? [`A reviewer asked for changes to your ${what} ${name} before it can be approved.`]
        : [isUpdate ? `Your update to your tty project ${name} was rejected. The project stays approved with the shells it already earned.` : `Your tty project ${name} was rejected. Rejected projects can't be shipped again.`];
  if (decision === "approved" && challengeBonus > 0) lines.push(`Your challenge bonus adds ${formatShells(challengeBonus)} on top.`);
  if (note) lines.push("", "Note from the reviewer:", quote(note));
  lines.push("", decision === "changes" ? `Update it and ship it again: ${link}` : `Your projects: ${link}`);
  return lines.join("\n");
}

export function referralMessage({ name, amount, appUrl }) {
  return [`${escape(name)} reached the approved hours that count your referral as active. You earned ${formatShells(amount)} as a referral reward.`, "", `Your shells: ${appUrl.replace(/\/+$/, "")}/me/shop`].join("\n");
}

export function referralPassiveMessage({ name, amount, appUrl }) {
  return [`${name ? escape(name) : "Someone"} signed up to tty through your link. You earned ${formatShells(amount)} as a referral reward.`, "", `Your shells: ${appUrl.replace(/\/+$/, "")}/me/shop`].join("\n");
}

export function orderMessage({ action, order, note, hasFulfilmentNote, appUrl }) {
  const name = `"${escape(order.prizeName)}"${order.quantity > 1 ? ` x${order.quantity}` : ""}`;
  const link = `${appUrl.replace(/\/+$/, "")}/me/shop`;
  const lines =
    action === "fulfil"
      ? [`Your tty order #${order.id} for ${name} was fulfilled.`, ...(hasFulfilmentNote ? ["", `The details for it (a code, key or tracking number) are on your shop page: ${link}`] : [])]
      : action === "reject"
        ? [`Your tty order #${order.id} for ${name} was rejected. The shells are back in your balance.`]
        : [`Your tty order #${order.id} for ${name} was cancelled by a reviewer. The shells are back in your balance.`];
  if (note && action !== "fulfil") lines.push("", "Reason:", quote(note));
  if (action !== "fulfil" || !hasFulfilmentNote) lines.push("", `Your orders: ${link}`);
  return lines.join("\n");
}
