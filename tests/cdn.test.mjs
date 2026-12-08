import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { importToCdn, isCdnImageUrl, safeFilename, sniffImage, uploadToCdn } from "../server/cdn.mjs";
import { adminPrizeRoutes, createPrize, getAdminPrize, imageUrl, setPrizeImage, setRegionPrices, uploadPrizeImage } from "../server/admin-prizes.mjs";
import { prizeDb } from "../server/prize-store.mjs";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);

let server;
let seen;
let mode = "ok";

before(async () => {
  server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    seen = { method: req.method, path: req.url, auth: req.headers.authorization, type: req.headers["content-type"], body: Buffer.concat(chunks) };
    const reply = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (mode === "quota") return reply(402, { code: "quota_exceeded", message: "full" });
    if (mode === "host") return reply(200, { id: "x", url: "https://evil.example/x/a.png" });
    if (mode === "down") return reply(503, { message: "down" });
    reply(200, { id: "abc", filename: "a.png", size: 3, content_type: "image/png", url: "https://cdn.hackclub.com/abc/a.png", created_at: "now" });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.HACKCLUB_CDN_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.HACKCLUB_CDN_API_KEY = "sk_cdn_testkey123";
  delete process.env.NODE_ENV;
});

after(() => server.close());

const rejects = (promise, status, pattern) =>
  assert.rejects(promise, (err) => {
    assert.equal(err.status, status);
    if (pattern) assert.match(err.message, pattern);
    return true;
  });

test("uploads multipart with the bearer key and returns the CDN url", async () => {
  mode = "ok";
  const { url } = await uploadToCdn({ bytes: PNG, filename: "a.png", contentType: "image/png" });
  assert.equal(url, "https://cdn.hackclub.com/abc/a.png");
  assert.equal(seen.method, "POST");
  assert.equal(seen.path, "/api/v4/upload");
  assert.equal(seen.auth, "Bearer sk_cdn_testkey123");
  assert.match(seen.type, /^multipart\/form-data/);
  assert.match(seen.body.toString("latin1"), /name="file"; filename="a\.png"/);
});

test("imports from a url", async () => {
  mode = "ok";
  const { url } = await importToCdn("https://example.com/a.png");
  assert.equal(url, "https://cdn.hackclub.com/abc/a.png");
  assert.equal(seen.path, "/api/v4/upload_from_url");
  assert.deepEqual(JSON.parse(seen.body.toString()), { url: "https://example.com/a.png" });
  await rejects(importToCdn("http://example.com/a.png"), 400);
  await rejects(importToCdn("nope"), 400);
});

test("quota, outages and foreign hosts become readable errors", async () => {
  mode = "quota";
  await rejects(uploadToCdn({ bytes: PNG, filename: "a.png", contentType: "image/png" }), 402, /quota/);
  mode = "down";
  await rejects(uploadToCdn({ bytes: PNG, filename: "a.png", contentType: "image/png" }), 502);
  mode = "host";
  await rejects(uploadToCdn({ bytes: PNG, filename: "a.png", contentType: "image/png" }), 502, /unexpected URL/);
  mode = "ok";
});

test("no key means a clear 503 and nothing is sent", async () => {
  const key = process.env.HACKCLUB_CDN_API_KEY;
  delete process.env.HACKCLUB_CDN_API_KEY;
  seen = null;
  await rejects(uploadToCdn({ bytes: PNG, filename: "a.png", contentType: "image/png" }), 503, /HACKCLUB_CDN_API_KEY/);
  await rejects(uploadPrizeImage({ slackId: "U1" }, { bytes: PNG, contentType: "image/png", filename: "a.png" }), 503);
  assert.equal(seen, null);
  process.env.HACKCLUB_CDN_API_KEY = key;
});

test("unreachable CDN is a 502", async () => {
  const saved = process.env.HACKCLUB_CDN_URL;
  process.env.HACKCLUB_CDN_URL = "http://127.0.0.1:1";
  await rejects(uploadToCdn({ bytes: PNG, filename: "a.png", contentType: "image/png" }), 502, /unavailable/);
  process.env.HACKCLUB_CDN_URL = saved;
});

