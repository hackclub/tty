import { slackConfig, bulletinChannel, isSlackId } from "../server/slack-invite.mjs";

const apply = process.argv.includes("--apply");
const config = slackConfig();
const target = bulletinChannel();
if (!config || !target) {
  console.error("error: set SLACK_BOT_TOKEN, SLACK_CHANNEL_ID and SLACK_BULLETIN_CHANNEL_ID");
  process.exit(1);
}

const base = (process.env.SLACK_API_URL || "https://slack.com/api").replace(/\/+$/, "");

async function call(method, params) {
  const res = await fetch(`${base}/${method}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(params),
  });
  const data = await res.json();
  if (!data.ok && data.error !== "already_in_channel") throw new Error(`${method}: ${data.error}`);
  return data;
}

async function members(channel) {
  const ids = [];
  let cursor = "";
  do {
    const res = await fetch(`${base}/conversations.members?channel=${channel}&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, {
      headers: { Authorization: `Bearer ${config.token}` },
    });
    const data = await res.json();
    if (!data.ok) throw new Error(`conversations.members: ${data.error}`);
    ids.push(...data.members);
    cursor = data.response_metadata?.next_cursor ?? "";
  } while (cursor);
  return ids.filter(isSlackId);
}

const [source, existing] = await Promise.all([members(config.channel), members(target)]);
const already = new Set(existing);
const missing = source.filter((id) => !already.has(id));
console.log(`#tty ${source.length}, #tty-bulletin ${existing.length}, to add ${missing.length}`);
if (!apply) {
  console.log("dry run, pass --apply to invite");
  process.exit(0);
}

let added = 0;
for (let i = 0; i < missing.length; i += 100) {
  const batch = missing.slice(i, i + 100);
  await call("conversations.invite", { channel: target, users: batch.join(","), force: true });
  added += batch.length;
  console.log(`invited ${added}/${missing.length}`);
  await new Promise((r) => setTimeout(r, 1500));
}
console.log("done");
