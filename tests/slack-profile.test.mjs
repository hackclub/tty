import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { PLACEHOLDER_NAME, forgetNames, nameForLogin, overrideName, profileSource, sendAvatar, slackAvatar, slackName } from "../server/slack-profile.mjs";
import { rsvpStore } from "../server/rsvp-store.mjs";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);

let server;
let profile;
let status;
let originalGet;
let originalRsvpGet;

before(async () => {
  server = createServer((req, res) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(profile));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.CACHET_URL = `http://127.0.0.1:${server.address().port}`;
  originalGet = profileSource.get;
  originalRsvpGet = rsvpStore.get;
});

after(() => {
  profileSource.get = originalGet;
  rsvpStore.get = originalRsvpGet;
  server.close();
});

beforeEach(() => {
  forgetNames();
  status = 200;
  profile = { displayName: "ada", realName: "Ada Lovelace", imageUrl: "https://avatars.slack-edge.com/a.png" };
  rsvpStore.get = async () => null;
});

test("login uses the Slack display name, then the Slack real name", async () => {
  assert.deepEqual(await nameForLogin("U0AAAAAAA"), { name: "ada", source: "slack" });
  profile = { displayName: "", realName: "Ada Lovelace" };
  assert.deepEqual(await nameForLogin("U0AAAAAAA"), { name: "Ada Lovelace", source: "slack" });
});

test("an unknown cachet profile is not a name", async () => {
  profile = { displayName: "Unknown", realName: "" };
  assert.equal(await slackName("U0AAAAAAA", { fresh: true }), null);
});

test("a cachet failure never falls back to another name, only the stored Slack name or a placeholder", async () => {
  status = 500;
  assert.deepEqual(await nameForLogin("U0AAAAAAA"), { name: PLACEHOLDER_NAME, source: "placeholder" });
  rsvpStore.get = async () => ({ name: "Stored Slack Name" });
  assert.deepEqual(await nameForLogin("U0AAAAAAA"), { name: "Stored Slack Name", source: null });
});

test("the placeholder is replaced by the real name on the next login", async () => {
  status = 500;
  assert.equal((await nameForLogin("U0AAAAAAA")).name, PLACEHOLDER_NAME);
  status = 200;
  assert.deepEqual(await nameForLogin("U0AAAAAAA"), { name: "ada", source: "slack" });
  assert.equal(overrideName("U0AAAAAAA"), "ada");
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

test("sendAvatar answers 404 without an image and private cache headers with one", () => {
  const out = [];
  const res = { writeHead: (code, headers) => out.push([code, headers]), end: () => {} };
  sendAvatar(res, null);
  sendAvatar(res, { type: "image/png", body: PNG });
  assert.equal(out[0][0], 404);
  assert.equal(out[1][0], 200);
  assert.equal(out[1][1]["cache-control"], "private, max-age=3600");
  assert.equal(out[1][1]["x-content-type-options"], "nosniff");
});
