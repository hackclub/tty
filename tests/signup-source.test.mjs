import "./_db-guard.mjs";
import { ensureSchema } from "./_schema.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

const PREFIX = "UFAKESRC";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36";
const CODE = "srctest2";
const REFERRER = `${PREFIX}REF`;

process.env.APP_URL = "https://tty.example";
const { gatedLogin, sourceFromCookie, sourceFromLogin } = await import("../server/signup-source.mjs");
const { rsvpStore } = await import("../server/rsvp-store.mjs");

const req = (headers = {}) => ({ headers: { host: "tty.example", ...headers }, socket: {} });
const login = (query, headers) => sourceFromLogin(req(headers), new URLSearchParams(query));
const cookie = (value, withRef = false, headers = {}) => sourceFromCookie(req(headers), value, withRef);

test("only allow-listed utm values and an outside host survive the login link", () => {
  assert.equal(login("next=/&utm_source=Slack&utm_medium=social&utm_campaign=launch&from=app.slack.com"), "slack|social|launch|app.slack.com");
  assert.equal(login("from=direct"), "|||");
  assert.equal(login("utm_source=%3Cscript%3E&from=www.github.com&token=secret"), "|||github.com");
  assert.equal(login("next=/"), null);
  assert.equal(login("from=tty.example"), null);
  assert.equal(login("from=auth.hackclub.com"), null);
  assert.equal(login("from=localhost"), null);
  assert.equal(login("from=https://evil.example/path"), null);
  assert.equal(login(`utm_source=${"a".repeat(41)}&from=direct`), "|||");
});

test("Do Not Track and Global Privacy Control keep nothing", () => {
  for (const headers of [{ dnt: "1" }, { "sec-gpc": "1" }]) {
    assert.equal(login("utm_source=slack&from=direct", headers), null);
    assert.equal(cookie("slack|||", true, headers), null);
    assert.equal(gatedLogin(req({ ...headers, referer: "https://github.com/a" }), new URLSearchParams("utm_source=slack"), "/me"), "/api/auth/login?next=%2Fme");
  }
});

test("a tampered cookie is dropped whole", () => {
  assert.deepEqual(cookie("slack|social|launch|app.slack.com", true), { utmSource: "slack", utmMedium: "social", utmCampaign: "launch", referrer: "app.slack.com", withReferral: true });
  assert.deepEqual(cookie("|||"), { utmSource: null, utmMedium: null, utmCampaign: null, referrer: null, withReferral: false });
  for (const bad of ["", undefined, "slack", "a|b|c", "a|b|c|d.example|e", "<b>|||", "SLACK|||", "=1+1|||", "|||auth.hackclub.com", "|||tty.example", "|||nodot", `${"a".repeat(201)}|||`, "a\nb|||"]) {
    assert.equal(cookie(bad), null, JSON.stringify(bad));
  }
});

test("a gated page sends the source along and never touches the destination", () => {
  const gated = (query, headers) => gatedLogin(req(headers), new URLSearchParams(query), "/me/projects");
  assert.equal(gated("utm_source=x&next=//evil.example&from=evil.example"), "/api/auth/login?next=%2Fme%2Fprojects&utm_source=x&from=direct");
  assert.equal(gated("", { referer: "https://github.com/hackclub/tty?secret=1" }), "/api/auth/login?next=%2Fme%2Fprojects&from=github.com");
  assert.equal(gated("", { referer: "https://tty.example/" }), "/api/auth/login?next=%2Fme%2Fprojects");
});

let db;
let stub;
let app;
let base;
let nextUser = "";

