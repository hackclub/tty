import { createHash } from "node:crypto";

const escape = (s) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const sentenceCase = (s) => s.replace(/(^|[.!?]\s+)(?!tty\b)([a-z])/g, (_, lead, ch) => lead + ch.toUpperCase());

const CLOSE_SCRIPT = "setTimeout(() => window.close(), 1200)";
const SCRIPT_HASH = createHash("sha256").update(CLOSE_SCRIPT).digest("base64");

export const authPageHeaders = {
  "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self'; script-src 'sha256-${SCRIPT_HASH}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
};

const STYLE = `@font-face{font-family:"Geist";font-style:normal;font-weight:100 900;font-display:swap;src:url("/fonts/geist-latin.woff2") format("woff2")}
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
html{background:#000;color-scheme:dark;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}
body{min-height:100dvh;padding:8px;display:grid;background:#000;color:#eeedf2;font:400 16px/1.55 "Geist",ui-sans-serif,system-ui,sans-serif}
main{display:grid;place-items:center;border-radius:18px;background:#161617;padding:40px 24px}
.card{width:100%;max-width:420px}
.icon{display:block;width:64px;height:64px;margin:0 0 28px -4px}
.status{display:inline-flex;align-items:center;gap:8px;height:28px;padding:0 12px;border-radius:999px;background:#232326;border:1px solid #2e2e33;font-size:13px;font-weight:500;color:#a3a2ab;margin-bottom:20px}
.status::before{content:"";width:7px;height:7px;border-radius:50%;background:var(--dot)}
h1{font-size:34px;line-height:1.05;font-weight:600;letter-spacing:-.04em;margin-bottom:12px}
p{color:#a3a2ab;max-width:40ch;text-wrap:pretty}
.back{display:inline-flex;align-items:center;height:48px;margin-top:28px;padding:0 22px;border-radius:999px;background:#eeedf2;color:#141416;font-weight:600;text-decoration:none;border:0;font-size:16px;font-family:inherit;cursor:pointer}
.back:hover{background:#fff}
:focus-visible{outline:2px solid #eeedf2;outline-offset:3px}`;

export function authPage(title, detail, ok, { next = null, label = "Hack Club Auth", form = null } = {}) {
  const back = next ? `<a class="back" href="${escape(next)}">Back to tty</a>` : form ? `<form method="post" action="${escape(form.action)}"><button class="back">${escape(form.button)}</button></form>` : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>tty: ${escape(title)}</title>
<style>${STYLE}</style>
</head>
<body><main><div class="card" style="--dot:${ok ? "#90b99f" : "#f5a191"}">
<img class="icon" src="/landing/icon.webp" width="64" height="64" alt="">
${label ? `<span class="status">${escape(label)}</span>` : ""}
<h1>${escape(sentenceCase(title))}</h1>
<p>${escape(sentenceCase(detail))}</p>
${back}
</div></main>
${ok && !next && !form ? `<script>${CLOSE_SCRIPT}</script>` : ""}
</body></html>`;
}
