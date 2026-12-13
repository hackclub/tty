import "./_db-guard.mjs";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { PLACEHOLDER_NAME, fetchSlackProfile, forgetNames, loadStoredNames, nameForLogin, overrideName, profileSource, refreshNextName, sendAvatar, slackAvatar, slackName } from "../server/slack-profile.mjs";
import { rsvpStore } from "../server/rsvp-store.mjs";
import { slackProfile } from "../server/slack.mjs";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const STORE_METHODS = ["get", "claimStaleName", "setSlackName", "currentNames"];

let server;
let profile;
let status;
let respond;
let originalGet;
const originalStore = {};

before(async () => {
  server = createServer((req, res) => {
    if (respond) return respond(req, res);
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(profile));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.CACHET_URL = `http://127.0.0.1:${server.address().port}`;
  originalGet = profileSource.get;
  for (const method of STORE_METHODS) originalStore[method] = rsvpStore[method];
});

after(() => {
  profileSource.get = originalGet;
  for (const method of STORE_METHODS) rsvpStore[method] = originalStore[method];
  server.close();
});

beforeEach(() => {
  forgetNames();
  status = 200;
  respond = null;
  profile = { displayName: "ada", realName: "Ada Lovelace", imageUrl: "https://avatars.slack-edge.com/a.png" };
  rsvpStore.get = async () => null;
  rsvpStore.claimStaleName = async () => assert.fail("unexpected claim");
  rsvpStore.setSlackName = async () => assert.fail("unexpected write");
  rsvpStore.currentNames = async () => [];
});

test("login uses the Slack display name and never the Slack real name", async () => {
  assert.deepEqual(await nameForLogin("U0AAAAAAA"), { name: "ada", source: "slack" });
  for (const answer of [{ displayName: "", realName: "Ada Lovelace" }, { displayName: "  ", realName: "Ada Lovelace" }, { displayName: "Unknown", realName: "Ada Lovelace" }, { realName: "Ada Lovelace" }]) {
    profile = answer;
    assert.deepEqual(await nameForLogin("U0AAAAAAA"), { name: PLACEHOLDER_NAME, source: "placeholder" });
  }
});

test("an unknown cachet profile is shown as the placeholder", async () => {
  profile = { displayName: "Unknown", realName: "" };
  assert.deepEqual(await slackName("U0AAAAAAA", { fresh: true }), { name: PLACEHOLDER_NAME, source: "placeholder" });
  assert.equal(overrideName("U0AAAAAAA"), PLACEHOLDER_NAME);
});

test("fetchSlackProfile tells a cachet failure from an answer without a display name", async () => {
  profile = { displayName: "", realName: "Ada Lovelace", imageUrl: "https://avatars.slack-edge.com/a.png" };
  assert.deepEqual(await fetchSlackProfile("U0AAAAAAA"), { name: null, imageUrl: "https://avatars.slack-edge.com/a.png" });
  status = 500;
  assert.equal(await fetchSlackProfile("U0AAAAAAA"), null);
  status = 200;
  profile = null;
  assert.equal(await fetchSlackProfile("U0AAAAAAA"), null);
  assert.equal(await fetchSlackProfile("not-a-slack-id"), null);
});

test("the cachet lookup refuses redirects, oversized bodies and bad JSON", async () => {
  respond = (req, res) => {
    if (req.url === "/elsewhere") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ displayName: "redirected" }));
    }
    res.writeHead(302, { location: `${process.env.CACHET_URL}/elsewhere` });
    res.end();
  };
  assert.equal(await fetchSlackProfile("U0AAAAAAA"), null);
  respond = (req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ displayName: "ada", padding: "x".repeat(70 * 1024) }));
  };
  assert.equal(await fetchSlackProfile("U0AAAAAAA"), null);
  respond = (req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.write(`{"displayName":"ada","padding":"`);
    res.end(`${"x".repeat(70 * 1024)}"}`);
  };
  assert.equal(await fetchSlackProfile("U0AAAAAAA"), null);
  respond = (req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end("<html>");
  };
  assert.equal(await fetchSlackProfile("U0AAAAAAA"), null);
});

test("a cachet failure at login reuses only a display name stored under the current rule", async () => {
  status = 500;
  assert.deepEqual(await nameForLogin("U0AAAAAAA"), { name: PLACEHOLDER_NAME, source: "placeholder" });
  rsvpStore.get = async () => ({ name: "ada", nameSource: "slack", nameRule: "display" });
  assert.deepEqual(await nameForLogin("U0AAAAAAA"), { name: "ada", source: null });
  for (const stored of [
    { name: "Ada Lovelace", nameSource: "slack", nameRule: null },
    { name: "Jane Q Legalname", nameSource: null, nameRule: null },
    { name: "Jane Q Legalname", nameSource: null, nameRule: "display" },
    { name: PLACEHOLDER_NAME, nameSource: "placeholder", nameRule: "display" },
  ]) {
    rsvpStore.get = async () => stored;
    assert.deepEqual(await nameForLogin("U0AAAAAAA"), { name: PLACEHOLDER_NAME, source: "placeholder" });
  }
  rsvpStore.get = async () => {
    throw new Error("db down");
  };
  assert.deepEqual(await nameForLogin("U0AAAAAAA"), { name: PLACEHOLDER_NAME, source: "placeholder" });
});

test("the placeholder is replaced by the display name on the next login", async () => {
  status = 500;
  assert.equal((await nameForLogin("U0AAAAAAA")).name, PLACEHOLDER_NAME);
  status = 200;
  assert.deepEqual(await nameForLogin("U0AAAAAAA"), { name: "ada", source: "slack" });
  assert.equal(overrideName("U0AAAAAAA"), "ada");
});

