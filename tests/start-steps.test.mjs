import "./_db-guard.mjs";
import { ensureSchema } from "./_schema.mjs";
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

const MAKER = "UFAKESTEP1";
process.env.DEV_USER = `${MAKER}:Step`;
process.env.SESSION_SECRET = "x".repeat(40);
process.env.HACKATIME_CLIENT_ID = "client";
process.env.HACKATIME_CLIENT_SECRET = "secret";
delete process.env.NODE_ENV;
delete process.env.HACKATIME_TOKEN_KEY;

const { appRoutes } = await import("../server/app-api.mjs");
const { appStore } = await import("../server/app-store.mjs");
const { hackatimeStore } = await import("../server/hackatime-store.mjs");

let db;
let server;
let hackatime;
let origin;

const clear = async () => {
  for (const table of ["shell_adjustments", "projects", "hackatime_tokens"]) await db.query(`DELETE FROM ${table} WHERE slack_id = $1`, [MAKER]);
};
const listen = (target) => new Promise((resolve) => target.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${target.address().port}`)));
const call = async (path, body) => {
  const res = await fetch(`${origin}${path}`, body ? { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  return { status: res.status, body: await res.json() };
};
const link = () => hackatimeStore.claim(MAKER, { accessToken: "t", refreshToken: null, expiresAt: null, scope: "", hackatimeUserId: 99887766 });

before(async () => {
  await ensureSchema();
  db = await appStore.db();
  hackatime = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ projects: [{ name: "my-snake", total_seconds: 600 }] }));
  });
  process.env.HACKATIME_URL = await listen(hackatime);
  server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    void appRoutes[url.pathname](req, res, url);
  });
  origin = await listen(server);
});
beforeEach(clear);
after(async () => {
  await clear();
  server.close();
  hackatime.close();
  await db.end();
});

test("the steps follow linking, starting and tracking, and end with the first ship", async () => {
  assert.deepEqual((await call("/api/projects")).body.start, { linked: false, paid: false, shells: 2, minHours: 2 });
  await link();
  const started = await call("/api/projects/start", { name: "  snake " });
  assert.equal(started.status, 200);
  assert.equal(started.body.starterShells, 2);
  assert.equal(started.body.project.name, "snake");
  assert.equal(started.body.project.usedAi, null);
  assert.equal((await call("/api/projects/start", { name: "second" })).body.starterShells, undefined);
  const tracked = await call(`/api/projects/track?id=${started.body.project.id}`, { name: "my-snake" });
  assert.deepEqual(tracked.body.project.hackatimeProjects, ["my-snake"]);
  assert.equal(tracked.body.project.name, "snake");
  assert.deepEqual((await call("/api/projects")).body.start, { linked: true, paid: true, shells: 2, minHours: 2 });
  await db.query("UPDATE projects SET status = 'submitted' WHERE id = $1", [started.body.project.id]);
  assert.equal((await call("/api/projects")).body.start, null);
});

test("bad names, someone else's time and locked projects are refused", async () => {
  await link();
  assert.equal((await call("/api/projects/start", { name: " " })).status, 400);
  assert.equal((await call("/api/projects/start", { name: "x".repeat(81) })).status, 400);
  const { project } = (await call("/api/projects/start", { name: "snake" })).body;
  assert.equal((await call(`/api/projects/track?id=${project.id}`, { name: "" })).status, 400);
  assert.equal((await call(`/api/projects/track?id=${project.id}`, { name: "not-mine" })).status, 400);
  assert.equal((await call("/api/projects/track?id=999999999", { name: "my-snake" })).status, 404);
  await db.query("UPDATE projects SET status = 'submitted' WHERE id = $1", [project.id]);
  assert.equal((await call(`/api/projects/track?id=${project.id}`, { name: "my-snake" })).status, 409);
});