test("the admin upload rejects non-images, mismatched types and oversize bodies", async () => {
  const admin = { slackId: "U1" };
  await rejects(uploadPrizeImage(admin, { bytes: Buffer.from("<svg></svg>"), contentType: "image/svg+xml", filename: "a.svg" }), 400);
  await rejects(uploadPrizeImage(admin, { bytes: Buffer.from("hello world, not an image"), contentType: "image/png", filename: "a.png" }), 400, /isn't a png/);
  await rejects(uploadPrizeImage(admin, { bytes: PNG, contentType: "image/jpeg", filename: "a.jpg" }), 400);
  await rejects(uploadPrizeImage(admin, { bytes: Buffer.alloc(5 * 1024 * 1024 + 1, 1), contentType: "image/png", filename: "a.png" }), 413);
  assert.equal(seen?.path === "/api/v4/upload" && seen.body.length > 5_000_000, false);
});

test("the upload route reads the raw body and refuses more than 5 MB", async () => {
  const routes = adminPrizeRoutes({ adminEndpoint: (methods) => methods, readJson: async () => ({}) });
  const post = routes["/api/admin/prizes/image"].POST;
  const { Readable } = await import("node:stream");
  const stream = (buffer, headers) => Object.assign(Readable.from([buffer]), { headers });
  await rejects(post({ slackId: "U2" }, stream(Buffer.alloc(6 * 1024 * 1024, 1), { "content-type": "image/png", "content-length": String(6 * 1024 * 1024) })), 413);
  await rejects(post({ slackId: "U2" }, stream(Buffer.from("plain text"), { "content-type": "text/plain" })), 400);
  await rejects(post({ slackId: "U2" }, stream(Buffer.from("plain text"), { "content-type": "image/png" })), 400);
});

test("image urls accept legacy paths and the CDN hosts only", () => {
  assert.equal(imageUrl("/prizes/kagi.jpg"), "/prizes/kagi.jpg");
  assert.equal(imageUrl("https://cdn.hackclub.com/abc/a.png"), "https://cdn.hackclub.com/abc/a.png");
  assert.equal(imageUrl("https://user-cdn.hackclub-assets.com/abc/a.png"), "https://user-cdn.hackclub-assets.com/abc/a.png");
  for (const bad of ["https://example.com/a.png", "http://cdn.hackclub.com/a.png", "https://cdn.hackclub.com.evil.com/a.png", "https://cdn.hackclub.com@evil.com/a.png", "//evil.com/a.png", "/other/a.png", "/prizes/../x.png", "javascript:alert(1)", "not a url"]) {
    assert.throws(() => imageUrl(bad), /upload the image or paste a cdn\.hackclub\.com link/, bad);
  }
  assert.equal(isCdnImageUrl("https://cdn.hackclub.com/a"), true);
  assert.equal(isCdnImageUrl("https://cdn.hackclub.com:8443/a"), false);
});

test("magic bytes, filenames and the legacy map", () => {
  assert.equal(sniffImage(PNG), "image/png");
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(sniffImage(Buffer.from("GIF89a....")), "image/gif");
  assert.equal(sniffImage(Buffer.from("RIFF\0\0\0\0WEBPVP8 ")), "image/webp");
  assert.equal(sniffImage(Buffer.from("<svg>")), null);
  assert.equal(safeFilename("../../Sticker Pack!.PNG", "image/png"), "Sticker-Pack.png");
  assert.equal(safeFilename("", "image/webp"), "prize.webp");
});

const ADMIN = { slackId: "UTESTADMIN1", name: "Test Admin", role: "admin" };

async function withPrizes(slugs, run) {
  const pool = await prizeDb();
  for (const slug of slugs) {
    await createPrize(ADMIN, { slug, name: slug, category: "digital", valueCents: 500, imageUrl: "/prizes/kagi.jpg" });
  }
  try {
    await run();
  } finally {
    await pool.query("DELETE FROM prizes WHERE slug = ANY($1)", [slugs]);
    await pool.query("DELETE FROM admin_log WHERE actor = $1", [ADMIN.slackId]).catch(() => {});
  }
}

test("set_prize_image uploads data, imports a url, and keeps a CDN url as is", async () => {
  await withPrizes(["zz-img-test"], async () => {
    mode = "ok";
    const data = PNG.toString("base64");
    let result = await setPrizeImage(ADMIN, "zz-img-test", { data, filename: "x.png" });
    assert.equal(result.prize.imageUrl, "https://cdn.hackclub.com/abc/a.png");
    assert.equal(seen.path, "/api/v4/upload");

    seen = null;
    result = await setPrizeImage(ADMIN, "zz-img-test", { url: "https://user-cdn.hackclub-assets.com/q/b.png" });
    assert.equal(result.prize.imageUrl, "https://user-cdn.hackclub-assets.com/q/b.png");
    assert.equal(seen, null);

    result = await setPrizeImage(ADMIN, "zz-img-test", { url: "https://example.com/pic.png" });
    assert.equal(seen.path, "/api/v4/upload_from_url");
    assert.equal(result.prize.imageUrl, "https://cdn.hackclub.com/abc/a.png");

    await rejects(setPrizeImage(ADMIN, "zz-img-test", { data, url: "https://example.com/a.png" }), 400, /either url or data/);
    await rejects(setPrizeImage(ADMIN, "zz-img-test", {}), 400);
    await rejects(setPrizeImage(ADMIN, "zz-img-test", { data: Buffer.from("not an image at all").toString("base64") }), 400);
    await rejects(setPrizeImage(ADMIN, "zz-missing-prize", { data }), 404);
  });
});

test("set_region_prices applies every row in one transaction", async () => {
  await withPrizes(["zz-reg-a", "zz-reg-b"], async () => {
    const out = await setRegionPrices(ADMIN, [
      { slug: "zz-reg-a", region: "in", priceUsd: 3.5, available: true },
      { slug: "zz-reg-a", region: "au", available: false },
      { slug: "zz-reg-b", regions: { gb: { available: true, priceCents: 700 } } },
    ]);
    assert.equal(out.length, 2);
    const a = (await getAdminPrize("zz-reg-a")).prize;
    assert.deepEqual(a.regions.in, { available: true, priceCents: 350 });
    assert.equal(a.regions.au.available, false);
    assert.equal((await getAdminPrize("zz-reg-b")).prize.regions.gb.priceCents, 700);

    await setRegionPrices(ADMIN, [{ slug: "zz-reg-a", region: "in", priceUsd: null }]);
    assert.equal((await getAdminPrize("zz-reg-a")).prize.regions.in?.priceCents ?? null, null);

    await rejects(setRegionPrices(ADMIN, [{ slug: "zz-reg-a", region: "in", priceUsd: 9 }, { slug: "zz-reg-b", region: "mars", priceUsd: 1 }]), 400, /unknown region/);
    await rejects(setRegionPrices(ADMIN, [{ slug: "zz-reg-a", region: "in", priceUsd: 9 }, { slug: "zz-nope", region: "us", priceUsd: 1 }]), 404);
    await rejects(setRegionPrices(ADMIN, [{ slug: "zz-reg-a", region: "in", priceUsd: 1.234 }]), 400, /2 decimals/);
    assert.equal((await getAdminPrize("zz-reg-a")).prize.regions.in?.priceCents ?? null, null);
  });
});