const cleanup = async () => {
  await db.query("DELETE FROM referrals WHERE referred_slack_id LIKE $1", [`${PREFIX}%`]);
  await db.query("DELETE FROM referral_codes WHERE slack_id LIKE $1", [`${PREFIX}%`]);
  await db.query("DELETE FROM identities WHERE slack_id LIKE $1", [`${PREFIX}%`]);
  await db.query("DELETE FROM rsvps WHERE slack_id LIKE $1", [`${PREFIX}%`]);
};

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`)));

async function freePort() {
  const probe = createServer();
  const { port } = new URL(await listen(probe));
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

before(async () => {
  await ensureSchema();
  db = await rsvpStore.db();
  await cleanup();
  await rsvpStore.add({ slackId: REFERRER, name: "referrer", nameSource: "slack", sub: "x" });
  await db.query("INSERT INTO referral_codes (code, slack_id) VALUES ($1, $2)", [CODE, REFERRER]);
  stub = createServer((request, res) => {
    const { pathname } = new URL(request.url, "http://stub.invalid");
    const answers = {
      "/oauth/token": { access_token: "stub" },
      "/oauth/userinfo": { sub: `stub!${nextUser}`, slack_id: nextUser },
      "/api/v1/me": { identity: {} },
    };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(answers[pathname] ?? { displayName: "stub.name" }));
  });
  const stubUrl = await listen(stub);
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const env = { ...process.env, PORT: port, NODE_ENV: "test", APP_URL: base, HCA_URL: stubUrl, CACHET_URL: stubUrl, HCA_CLIENT_ID: "stub", HCA_CLIENT_SECRET: "stub", DEV_USER: "", SLACK_BOT_TOKEN: "", UNIFIED_SYNC: "", REVIEW_PROVIDER: "" };
  app = spawn(process.execPath, ["server.mjs"], { cwd: fileURLToPath(new URL("..", import.meta.url)), env, stdio: ["ignore", "pipe", "pipe"] });
  await new Promise((resolve, reject) => {
    let output = "";
    const read = (chunk) => {
      output += chunk;
      if (output.includes("> ready")) resolve();
    };
    app.stdout.on("data", read);
    app.stderr.on("data", read);
    app.on("exit", () => reject(new Error(`server stopped: ${output.slice(-500)}`)));
  });
});

after(async () => {
  app?.removeAllListeners("exit");
  app?.kill();
  await new Promise((resolve) => stub.close(resolve));
  await cleanup();
  await db.end?.();
});

const jar = () => {
  const cookies = new Map();
  return async (path, headers = {}) => {
    const res = await fetch(`${base}${path}`, { redirect: "manual", headers: { "user-agent": UA, cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "), ...headers } });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const at = pair.indexOf("=");
      if (/Max-Age=0/.test(line)) cookies.delete(pair.slice(0, at));
      else cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return Object.assign(res, { cookies });
  };
};

async function signUp(slackId, browser, loginPath, headers, tamper) {
  nextUser = slackId;
  const started = await browser(loginPath, headers);
  assert.equal(started.status, 307);
  const state = new URL(started.headers.get("location")).searchParams.get("state");
  tamper?.(started.cookies);
  const done = await browser(`/api/auth/callback?state=${state}&code=x`, headers);
  const { rows } = await db.query("SELECT signup_utm_source AS source, signup_utm_medium AS medium, signup_utm_campaign AS campaign, signup_referrer AS referrer, signup_with_ref AS with_ref FROM rsvps WHERE slack_id = $1", [slackId]);
  return { done, row: rows[0], source: started.cookies.has("tty_source") };
}

const NOTHING = { source: null, medium: null, campaign: null, referrer: null, with_ref: null };

test("the source is stored with the signup, once, and the login still goes where it should", async () => {
  const browser = jar();
  const first = await signUp(`${PREFIX}A1`, browser, "/api/auth/login?next=/me/shop&utm_source=slack&utm_medium=social&utm_campaign=launch&from=app.slack.com");
  assert.equal(first.done.status, 303);
  assert.equal(first.done.headers.get("location"), "/me/shop");
  assert.equal(first.source, false);
  assert.deepEqual(first.row, { source: "slack", medium: "social", campaign: "launch", referrer: "app.slack.com", with_ref: false });
  const again = await signUp(`${PREFIX}A1`, jar(), "/api/auth/login?next=/&utm_source=other&from=direct");
  assert.equal(again.row.source, "slack");
});

test("connecting Hackatime while logged out carries on after the login", async () => {
  const browser = jar();
  const connect = await browser("/api/hackatime/connect?next=/me/projects");
  assert.equal(connect.headers.get("location"), "/api/auth/login?next=/api/hackatime/connect");
  const { done } = await signUp(`${PREFIX}D1`, browser, connect.headers.get("location"));
  assert.equal(done.headers.get("location"), "/api/hackatime/connect");
  const resumed = await browser(done.headers.get("location"));
  assert.equal(resumed.status, 303);
  assert.doesNotMatch(resumed.headers.get("location"), /auth\/login/);
});

test("a referral link keeps its utm words, counts a visit and marks the signup", async () => {
  const seen = async () => (await db.query("SELECT count(*)::int AS n FROM traffic_events WHERE name = 'referral_visit'")).rows[0].n;
  const before = await seen();
  const browser = jar();
  const landed = await browser(`/?ref=${CODE}&utm_source=poster&utm_medium=%3Cb%3E&next=//evil.example`);
  assert.equal(landed.headers.get("location"), "/?utm_source=poster");
  assert.equal(landed.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(await seen(), before + 1);
  const { row } = await signUp(`${PREFIX}B1`, browser, "/api/auth/login?next=/&utm_source=poster&from=direct");
  assert.equal(row.with_ref, true);
  assert.equal(row.source, "poster");
  await browser(`/?ref=${CODE}`, { dnt: "1" });
  await browser(`/?ref=${CODE}`, { "user-agent": "Slackbot-LinkExpanding 1.0" });
  await browser("/?ref=nope");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(await seen(), before + 1);
  await db.query("DELETE FROM traffic_events WHERE name = 'referral_visit' AND at > now() - interval '1 minute'");
});

test("a tampered cookie, a refused signal and a bare login store nothing", async () => {
  const forged = await signUp(`${PREFIX}C1`, jar(), "/api/auth/login?next=/me&utm_source=slack&from=direct", {}, (cookies) => cookies.set("tty_source", encodeURIComponent("<script>|||//evil.example")));
  assert.deepEqual(forged.row, NOTHING);
  assert.equal(forged.done.headers.get("location"), "/me");
  assert.deepEqual((await signUp(`${PREFIX}C2`, jar(), "/api/auth/login?next=/&utm_source=slack&from=direct", { "sec-gpc": "1" })).row, NOTHING);
  assert.deepEqual((await signUp(`${PREFIX}C3`, jar(), "/api/auth/login?next=/")).row, NOTHING);
});

test("the old privacy page and /terms go to Hack Club's own page", async () => {
  for (const path of ["/privacy", "/privacy.html", "/terms"]) {
    const res = await jar()(path);
    assert.equal(res.status, 302, path);
    assert.equal(res.headers.get("location"), "https://hackclub.com/privacy-and-terms", path);
  }
});

test("a gated page passes its source through the login redirect", async () => {
  const res = await jar()("/me/projects?utm_source=flyer", { referer: "https://github.com/x" });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/api/auth/login?next=%2Fme%2Fprojects&utm_source=flyer&from=github.com");
});
