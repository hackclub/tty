import { authPage, authPageHeaders } from "./auth-page.mjs";
import { clientIp, createRateLimiter, json, send } from "./http.mjs";
import { campaignKey, hmacHex, safeEqual } from "./keys.mjs";
import { rsvpStore } from "./rsvp-store.mjs";
import { isSlackId } from "./slack-invite.mjs";

const PATH = "/api/messages";
const SCHEMA = `CREATE TABLE IF NOT EXISTS campaign_optouts (
  slack_id text PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now()
)`;
const limit = createRateLimiter({ limit: 30, windowMs: 60_000 });
const signature = (slackId) => hmacHex(campaignKey(), slackId).slice(0, 32);

let ready = null;

export async function campaignDb() {
  ready ??= rsvpStore
    .db()
    .then(async (pool) => {
      await pool.query(SCHEMA);
      return pool;
    })
    .catch((err) => {
      ready = null;
      throw err;
    });
  return ready;
}

export const optoutLink = (appUrl, slackId) => `${appUrl.replace(/\/+$/, "")}${PATH}?u=${slackId}.${signature(slackId)}`;

function slackIdFrom(value) {
  const [slackId, given, extra] = String(value ?? "").split(".");
  return extra === undefined && isSlackId(slackId) && safeEqual(given, signature(slackId)) ? slackId : null;
}

export async function hasOptedOut(slackId) {
  const { rows } = await (await campaignDb()).query("SELECT 1 FROM campaign_optouts WHERE slack_id = $1", [slackId]);
  return rows.length > 0;
}

export async function setOptout(slackId, isOut) {
  await (await campaignDb()).query(isOut ? "INSERT INTO campaign_optouts (slack_id) VALUES ($1) ON CONFLICT DO NOTHING" : "DELETE FROM campaign_optouts WHERE slack_id = $1", [slackId]);
}

const page = (res, status, body) =>
  send(res, status, body, {
    ...authPageHeaders,
    "content-security-policy": authPageHeaders["content-security-policy"].replace("form-action 'none'", "form-action 'self'"),
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-robots-tag": "noindex",
  });

async function messages(req, res, url) {
  if (req.method !== "GET" && req.method !== "POST") return json(res, 405, { error: "method not allowed" });
  if (!limit(clientIp(req))) return page(res, 429, authPage("too many attempts", "wait a minute and try again.", false, { label: null }));
  const token = url.searchParams.get("u");
  const slackId = slackIdFrom(token);
  if (!slackId) return page(res, 400, authPage("this link doesn't work", "open the link from the message again, or ask in #tty.", false, { label: null, next: "/" }));
  const action = (want) => `${PATH}?u=${token}&want=${want}`;
  if (req.method === "POST") {
    await setOptout(slackId, url.searchParams.get("want") !== "on");
    return send(res, 303, "", { location: `${PATH}?u=${token}`, "cache-control": "no-store" });
  }
  return page(
    res,
    200,
    (await hasOptedOut(slackId))
      ? authPage("you're unsubscribed", "you'll still hear about your own projects and orders.", true, { label: null, form: { action: action("on"), button: "Turn them back on" } })
      : authPage("stop these messages?", "you'll still hear about your own projects and orders.", true, { label: null, form: { action: action("off"), button: "Unsubscribe" } }),
  );
}

export const campaignRoutes = { [PATH]: messages };
