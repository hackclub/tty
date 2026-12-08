import { randomUUID } from "node:crypto";
import { WebSocketServer } from "ws";
import { CHAT_PATH, MAX_MESSAGE_LENGTH, sanitize } from "../src/lib/chat-shared.mjs";
import { sameOrigin } from "./http.mjs";
import { isSessionRevoked } from "./revoked-sessions.mjs";
import { chatId, getSession, isBanned } from "./session.mjs";
import { createSlackBridge } from "./slack.mjs";

const MAX_CONNECTIONS = 500;
const MAX_TABS_PER_USER = 5;
const RATE_WINDOW_MS = 10_000;
const RATE_MAX = 8;
const ABUSE_MAX = RATE_MAX * 3;
const MAX_BUFFERED = 1024 * 1024;
const HEARTBEAT_MS = 25_000;
const CLOSE_GRACE_MS = 2000;
const CLOSE_NORMAL = 1000;
const CLOSE_POLICY = 1008;
const CLOSE_UNAUTHORIZED = 4001;
const CLOSE_REFUSED = 4003;

export function createChat() {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096, closeTimeout: CLOSE_GRACE_MS });
  wss.on("error", (err) => console.error("chat: server error:", err?.code ?? err?.message));
  const connections = new Map();
  const sent = new Map();

  const send = (ws, event) => {
    if (ws.readyState !== ws.OPEN) return;
    if (ws.bufferedAmount > MAX_BUFFERED) return ws.close(CLOSE_POLICY, "too slow");
    ws.send(JSON.stringify(event));
  };
  const expired = (conn) => conn.exp * 1000 <= Date.now();
  const loggedOut = (conn) => isBanned(conn.user.slackId) || isSessionRevoked(conn.user.sid);
  const guard = (ws) => ws.on("error", () => ws.terminate());
  const broadcast = (event) => {
    for (const c of connections.values()) send(c.ws, event);
  };
  const tabsOf = (slackId) => [...connections.values()].filter((c) => c.user.slackId === slackId);
  const slack =
    process.env.SLACK_SYNC === "on"
      ? createSlackBridge({ onSlackMessage: (msg) => broadcast({ type: "msg", source: "slack", ...msg, id: chatId(msg.id) }) })
      : { post() {} };
  const identity = (user) => ({ id: chatId(user.slackId), nick: user.name });
  const online = () => [...new Map([...connections.values()].map((c) => [c.user.slackId, identity(c.user)])).values()];

  function strike(conn) {
    const now = Date.now();
    const recent = (sent.get(conn.user.slackId) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
    recent.push(now);
    sent.set(conn.user.slackId, recent);
    if (recent.length > ABUSE_MAX) conn.ws.close(CLOSE_POLICY, "too many messages");
    return recent;
  }

  function say(conn, raw) {
    const text = sanitize(typeof raw === "string" ? raw : "");
    if (!text) return "empty message";
    if (text.length > MAX_MESSAGE_LENGTH) return `message too long (max ${MAX_MESSAGE_LENGTH} chars)`;
    const now = Date.now();
    if (strike(conn).length > RATE_MAX) return "slow down a little";
    broadcast({ type: "msg", ...identity(conn.user), text, ts: now });
    slack.post(conn.user, text);
    return null;
  }

  wss.on("connection", (ws, user) => {
    guard(ws);
    if (connections.size >= MAX_CONNECTIONS) return ws.close(CLOSE_REFUSED, "the lobby is full, try again later");
    const tabs = tabsOf(user.slackId);
    if (tabs.length >= MAX_TABS_PER_USER) return ws.close(CLOSE_REFUSED, "you have too many chat tabs open");

    const conn = { id: randomUUID(), ws, user, exp: user.exp, alive: true };
    if (tabs.length === 0) broadcast({ type: "join", ...identity(user) });
    connections.set(conn.id, conn);
    send(ws, { type: "welcome", ...identity(user), online: online() });

    ws.on("pong", () => (conn.alive = true));
    ws.on("message", (data, isBinary) => {
      if (isBinary) return;
      if (expired(conn)) return ws.close(CLOSE_NORMAL, "session expired");
      if (loggedOut(conn)) return ws.close(CLOSE_UNAUTHORIZED, "not logged in");
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        strike(conn);
        return send(ws, { type: "error", error: "invalid message" });
      }
      if (msg?.type !== "say") {
        strike(conn);
        return send(ws, { type: "error", error: "unknown message type" });
      }
      const error = say(conn, msg.text);
      if (error) send(ws, { type: "error", error });
    });
    ws.on("close", () => {
      connections.delete(conn.id);
      if (tabsOf(user.slackId).length === 0) {
        broadcast({ type: "leave", ...identity(user) });
      }
    });
  });

  const heartbeat = setInterval(() => {
    const now = Date.now();
    for (const [slackId, times] of sent) {
      if (times.every((t) => now - t >= RATE_WINDOW_MS)) sent.delete(slackId);
    }
    for (const c of connections.values()) {
      if (expired(c)) {
        c.ws.close(CLOSE_NORMAL, "session expired");
        continue;
      }
      if (!c.alive) {
        c.ws.terminate();
        continue;
      }
      c.alive = false;
      c.ws.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();
  const sessionSweep = setInterval(() => {
    for (const c of connections.values()) if (loggedOut(c)) c.ws.close(CLOSE_UNAUTHORIZED, "not logged in");
  }, 5000);
  sessionSweep.unref();

  return {
    path: CHAT_PATH,
    handleUpgrade(req, socket, head) {
      try {
        upgrade(req, socket, head);
      } catch (err) {
        console.error("chat: upgrade failed:", err);
        socket.destroy();
      }
    },
  };

  function upgrade(req, socket, head) {
    const reject = (code, reason) =>
      wss.handleUpgrade(req, socket, head, (ws) => guard(ws).close(code, reason));
    if (!sameOrigin(req)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n", () => socket.destroy());
      return;
    }
    const user = getSession(req);
    if (!user) return reject(CLOSE_UNAUTHORIZED, "not logged in");
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, user));
  }
}
