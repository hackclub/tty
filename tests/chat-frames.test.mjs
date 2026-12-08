import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { connect } from "node:net";
import { randomBytes } from "node:crypto";
import { WebSocket } from "ws";
import { signSession, verifySession } from "../src/lib/session-token.mjs";

const SECRET = randomBytes(32).toString("hex");
process.env.SESSION_SECRET = SECRET;

const HARNESS = `
import { createServer } from "node:http";
const { createChat } = await import(process.env.CHAT_MODULE);
const { revokeSession } = await import(process.env.REVOKED_MODULE);
const chat = createChat();
const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/revoke") await revokeSession(url.searchParams.get("sid"), Number(url.searchParams.get("exp")));
  res.end("ok");
});
server.on("upgrade", (req, socket, head) => {
  socket.on("error", () => socket.destroy());
  try {
    const { pathname } = new URL(req.url ?? "/", "http://localhost");
    if (pathname === chat.path) return chat.handleUpgrade(req, socket, head);
    socket.end("HTTP/1.1 404 Not Found\\r\\nConnection: close\\r\\n\\r\\n");
  } catch {
    socket.destroy();
  }
});
server.listen(0, "127.0.0.1", () => console.log("port " + server.address().port));
`;

const FRAMES = {
  oversize: Buffer.from("81feffff01020304", "hex"),
  unmasked: Buffer.from("81026869", "hex"),
  badutf8: Buffer.from("818201020304fefc", "hex"),
};
const CLOSE_UNAUTHORIZED = 4001;
const CLOSE_REFUSED = 4003;

let child;
let port;
let stderr = "";
const sockets = new Set();
const clients = new Set();

