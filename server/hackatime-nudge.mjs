import { appStore } from "./app-store.mjs";
import { campaignDb, optoutLink } from "./campaign-optout.mjs";
import { hackatimeStore } from "./hackatime-store.mjs";
import { sendMakerDm } from "./maker-dm.mjs";
import { bootstrapAdmins, roleFor } from "./roles.mjs";
import { rsvpStore } from "./rsvp-store.mjs";

export const NUDGE_DELAY_MS = 100;
const PAUSE_MS = 30_000;
const MAX_PAUSES_IN_A_ROW = 4;
const MAX_FAILURES_IN_A_ROW = 10;

const SCHEMA = `CREATE TABLE IF NOT EXISTS hackatime_nudges (
  slack_id text PRIMARY KEY,
  status text NOT NULL DEFAULT 'sending',
  detail text NOT NULL DEFAULT '',
  at timestamptz NOT NULL DEFAULT now(),
  opened_at timestamptz
)`;

const WAITING = `FROM rsvps r
  WHERE r.at <= now() - interval '24 hours'
    AND r.slack_id NOT LIKE 'UFAKE%'
    AND NOT (r.slack_id = ANY($1))
    AND NOT EXISTS (SELECT 1 FROM hackatime_tokens t WHERE t.slack_id = r.slack_id)
    AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.slack_id = r.slack_id)
    AND NOT EXISTS (SELECT 1 FROM roles o WHERE o.slack_id = r.slack_id)
    AND NOT EXISTS (SELECT 1 FROM bans b WHERE b.slack_id = r.slack_id AND b.lifted_at IS NULL)
    AND NOT EXISTS (SELECT 1 FROM campaign_optouts c WHERE c.slack_id = r.slack_id)
    AND NOT EXISTS (SELECT 1 FROM hackatime_nudges n WHERE n.slack_id = r.slack_id)`;

const skipped = () => [...bootstrapAdmins(), ...(process.env.BANNED_SLACK_IDS ?? "").split(",").map((id) => id.trim()).filter(Boolean)];
const rateLimited = (detail) => /ratelimited|rate_limited|http_429/.test(detail);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let ready = null;

async function db() {
  ready ??= (async () => {
    const pool = await rsvpStore.db();
    await appStore.db();
    await hackatimeStore.db();
    await campaignDb();
    await roleFor("UFAKESCHEMA");
    await pool.query(SCHEMA);
    return pool;
  })().catch((err) => {
    ready = null;
    throw err;
  });
  return ready;
}

const section = (text) => ({ type: "section", text: { type: "mrkdwn", text } });
const button = (id, label, url, style) => ({ type: "button", action_id: id, text: { type: "plain_text", text: label }, url, ...(style && { style }) });

export function nudgeMessage({ appUrl, channel, slackId }) {
  const site = appUrl.replace(/\/+$/, "");
  return {
    text: "link your Hackatime, make a project, get 2 free shells",
    blocks: [
      { type: "image", image_url: `${site}/landing/og.jpg`, alt_text: "TTY: Orpheus and Tux at an old computer, in front of the prizes" },
      section("*link your Hackatime, make a project, get 2 free shells* :shell:\nshells buy you Silksong, Minecraft, a Playdate, even a MacBook. make any small terminal app and ship it to earn more. TTY now runs till 7 February."),
      {
        type: "actions",
        elements: [
          button("nudge-connect", "Link Hackatime", `${site}/api/hackatime/connect`, "primary"),
          button("nudge-ideas", "Give me an idea", `${site}/guides/ideas`),
        ],
      },
      { type: "context", elements: [{ type: "mrkdwn", text: `one time per person. stuck? ask in <#${channel}>. not interested? <${optoutLink(site, slackId)}|unsubscribe>` }] },
    ],
  };
}

export async function waitingCount() {
  const { rows } = await (await db()).query(`SELECT count(*)::int AS waiting ${WAITING}`, [skipped()]);
  return rows[0].waiting;
}

export async function gotNudge(slackId) {
  const { rows } = await (await db()).query("SELECT 1 FROM hackatime_nudges WHERE slack_id = $1 AND status = 'sent'", [slackId]);
  return rows.length > 0;
}

export async function markNudgeOpened(slackId) {
  try {
    await (await db()).query("UPDATE hackatime_nudges SET opened_at = now() WHERE slack_id = $1 AND opened_at IS NULL", [slackId]);
  } catch (err) {
    console.error("nudge open not recorded:", err?.message ?? err);
  }
}

export async function nudgeStats() {
  const { rows } = await (await db()).query(
    `SELECT count(*) FILTER (WHERE n.status = 'sent')::int AS sent, count(*) FILTER (WHERE n.status = 'failed')::int AS failed,
       count(*) FILTER (WHERE n.opened_at IS NOT NULL)::int AS opened,
       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM hackatime_tokens t WHERE t.slack_id = n.slack_id AND t.connected_at >= n.at))::int AS linked,
       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM projects p WHERE p.slack_id = n.slack_id AND p.created_at >= n.at))::int AS started,
       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM projects p WHERE p.slack_id = n.slack_id AND p.submitted_at >= n.at))::int AS shipped,
       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM campaign_optouts c WHERE c.slack_id = n.slack_id AND c.at >= n.at))::int AS unsubscribed,
       min(n.at) AS "startedAt"
     FROM hackatime_nudges n`,
  );
  return rows[0];
}

export async function sendNudges({ messageFor, limit, delayMs = NUDGE_DELAY_MS, pauseMs = PAUSE_MS, onProgress = () => {} }) {
  const pool = await db();
  const result = { sent: 0, failed: 0, stopped: null };
  let failuresInARow = 0;
  let pausesInARow = 0;
  while (result.sent + result.failed < limit) {
    const claimed = await pool.query(
      `INSERT INTO hackatime_nudges (slack_id) SELECT r.slack_id ${WAITING} ORDER BY r.at DESC LIMIT 1 ON CONFLICT DO NOTHING RETURNING slack_id`,
      [skipped()],
    );
    const slackId = claimed.rows[0]?.slack_id;
    if (!slackId) break;
    const { text, blocks } = messageFor(slackId);
    const { status, detail } = await sendMakerDm(slackId, text, { blocks, direct: true });
    const mustPause = status === "failed" && rateLimited(detail);
    if (status === "skipped" || mustPause) {
      await pool.query("DELETE FROM hackatime_nudges WHERE slack_id = $1", [slackId]);
      if (mustPause && pausesInARow < MAX_PAUSES_IN_A_ROW) {
        pausesInARow += 1;
        await wait(pauseMs);
        continue;
      }
      result.stopped = detail;
      break;
    }
    pausesInARow = 0;
    await pool.query("UPDATE hackatime_nudges SET status = $2, detail = $3 WHERE slack_id = $1", [slackId, status, detail]);
    result[status] += 1;
    failuresInARow = status === "failed" ? failuresInARow + 1 : 0;
    onProgress(result);
    if (failuresInARow >= MAX_FAILURES_IN_A_ROW) {
      result.stopped = detail;
      break;
    }
    await wait(delayMs);
  }
  return result;
}
