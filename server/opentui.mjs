import { Readable, Writable } from "node:stream";
import { WebSocketServer } from "ws";
import {
  BoxRenderable,
  InputRenderable,
  InputRenderableEvents,
  NativeSession,
  SelectRenderable,
  SelectRenderableEvents,
  TextRenderable,
  createCliRenderer,
} from "@opentui/core";
import { OPEN_TUI_PATH } from "../src/lib/chat-shared.mjs";
import { sameOrigin } from "./http.mjs";
import { getSession } from "./session.mjs";

const MAX_CONNECTIONS = 20;
const MAX_PER_USER = 2;
const IDLE_MS = 10 * 60_000;
const MAX_SESSION_MS = 30 * 60_000;
const MAX_PAYLOAD = 64 * 1024;
const MIN_COLS = 40;
const MIN_ROWS = 14;
const MAX_COLS = 500;
const MAX_ROWS = 200;

const COLORS = {
  bg: "#0b0f14",
  surface: "#111820",
  surfaceAlt: "#161f2a",
  track: "#1f2937",
  text: "#e6edf3",
  dim: "#7d8896",
  muted: "#9aa7b6",
  accent: "#a78bfa",
  accentSoft: "#c4b5fd",
  teal: "#5eead4",
  green: "#4ade80",
  red: "#fb7185",
  yellow: "#fbbf24",
};

const FIELDS = [
  { label: "First Name", short: "first name", hint: "from Hack Club Auth", check: "nonblank" },
  { label: "Last Name", short: "last name", hint: "from Hack Club Auth", check: "nonblank" },
  { label: "Email", short: "email", hint: "where the team can reach you", check: "email" },
  { label: "Project name", short: "name", hint: "name your project", check: "nonblank" },
  { label: "Description", short: "description", hint: "what it does and who it helps", check: "nonblank" },
  { label: "Screenshot", short: "screenshot", hint: "png, jpg, webp or avif url", check: "screenshot" },
  { label: "Code URL", short: "code url", hint: "public repo with a readme", check: "url" },
  { label: "Playable URL", short: "play url", hint: "runs without a build step", check: "url" },
  { label: "Hackatime project name(s)", short: "hackatime", hint: "match your hackatime logs", check: "nonblank" },
  { label: "Hours claimed", short: "hours", hint: "a positive number of hours", check: "hours" },
  { label: "Justification - Specific Technical Features", short: "technical", hint: "explain the hard parts", check: "nonblank" },
];

function clamp(value, min, max, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.trunc(n))) : fallback;
}

