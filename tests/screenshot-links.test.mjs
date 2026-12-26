import { mock, test } from "node:test";
import assert from "node:assert/strict";
import https from "node:https";
import { PassThrough } from "node:stream";

const { rawFileUrl } = await import("../server/repo-host.mjs");
const { buildUnifiedFields, probeScreenshot, UNIFIED_FIELDS } = await import("../server/unified.mjs");

const resolve = async () => [{ address: "93.184.216.34", family: 4 }];

async function probe(url, { status = 200, type = "image/png", error } = {}) {
  const asked = [];
  const stub = mock.method(https, "request", (target, options, onResponse) => {
    asked.push(String(target));
    const req = new PassThrough();
    process.nextTick(() => {
      if (error) return req.emit("error", error);
      const res = new PassThrough();
      res.statusCode = status;
      res.headers = { "content-type": type };
      onResponse(res);
      res.end("x");
    });
    return req;
  });
  try {
    return { result: await probeScreenshot(url, { resolve }), asked };
  } finally {
    stub.mock.restore();
  }
}

test("file page links on code hosts become raw file links, other links stay as they are", () => {
  const cases = [
    ["https://github.com/o/r/blob/main/Screenshot%201.png", "https://raw.githubusercontent.com/o/r/main/Screenshot%201.png"],
    ["https://github.com/o/r/blob/main/docs/a.png?raw=true#x", "https://raw.githubusercontent.com/o/r/main/docs/a.png"],
    ["https://www.github.com/o/r/raw/refs/heads/main/a.png", "https://raw.githubusercontent.com/o/r/refs/heads/main/a.png"],
    ["https://gitlab.com/g/sub/r/-/blob/main/a.png?ref_type=heads", "https://gitlab.com/g/sub/r/-/raw/main/a.png"],
    ["https://codeberg.org/o/r/src/branch/main/a.png", "https://codeberg.org/o/r/raw/branch/main/a.png"],
  ];
  for (const [page, raw] of cases) assert.equal(rawFileUrl(page), raw);
  for (const url of [
    "https://github.com/user-attachments/assets/1234",
    "https://github.com/o/r/releases/download/v1/a.png",
    "https://github.com/o/r/blob/main",
    "https://raw.githubusercontent.com/o/r/main/a.png",
    "https://codeberg.org/o/r/media/branch/main/a.png",
    "https://cdn.hackclub.com/a.png?x=1",
    "https://example.com/o/r/blob/main/a.png",
    "",
    "not a url",
  ]) assert.equal(rawFileUrl(url), url);
});

test("a screenshot is always fetched before it is sent, even when its name ends in .png", async () => {
  const blob = await probe("https://github.com/o/r/blob/main/a.png");
  assert.equal(blob.result, null);
  assert.deepEqual(blob.asked, ["https://raw.githubusercontent.com/o/r/main/a.png"]);
  assert.match((await probe("https://example.com/a.png", { type: "text/html; charset=utf-8" })).result, /must be an image, the URL serves text\/html/);
  assert.match((await probe("https://example.com/a.png", { status: 404 })).result, /answered 404/);
  assert.equal((await probe("https://example.com/a.heic", { type: "application/octet-stream" })).result, null);
  assert.match((await probe("https://example.com/a", { type: "application/octet-stream" })).result, /must be an image/);
});

test("a host that is down is retried instead of failing the push", async () => {
  await assert.rejects(probe("https://example.com/a.png", { status: 503 }), (err) => err.transient === true && /answered 503/.test(err.message));
  await assert.rejects(probe("https://example.com/a.png", { error: new Error("socket hang up") }), (err) => err.transient === true && /couldn't be fetched/.test(err.message));
});

test("the Unified attachment uses the raw file", () => {
  const { fields } = buildUnifiedFields({
    project: { id: 1, name: "tool", code_url: "https://github.com/o/r", demo_url: "https://o.example.org", screenshot_url: "https://github.com/o/r/blob/main/my%20app.png", description: "a terminal app", hackatime_projects: ["tool"] },
    review: { approvedHours: 5, trackedHours: 5, technicalNotes: "a custom renderer", hackatimeUserId: "42", previousHours: null, reviewedAt: new Date() },
    identity: { firstName: "A", lastName: "B", email: "a@example.org", birthday: "2011-01-01", addressLine1: "1 Main St", city: "X", state: "Y", postalCode: "1", country: "US", updatedAt: new Date().toISOString(), verificationStatus: "verified", yswsEligible: true },
    hackatimeRanges: "tool 1/1/2026-1/2/2026",
    recordKey: "a".repeat(32),
  });
  assert.deepEqual(fields[UNIFIED_FIELDS.screenshot], [{ url: "https://raw.githubusercontent.com/o/r/main/my%20app.png", filename: "my app.png" }]);
});