test("the refresh job stores the display name, overwrites with the placeholder when it is gone, and keeps the name when cachet fails", async () => {
  const writes = [];
  rsvpStore.claimStaleName = async () => "U0AAAAAAA";
  rsvpStore.setSlackName = async (...args) => {
    writes.push(args);
  };
  assert.equal(await refreshNextName(), true);
  profile = { displayName: "", realName: "Ada Lovelace" };
  assert.equal(await refreshNextName(), true);
  assert.equal(overrideName("U0AAAAAAA"), PLACEHOLDER_NAME);
  status = 503;
  assert.equal(await refreshNextName(), true);
  respond = (req, res) => req.socket.destroy();
  assert.equal(await refreshNextName(), true);
  assert.deepEqual(writes, [
    ["U0AAAAAAA", "ada", "slack"],
    ["U0AAAAAAA", PLACEHOLDER_NAME, "placeholder"],
  ]);
  rsvpStore.claimStaleName = async () => null;
  assert.equal(await refreshNextName(), false);
});

test("stored names override the names in older session cookies after a restart", async () => {
  rsvpStore.currentNames = async () => [
    { slackId: "U0AAAAAAA", name: PLACEHOLDER_NAME },
    { slackId: "U0BBBBBBB", name: "bo" },
  ];
  await slackName("U0BBBBBBB", { fresh: true });
  assert.equal(await loadStoredNames(), 2);
  assert.equal(overrideName("U0AAAAAAA"), PLACEHOLDER_NAME);
  assert.equal(overrideName("U0BBBBBBB"), "ada");
  assert.equal(overrideName("U0CCCCCCC"), null);
});

test("the Slack bridge asks CACHET_URL and uses only the display name", async () => {
  const urls = [];
  respond = (req, res) => {
    urls.push(req.url);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(req.url.endsWith("U0EEEEEEE") ? { displayName: "", realName: "Ada Lovelace" } : { displayName: "ada", realName: "Ada Lovelace" }));
  };
  assert.equal((await slackProfile("U0EEEEEEE")).name, null);
  assert.equal((await slackProfile("U0FFFFFFF")).name, "ada");
  assert.deepEqual(urls, ["/users/U0EEEEEEE", "/users/U0FFFFFFF"]);
});

test("avatar proxy serves a Slack image and caches it", async () => {
  let calls = 0;
  profileSource.get = async (url) => {
    calls += 1;
    assert.equal(new URL(url).hostname, "avatars.slack-edge.com");
    return { status: 200, headers: {}, body: PNG, truncated: false };
  };
  const first = await slackAvatar("U0AAAAAAA");
  assert.equal(first.type, "image/png");
  await slackAvatar("U0AAAAAAA");
  assert.equal(calls, 1);
});

test("avatar proxy refuses images hosted outside Slack and cachet", async () => {
  profile = { displayName: "ada", imageUrl: "https://evil.example.com/a.png" };
  profileSource.get = async () => assert.fail("must not fetch");
  assert.equal(await slackAvatar("U0AAAAAAA"), null);
  profile = { displayName: "ada", imageUrl: "http://avatars.slack-edge.com/a.png" };
  assert.equal(await slackAvatar("U0BBBBBBB"), null);
});

test("avatar proxy refuses redirects to other hosts and follows ones to Slack hosts", async () => {
  profileSource.get = async (url) => {
    if (url.includes("avatars.slack-edge.com")) return { status: 302, headers: { location: "https://evil.example.com/x.png" }, body: Buffer.alloc(0), truncated: false };
    assert.fail("must not follow");
  };
  assert.equal(await slackAvatar("U0AAAAAAA"), null);
  profileSource.get = async (url) =>
    url.includes("avatars.slack-edge.com")
      ? { status: 302, headers: { location: "https://l4-bucket.dunkirk.sh/a.png" }, body: Buffer.alloc(0), truncated: false }
      : { status: 200, headers: {}, body: PNG, truncated: false };
  assert.equal((await slackAvatar("U0CCCCCCC")).type, "image/png");
});

test("avatar proxy refuses non-images, oversized bodies and failures", async () => {
  profileSource.get = async () => ({ status: 200, headers: {}, body: Buffer.from("<html>nope</html>"), truncated: false });
  assert.equal(await slackAvatar("U0AAAAAAA"), null);
  profileSource.get = async () => ({ status: 200, headers: {}, body: Buffer.concat([PNG, Buffer.alloc(1024 * 1024)]), truncated: false });
  assert.equal(await slackAvatar("U0BBBBBBB"), null);
  profileSource.get = async () => {
    throw new Error("boom");
  };
  assert.equal(await slackAvatar("U0CCCCCCC"), null);
  status = 500;
  assert.equal(await slackAvatar("U0DDDDDDD"), null);
  assert.equal(await slackAvatar("not-a-slack-id"), null);
});

test("sendAvatar answers 404 without an image and private cache headers that vary by cookie with one", () => {
  const out = [];
  const res = { writeHead: (code, headers) => out.push([code, headers]), end: () => {} };
  sendAvatar(res, null);
  sendAvatar(res, { type: "image/png", body: PNG });
  assert.equal(out[0][0], 404);
  assert.equal(out[1][0], 200);
  assert.equal(out[1][1]["cache-control"], "private, max-age=3600");
  assert.equal(out[1][1].vary, "cookie");
  assert.equal(out[1][1]["x-content-type-options"], "nosniff");
});
