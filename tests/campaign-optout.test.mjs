import "./_db-guard.mjs";
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

process.env.SESSION_SECRET = "x".repeat(40);
const { campaignDb, campaignRoutes, hasOptedOut, optoutLink } = await import("../server/campaign-optout.mjs");

const MAKER = "UFAKEOPT01";
const OTHER = "UFAKEOPT02";
let pool;
let server;
let origin;
const clear = () => pool.query("DELETE FROM campaign_optouts WHERE slack_id LIKE 'UFAKEOPT%'");
const open = (url, method = "GET") => fetch(url, { method, redirect: "manual" });

before(async () => {
  pool = await campaignDb();
  server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    void campaignRoutes[url.pathname](req, res, url);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(clear);
after(async () => {
  await clear();
  server.close();
  await pool.end();
});

test("opening the link changes nothing, pressing the button unsubscribes, and it can be undone", async () => {
  const link = optoutLink(origin, MAKER);
  assert.match(await (await open(link)).text(), /Stop these messages\?/);
  assert.equal(await hasOptedOut(MAKER), false);
  for (let i = 0; i < 2; i += 1) assert.equal((await open(`${link}&want=off`, "POST")).status, 303);
  assert.equal(await hasOptedOut(MAKER), true);
  assert.match(await (await open(link)).text(), /You&#39;re unsubscribed/);
  await open(`${link}&want=on`, "POST");
  assert.equal(await hasOptedOut(MAKER), false);
});

test("a changed or missing signature is refused", async () => {
  const token = new URL(optoutLink(origin, MAKER)).searchParams.get("u");
  const signature = token.split(".")[1];
  for (const bad of ["", MAKER, `${MAKER}.`, `${OTHER}.${signature}`, `${token}.x`, `<b>.${signature}`]) {
    assert.equal((await open(`${origin}/api/messages?u=${encodeURIComponent(bad)}&want=off`, "POST")).status, 400, bad);
  }
  assert.equal(await hasOptedOut(OTHER), false);
});