before(async () => {
  child = spawn(process.execPath, ["--input-type=module", "-e", HARNESS], {
    env: {
      PATH: process.env.PATH,
      SESSION_SECRET: SECRET,
      CHAT_MODULE: new URL("../server/chat.mjs", import.meta.url).href,
      REVOKED_MODULE: new URL("../server/revoked-sessions.mjs", import.meta.url).href,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr.on("data", (chunk) => (stderr += chunk));
  port = await new Promise((resolve, reject) => {
    child.stdout.on("data", (chunk) => {
      const match = /port (\d+)/.exec(String(chunk));
      if (match) resolve(Number(match[1]));
    });
    child.on("exit", (code) => reject(new Error(`harness exited with ${code}: ${stderr}`)));
  });
});

after(() => {
  for (const ws of clients) ws.terminate();
  for (const socket of sockets) socket.destroy();
  child.kill();
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function within(promise, ms, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function token(slackId) {
  const signed = signSession({ sub: `test:${slackId}`, slackId, name: slackId.toLowerCase() });
  return { cookie: signed, ...verifySession(signed) };
}

async function revoke({ sid, exp }) {
  const res = await fetch(`http://127.0.0.1:${port}/revoke?sid=${encodeURIComponent(sid)}&exp=${exp}`);
  assert.equal(await res.text(), "ok");
}

async function assertAlive() {
  await sleep(50);
  assert.equal(child.exitCode, null, `the chat process exited: ${stderr}`);
  const res = await within(fetch(`http://127.0.0.1:${port}/`), 2000, "http request");
  assert.equal(await res.text(), "ok");
}

function rawUpgrade({ cookie, frame, early = false }) {
  const socket = connect(port, "127.0.0.1");
  sockets.add(socket);
  socket.on("error", () => {});
  let data = Buffer.alloc(0);
  let headersDone;
  const headers = new Promise((resolve) => (headersDone = resolve));
  const closed = new Promise((resolve) => socket.on("close", resolve));
  socket.on("data", (chunk) => {
    data = Buffer.concat([data, chunk]);
    const end = data.indexOf("\r\n\r\n");
    if (end !== -1) headersDone(data.subarray(0, end).toString("latin1").split("\r\n")[0]);
  });
  const request = Buffer.from(
    [
      "GET /api/chat HTTP/1.1",
      `Host: 127.0.0.1:${port}`,
      `Origin: http://127.0.0.1:${port}`,
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}`,
      "Sec-WebSocket-Version: 13",
      "X-Forwarded-For: 203.0.113.9",
      ...(cookie ? [`Cookie: tty_session=${cookie}`] : []),
      "",
      "",
    ].join("\r\n"),
  );
  socket.write(early && frame ? Buffer.concat([request, frame]) : request);
  const status = headers.then((line) => {
    if (frame && !early) socket.write(frame);
    return line;
  });
  const closeCode = () => {
    const body = data.subarray(data.indexOf("\r\n\r\n") + 4);
    return body[0] === 0x88 && body.length >= 4 ? body.readUInt16BE(2) : null;
  };
  return { status, closed, closeCode };
}

function client(cookie) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/chat`, {
    headers: { origin: `http://127.0.0.1:${port}`, cookie: `tty_session=${cookie}`, "x-forwarded-for": "203.0.113.9" },
  });
  clients.add(ws);
  const events = [];
  ws.on("error", () => {});
  const welcome = new Promise((resolve, reject) => {
    ws.on("message", (data) => {
      const event = JSON.parse(data.toString());
      events.push(event);
      if (event.type === "welcome") resolve();
    });
    ws.on("close", (code) => reject(new Error(`closed with ${code} before welcome`)));
  });
  const closed = new Promise((resolve) => ws.on("close", (code) => resolve(code)));
  return { ws, events, welcome, closed };
}

const crowded = token("UFAKEFIXAC");
const tabs = [];

async function fillTabs() {
  while (tabs.length < 5) {
    const tab = client(crowded.cookie);
    await tab.welcome;
    tabs.push(tab);
  }
  return crowded.cookie;
}

const modes = {
  "without a session": () => undefined,
  "with a session": () => token("UFAKEFIXAA").cookie,
  "refused for too many tabs": fillTabs,
};

for (const [mode, cookieFor] of Object.entries(modes)) {
  for (const [name, frame] of Object.entries(FRAMES)) {
    for (const early of [false, true]) {
      test(`${name} frame ${early ? "in the upgrade request" : "after the handshake"} ${mode} leaves the process running`, async () => {
        const conn = rawUpgrade({ cookie: await cookieFor(), frame, early });
        assert.equal(await within(conn.status, 2000, "handshake"), "HTTP/1.1 101 Switching Protocols");
        await within(conn.closed, 1000, "closing the socket");
        await assertAlive();
      });
    }
  }
}

test("a refused upgrade still gets close code 4001 and is closed when the client never answers", async () => {
  const conn = rawUpgrade({});
  assert.equal(await within(conn.status, 2000, "handshake"), "HTTP/1.1 101 Switching Protocols");
  await within(conn.closed, 4000, "closing an unanswered refused socket");
  assert.equal(conn.closeCode(), CLOSE_UNAUTHORIZED);
  await assertAlive();
});

test("a socket refused for too many tabs gets close code 4003 and is closed when the client never answers", async () => {
  const conn = rawUpgrade({ cookie: await fillTabs() });
  assert.equal(await within(conn.status, 2000, "handshake"), "HTTP/1.1 101 Switching Protocols");
  await within(conn.closed, 4000, "closing an unanswered refused socket");
  assert.equal(conn.closeCode(), CLOSE_REFUSED);
  await assertAlive();
});

test("a revoked session can't send and its socket is closed with 4001", async () => {
  const victim = token("UFAKEFIXAA");
  const watcher = client(token("UFAKEFIXAB").cookie);
  const stolen = client(victim.cookie);
  await Promise.all([watcher.welcome, stolen.welcome]);
  await revoke(victim);
  stolen.ws.send(JSON.stringify({ type: "say", text: "sent after logout" }));
  assert.equal(await within(stolen.closed, 3000, "closing the revoked socket"), CLOSE_UNAUTHORIZED);
  await sleep(300);
  assert.equal(watcher.events.some((e) => e.type === "msg" && e.text === "sent after logout"), false);
  watcher.ws.close();
});

test("the sweep closes a revoked session's idle socket with 4001", async () => {
  const victim = token("UFAKEFIXAA");
  const idle = client(victim.cookie);
  await idle.welcome;
  await revoke(victim);
  assert.equal(await within(idle.closed, 7000, "the sweep"), CLOSE_UNAUTHORIZED);
});

test("a session that is not revoked keeps chatting", async () => {
  const a = client(token("UFAKEFIXAA").cookie);
  const b = client(token("UFAKEFIXAB").cookie);
  await Promise.all([a.welcome, b.welcome]);
  a.ws.send(JSON.stringify({ type: "say", text: "still here" }));
  await within(
    (async () => {
      while (!b.events.some((e) => e.type === "msg" && e.text === "still here")) await sleep(20);
    })(),
    2000,
    "the broadcast",
  );
  a.ws.close();
  b.ws.close();
  await assertAlive();
});