function validate(index, raw) {
  const value = String(raw ?? "").trim();
  const field = FIELDS[index];
  if (!value) return "required";
  if (field.check === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return "email";
  if (field.check === "url" || field.check === "screenshot") {
    if (!/^https?:\/\//.test(value)) return "use http(s)";
    let url;
    try {
      url = new URL(value);
    } catch {
      return "invalid url";
    }
    if (!url.hostname.includes(".") || url.username || url.password) return "public url";
    if (field.check === "screenshot") {
      if (url.protocol !== "https:") return "use https";
      if (!/\.(png|jpe?g|webp|avif|heic|heif)$/i.test(url.pathname)) return "image url";
    }
  }
  if (field.check === "hours" && !(Number(value) > 0)) return "positive number";
  return null;
}

function preview(text, length) {
  const value = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!value) return "empty";
  return value.length > length ? `${value.slice(0, length - 1)}~` : value;
}

function box(renderer, options) {
  return new BoxRenderable(renderer, {
    border: false,
    backgroundColor: COLORS.surface,
    ...options,
  });
}

function text(renderer, options) {
  return new TextRenderable(renderer, {
    fg: COLORS.text,
    wrapMode: "word",
    selectable: false,
    ...options,
  });
}

function createSubmitApp(renderer, user, close) {
  const values = FIELDS.map((_, index) =>
    index === 0 ? String(user.firstName ?? "") : index === 1 ? String(user.lastName ?? "") : index === 2 ? String(user.email ?? "") : "",
  );
  let selected = 0;
  let editing = false;
  let draft = false;
  let beforeEdit = "";

  const screen = box(renderer, {
    id: "screen",
    width: "100%",
    height: "100%",
    backgroundColor: COLORS.bg,
    flexDirection: "column",
  });
  renderer.root.add(screen);

  const header = box(renderer, {
    id: "header",
    width: "100%",
    height: 3,
    backgroundColor: COLORS.surfaceAlt,
    paddingLeft: 2,
    paddingRight: 2,
    paddingTop: 1,
    flexDirection: "row",
  });
  screen.add(header);
  header.add(text(renderer, { id: "brand", content: "submit", fg: COLORS.accent, bold: true }));
  header.add(text(renderer, { id: "brandSub", content: "  ysws submission draft", fg: COLORS.dim }));
  header.add(new BoxRenderable(renderer, { id: "headerSpacer", flexGrow: 1 }));
  const progressLabel = text(renderer, { id: "progressLabel", content: "00/11", fg: COLORS.muted, width: 6 });
  header.add(progressLabel);
  const track = box(renderer, { id: "track", width: 16, height: 1, backgroundColor: COLORS.track });
  const fill = box(renderer, { id: "fill", width: "0%", height: 1, backgroundColor: COLORS.accent });
  track.add(fill);
  header.add(track);
  const headerStatus = text(renderer, { id: "headerStatus", content: "", fg: COLORS.dim, width: 26 });
  header.add(headerStatus);

  const body = new BoxRenderable(renderer, {
    id: "body",
    width: "100%",
    flexGrow: 1,
    flexDirection: "row",
  });
  screen.add(body);

  const left = box(renderer, {
    id: "identity",
    width: "24%",
    minWidth: 18,
    height: "100%",
    paddingLeft: 2,
    paddingRight: 1,
    paddingTop: 1,
  });
  body.add(left);
  left.add(text(renderer, { id: "identityTitle", content: "IDENTITY", fg: COLORS.accentSoft, bold: true }));
  const identity = text(renderer, { id: "identityText", width: "100%", content: "", fg: COLORS.muted });
  left.add(identity);
  const issues = text(renderer, { id: "issues", width: "100%", content: "", fg: COLORS.dim });
  left.add(issues);

  body.add(new BoxRenderable(renderer, { id: "gap1", width: 1, backgroundColor: COLORS.bg }));

  const middle = box(renderer, {
    id: "fields",
    width: "34%",
    minWidth: 22,
    height: "100%",
    paddingTop: 1,
  });
  body.add(middle);
  middle.add(text(renderer, { id: "fieldsTitle", content: " FIELDS", fg: COLORS.teal, bold: true }));
  const list = new SelectRenderable(renderer, {
    id: "fieldList",
    width: "100%",
    height: "100%",
    backgroundColor: COLORS.surface,
    textColor: COLORS.text,
    descriptionColor: COLORS.dim,
    selectedBackgroundColor: "#2d2450",
    selectedTextColor: "#ffffff",
    selectedDescriptionColor: COLORS.accentSoft,
    focusedBackgroundColor: COLORS.surface,
    showScrollIndicator: true,
    showDescription: true,
    showSelectionIndicator: true,
    wrapSelection: false,
    options: [],
  });
  middle.add(list);

  body.add(new BoxRenderable(renderer, { id: "gap2", width: 1, backgroundColor: COLORS.bg }));

  const right = box(renderer, {
    id: "detail",
    flexGrow: 1,
    minWidth: 20,
    height: "100%",
    paddingLeft: 2,
    paddingRight: 2,
    paddingTop: 1,
    flexDirection: "column",
  });
  body.add(right);
  const detailLabel = text(renderer, { id: "detailLabel", width: "100%", height: 1, fg: COLORS.accentSoft, bold: true, content: "" });
  right.add(detailLabel);
  const input = new InputRenderable(renderer, {
    id: "detailInput",
    width: "100%",
    height: 1,
    value: "",
    placeholder: "value",
    fg: COLORS.text,
    backgroundColor: COLORS.surfaceAlt,
    cursorColor: COLORS.accent,
  });
  right.add(input);
  const hint = text(renderer, { id: "hint", width: "100%", fg: COLORS.dim, content: "" });
  right.add(hint);
  const detailStatus = text(renderer, { id: "detailStatus", width: "100%", flexGrow: 1, content: "" });
  right.add(detailStatus);

  const draftView = box(renderer, {
    id: "draftView",
    width: "100%",
    height: "100%",
    paddingLeft: 3,
    paddingRight: 3,
    paddingTop: 2,
    visible: false,
  });
  body.add(draftView);
  draftView.add(text(renderer, { id: "draftTitle", content: "submission draft", fg: COLORS.accentSoft, bold: true }));
  const draftText = text(renderer, { id: "draftText", width: "100%", height: "100%", content: "" });
  draftView.add(draftText);

  const footer = box(renderer, {
    id: "footer",
    width: "100%",
    height: 3,
    backgroundColor: COLORS.surfaceAlt,
    paddingLeft: 2,
    paddingRight: 2,
    paddingTop: 1,
  });
  screen.add(footer);
  const legend = text(renderer, {
    id: "legend",
    width: "100%",
    height: 1,
    fg: COLORS.dim,
    content: "  up/down move   enter edit   d draft   q quit",
  });
  footer.add(legend);

  const options = () =>
    FIELDS.map((field, index) => {
      const error = validate(index, values[index]);
      return {
        name: `${String(index + 1).padStart(2, "0")}  ${field.short}`,
        description: error ? `! ${error}  ${preview(values[index], 22)}` : preview(values[index], 28),
      };
    });

  const refresh = () => {
    const ok = FIELDS.map((_, index) => !validate(index, values[index]));
    const count = ok.filter(Boolean).length;
    const problems = FIELDS.map((field, index) => (ok[index] ? null : `${field.short}: ${validate(index, values[index])}`)).filter(Boolean);
    fill.width = `${Math.round((count / FIELDS.length) * 100)}%`;
    progressLabel.content = `${String(count).padStart(2, "0")}/${FIELDS.length}`;
    headerStatus.content = problems.length ? `next: ${problems[0].split(":")[0]}` : "ready to copy";
    identity.content = [
      `name   ${preview(`${values[0]} ${values[1]}`.trim(), 22)}`,
      `email  ${preview(values[2], 22)}`,
      "",
      `${count}/${FIELDS.length} complete`,
      `${problems.length} to fix`,
    ].join("\n");
    issues.content = problems.length
      ? `\nTO FIX\n${problems.map((issue) => `  ${issue}`).join("\n")}`
      : "\nall fields valid";
    list.options = options();
    const index = list.getSelectedIndex();
    const field = FIELDS[index];
    const error = validate(index, values[index]);
    if (!editing) input.value = values[index];
    detailLabel.content = `${index + 1}/${FIELDS.length}  ${field.label}`;
    hint.content = field.hint;
    detailStatus.fg = error ? COLORS.red : COLORS.green;
    detailStatus.content = error ? `\n${error}\n\n${field.hint}` : `\nvalid\n\n${preview(values[index], 80)}`;
    draftText.content = [
      ...FIELDS.map((f, i) => `${f.label.padEnd(42)} ${values[i] || "<none>"}`),
      "",
      "CHECKLIST",
      "[ ] code url: public repo, readme, multiple commits",
      "[ ] playable url: works without building from source",
      "[ ] screenshot: still image, not a gif or video",
      "[ ] hours: proportional to the work",
      "",
      "open this to submit, your name, email and address come from Hack Club Auth:",
      "https://tty.hackclub.com/api/submit",
    ].join("\n");
  };

  const stopEdit = (commit) => {
    if (!editing) return;
    if (commit) values[selected] = input.value;
    else input.value = beforeEdit;
    editing = false;
    input.blur();
    list.focus();
    refresh();
  };

  const beginEdit = () => {
    if (draft || editing) return;
    selected = list.getSelectedIndex();
    beforeEdit = values[selected];
    editing = true;
    input.focus();
  };

  const toggleDraft = () => {
    if (editing) stopEdit(false);
    draft = !draft;
    draftView.visible = draft;
    left.visible = !draft;
    middle.visible = !draft;
    right.visible = !draft;
    legend.content = draft ? "  d back   q quit" : "  up/down move   enter edit   d draft   q quit";
    if (!draft) list.focus();
  };

  list.on(SelectRenderableEvents.SELECTION_CHANGED, () => {
    selected = list.getSelectedIndex();
    refresh();
  });
  list.on(SelectRenderableEvents.ITEM_SELECTED, beginEdit);
  input.on(InputRenderableEvents.ENTER, () => stopEdit(true));

  list.focus();
  refresh();

  return {
    handleKey(sequence) {
      if (sequence === "\x03" || (sequence === "q" && !editing)) {
        close();
        return true;
      }
      if (sequence === "\x04" || (!editing && (sequence === "d" || sequence === "D"))) {
        toggleDraft();
        return true;
      }
      if (sequence === "\x1b") {
        if (editing) {
          stopEdit(false);
          return true;
        }
        return false;
      }
      if (sequence === "\t") {
        if (editing) stopEdit(true);
        else beginEdit();
        return true;
      }
      return false;
    },
  };
}

export function createOpenTui() {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD });
  const perUser = new Map();

  wss.on("connection", (ws, req) => {
    const url = new URL(req.url ?? OPEN_TUI_PATH, "http://localhost");
    const cols = clamp(url.searchParams.get("cols"), MIN_COLS, MAX_COLS, 100);
    const rows = clamp(url.searchParams.get("rows"), MIN_ROWS, MAX_ROWS, 30);
    const user = ws.user;

    const stdin = new Readable({ read() {} });
    const stdout = new Writable({
      write(chunk, _encoding, callback) {
        if (ws.readyState !== ws.OPEN) return callback();
        ws.send(chunk, { binary: true }, (error) => callback(error ?? undefined));
      },
    });
    stdout.columns = cols;
    stdout.rows = rows;

    let session;
    let renderer;
    let app;
    let closed = false;
    let idleTimer = setTimeout(() => close(), IDLE_MS);
    const sessionTimer = setTimeout(() => close(), MAX_SESSION_MS);

    const close = () => {
      if (closed) return;
      closed = true;
      clearTimeout(idleTimer);
      clearTimeout(sessionTimer);
      const remaining = (perUser.get(user.slackId) ?? 1) - 1;
      if (remaining > 0) perUser.set(user.slackId, remaining);
      else perUser.delete(user.slackId);
      try {
        renderer?.destroy();
      } catch {}
      if (session) {
        session.close().catch(() => {});
      }
      setTimeout(() => {
        if (ws.readyState === ws.OPEN) ws.close(1000);
      }, 30);
    };

    const start = async () => {
      session = new NativeSession(stdout);
      renderer = await createCliRenderer({
        stdin,
        stdout,
        width: cols,
        height: rows,
        remote: true,
        nativeSession: session,
        exitOnCtrlC: false,
        exitSignals: [],
        consoleMode: "disabled",
        useKittyKeyboard: null,
        useMouse: false,
        targetFps: 30,
        environment: { TERM: "xterm-256color", COLORTERM: "truecolor" },
        prependInputHandlers: [(sequence) => (app ? app.handleKey(sequence) : false)],
      });
      if (closed) {
        renderer.destroy();
        return;
      }
      app = createSubmitApp(renderer, user, close);
    };

    start().catch((error) => {
      console.error("opentui: start failed:", error);
      close();
    });

    ws.on("message", (data, isBinary) => {
      if (isBinary || closed) return;
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => close(), IDLE_MS);
      let message;
      try {
        message = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (message?.type === "key" && typeof message.data === "string") {
        stdin.push(message.data);
      } else if (message?.type === "resize") {
        const width = clamp(message.cols, MIN_COLS, MAX_COLS, stdout.columns);
        const height = clamp(message.rows, MIN_ROWS, MAX_ROWS, stdout.rows);
        if (width === stdout.columns && height === stdout.rows) return;
        stdout.columns = width;
        stdout.rows = height;
        renderer?.requestResize(width, height);
      }
    });

    ws.on("close", close);
    ws.on("error", close);
  });

  return {
    path: OPEN_TUI_PATH,
    handleUpgrade(req, socket, head) {
      try {
        if (!sameOrigin(req)) {
          socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
          return;
        }
        const user = getSession(req);
        if (!user) {
          socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
          return;
        }
        if (wss.clients.size >= MAX_CONNECTIONS) {
          socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
          return;
        }
        if ((perUser.get(user.slackId) ?? 0) >= MAX_PER_USER) {
          socket.end("HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n");
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          perUser.set(user.slackId, (perUser.get(user.slackId) ?? 0) + 1);
          ws.user = user;
          wss.emit("connection", ws, req);
        });
      } catch (error) {
        console.error("opentui: upgrade failed:", error);
        socket.destroy();
      }
    },
  };
}
