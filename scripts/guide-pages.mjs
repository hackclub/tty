import { Marked } from "marked";
import { createHighlighter } from "shiki";

const mellow = {
  name: "mellow",
  type: "dark",
  colors: { "editor.background": "#1c1c1e", "editor.foreground": "#c9c7cd" },
  tokenColors: [
    { scope: ["comment", "punctuation.definition.comment"], settings: { foreground: "#6c6c74", fontStyle: "italic" } },
    { scope: ["string", "string.quoted", "string.template"], settings: { foreground: "#90b99f" } },
    { scope: ["constant.numeric", "constant.language", "constant.character"], settings: { foreground: "#e6b99d" } },
    { scope: ["keyword", "storage", "storage.type", "keyword.control", "keyword.operator.new"], settings: { foreground: "#aca1cf" } },
    { scope: ["entity.name.function", "support.function", "meta.function-call"], settings: { foreground: "#e29eca" } },
    { scope: ["entity.name.tag", "support.class.component", "entity.name.type", "support.type"], settings: { foreground: "#f5a191" } },
    { scope: ["entity.other.attribute-name"], settings: { foreground: "#e6b99d" } },
    { scope: ["variable.parameter", "variable.other.property", "meta.object-literal.key"], settings: { foreground: "#c1c0d4" } },
    { scope: ["punctuation", "meta.brace", "keyword.operator"], settings: { foreground: "#8b8a93" } },
  ],
};

const LANGS = ["tsx", "ts", "js", "jsx", "sh", "bash", "json", "rust", "zig", "c", "go", "python", "wasm"];

const escapeHtml = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const slugify = (s) =>
  s.toLowerCase().replace(/<[^>]+>/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export function safeHref(href, guide) {
  const trimmed = String(href ?? "").trim();
  const normalized = trimmed.replace(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]/g, "").toLowerCase();
  const allowed =
    /^https?:/.test(normalized) ||
    normalized.startsWith("mailto:") ||
    normalized.startsWith("#") ||
    (normalized.startsWith("/") && !/^\/[/\\]/.test(normalized));
  if (!allowed || trimmed !== trimmed.replace(/[\u0000-\u001f\u007f-\u009f]/g, "")) {
    throw new Error(`guides/${guide}.mdx: link ${JSON.stringify(trimmed)} must be http, https, mailto, a /path or a #fragment`);
  }
  return trimmed;
}

function pngSize(buffer) {
  if (buffer.length < 24 || buffer.toString("ascii", 1, 4) !== "PNG") return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

const css = `
:root{--bg:#161617;--panel:#1c1c1e;--line:#2a2a2d;--fg:#c9c7cd;--dim:#8b8a93;--accent:#f5a191;--link:#e6b99d;--code:#ea83a5}
@font-face{font-family:"JetBrains Mono";src:url("/fonts/jetbrains-mono-latin.woff2") format("woff2");font-weight:100 800;font-display:swap}
*{box-sizing:border-box}
html{background:var(--bg);color:var(--fg);-webkit-text-size-adjust:100%}
body{margin:0;font:15px/1.75 "JetBrains Mono",ui-monospace,monospace}
main{max-width:84ch;margin:0 auto;padding:32px 16px 96px}
nav{color:var(--dim);font-size:14px;margin-bottom:40px}
nav a{color:var(--dim)}
nav a:hover{color:var(--fg)}
h1{color:var(--accent);font-size:24px;line-height:1.3;margin:0 0 8px}
.description{color:var(--dim);margin:0 0 40px}
h2{font-size:18px;margin:48px 0 12px;color:#e6e4ea}
h3{font-size:15px;margin:32px 0 8px;color:#e6e4ea}
h2 a,h3 a{color:inherit;text-decoration:none}
p,ul,ol{margin:0 0 16px}
ul,ol{padding-left:2ch}
li{margin:4px 0}
li::marker{color:var(--dim)}
a{color:var(--link);text-underline-offset:3px}
code{font-family:inherit;font-size:14px}
:not(pre)>code{color:var(--code);background:var(--panel);border:1px solid var(--line);border-radius:4px;padding:1px 5px}
pre{background:var(--panel)!important;border:1px solid var(--line);border-radius:6px;padding:14px 16px;overflow-x:auto;margin:0 0 20px;line-height:1.6}
figure{margin:24px 0 28px}
figure img{display:block;max-width:100%;height:auto}
figcaption{color:var(--dim);font-size:13px;margin-top:6px;text-align:center}
.guides{list-style:none;padding:0}
.guides li{margin:0 0 20px}
.guides a{font-weight:700}
.guides span{display:block;color:var(--dim)}
footer{margin-top:64px;padding-top:16px;border-top:1px solid var(--line);color:var(--dim);font-size:14px}
footer a{color:var(--dim)}
@media (max-width:600px){body{font-size:14px}h1{font-size:20px}pre{padding:12px;font-size:13px}}
`;

function layout({ title, description, crumbs, body, iconVersion, wide = false, extraCss = "", footer = true, script = "", head = "" }) {
  const nav = crumbs
    .map(([label, href]) => (href ? `<a href="${href}">${escapeHtml(label)}</a>` : escapeHtml(label)))
    .join(" / ");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} - tty</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="icon" href="/ico.png?v=${iconVersion}" type="image/png" sizes="64x64">
<link rel="preload" href="/fonts/jetbrains-mono-latin.woff2" as="font" type="font/woff2" crossorigin>
${head}<style>${css}${extraCss}</style>
</head>
<body>
<main${wide ? ' class="wide"' : ""}>
<nav>${nav}</nav>
${body}
${footer ? `<footer>tty is a Hack Club YSWS for terminal apps. <a href="/">open the terminal</a></footer>
` : ""}</main>
${script ? `<script type="module" src="${script}"></script>\n` : ""}</body>
</html>
`;
}

export async function createGuideRenderer({ iconVersion }) {
  const highlighter = await createHighlighter({ themes: [mellow], langs: LANGS });

  function renderGuide({ name, title, description, markdown, images }) {
    const marked = new Marked({
      gfm: true,
      renderer: {
        html({ text }) {
          return escapeHtml(text);
        },
        heading({ tokens, depth }) {
          const text = this.parser.parseInline(tokens);
          const level = Math.min(Math.max(depth, 2), 4);
          const id = slugify(text);
          return `<h${level} id="${id}"><a href="#${id}">${text}</a></h${level}>\n`;
        },
        code({ text, lang }) {
          const language = LANGS.includes(lang) ? lang : "text";
          return highlighter.codeToHtml(text, { lang: language, theme: "mellow" }) + "\n";
        },
        image({ href, text }) {
          const image = images.get(href);
          if (!image) throw new Error(`guides/${name}.mdx: image ${href} not found`);
          const size = pngSize(image.buffer);
          const dims = size ? ` width="${size.width / 2}" height="${size.height / 2}"` : "";
          return `<figure><img src="${image.url}" alt="${escapeHtml(text)}"${dims} loading="lazy" decoding="async"><figcaption>${escapeHtml(text)}</figcaption></figure>`;
        },
        link({ href, title, tokens }) {
          const target = safeHref(href, name);
          const text = this.parser.parseInline(tokens);
          const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
          const rel = /^https?:/i.test(target) ? ' rel="noopener noreferrer"' : "";
          return `<a href="${escapeHtml(target)}"${titleAttr}${rel}>${text}</a>`;
        },
        paragraph({ tokens }) {
          if (tokens.length === 1 && tokens[0].type === "image") return this.parser.parseInline(tokens) + "\n";
          return `<p>${this.parser.parseInline(tokens)}</p>\n`;
        },
      },
    });
    const body = `<h1>${escapeHtml(title)}</h1>\n<p class="description">${escapeHtml(description)}</p>\n${marked.parse(markdown)}`;
    return layout({
      title,
      description,
      crumbs: [["tty", "/"], ["guides", "/guides/"], [name]],
      body,
      iconVersion,
    });
  }

  function renderIndex(entries) {
    const items = entries
      .map((g) => `<li><a href="/guides/${g.name}">${escapeHtml(g.title)}</a><span>${escapeHtml(g.description)}</span></li>`)
      .join("\n");
    return layout({
      title: "guides",
      description: "guides for building terminal apps for tty",
      crumbs: [["tty", "/"], ["guides"]],
      body: `<h1>guides</h1>\n<p class="description">guides for building terminal apps for tty</p>\n<ul class="guides">\n${items || "<li>no guides yet</li>"}\n</ul>`,
      iconVersion,
    });
  }

  return { renderGuide, renderIndex };
}

const SECTIONS = [(p) => p.category !== "game", (p) => p.category === "game"];

function hoursLabel(hours) {
  const [, n, rest] = /^(\d+)h(.*)$/.exec(hours) ?? [null, hours, ""];
  const amount = `${n} ${n === "1" ? "hour" : "hours"}`;
  if (rest === "/mo") return `${amount} / month`;
  if (rest.startsWith("/$")) return `${amount} per $${rest.slice(2)}`;
  return amount;
}

const shopCss = `
@font-face{font-family:"Departure Mono";src:url("/fonts/departure-mono.woff2") format("woff2");font-display:swap}
main.wide{max-width:760px}
nav{font-family:"Departure Mono",monospace;font-size:13px}
.section{margin:64px 0 0}
.section:first-of-type{margin-top:8px}
.tiles{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(4,1fr);gap:10px 8px}
.tiles li{margin:0;display:flex}
.tile{flex:1;font:inherit;color:inherit;background:none;cursor:pointer;display:flex;flex-direction:column;align-items:center;text-align:center;gap:10px;padding:16px 8px 14px;border-radius:10px;border:1px solid transparent;transition:background .15s,border-color .15s}
.tile:hover,.tile:focus-visible{background:var(--panel);border-color:#3a3a3e;outline:none}
.tile .pic{height:84px;width:100%;display:flex;align-items:center;justify-content:center}
.tile img{max-width:92%;max-height:100%;object-fit:contain;border-radius:3px;transition:transform .2s}
.tile:hover img,.tile:focus-visible img{transform:translateY(-3px)}
.tile h3{margin:0;font-size:14px;line-height:1.3;font-weight:600;color:#e6e4ea}
.tile .cost{font-family:"Departure Mono",monospace;font-size:11px;color:var(--accent);opacity:.85;line-height:1.2}
img[data-px]{image-rendering:pixelated;border-radius:0!important}
img[data-px]:not(.px-done){visibility:hidden}
.tile img[data-px]{width:92%;height:auto}
.tiles li{transition:opacity .22s ease,transform .22s ease,filter .22s ease;transition-delay:calc(var(--i) * 12ms)}
.grid.leaving .tiles li{opacity:0;transform:translateY(14px) scale(.92);filter:blur(2px)}
.grid.leaving .tiles li.picked{opacity:1;transform:none;filter:none}
.stage{min-height:calc(100dvh - 180px);display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:8px 0 40px}
.stage[hidden],.detail[hidden]{display:none}
.back{font:12px/1 "Departure Mono",monospace;color:var(--dim);background:none;border:1px solid #3a3a3e;border-radius:6px;padding:7px 10px;cursor:pointer;margin:0 0 36px}
.back:hover,.back:focus-visible{color:var(--bg);background:var(--accent);border-color:var(--accent);outline:none}
.detail{display:flex;flex-direction:column;align-items:center;max-width:56ch}
.detail .art{display:flex;align-items:center;justify-content:center;width:min(460px,86vw);height:300px}
.detail .art img{width:100%;height:100%;object-fit:contain;image-rendering:pixelated}
.detail h2{margin:32px 0 6px;font-size:28px;line-height:1.2;color:#efedf2}
.detail .link{margin:0 0 18px;color:var(--dim);font-size:14px}
.detail .link a{color:var(--link)}
.detail .link a:hover{color:var(--accent)}
.detail .desc{margin:0 0 18px;font-size:15px;line-height:1.7;color:#d6d4da;}
.detail .meta{margin:0;font-family:"Departure Mono",monospace;font-size:12px;color:var(--dim)}
.detail .meta b{color:var(--accent);font-weight:400}
.detail .reveal{opacity:0;transform:translateY(6px);animation:rise .35s ease forwards;animation-delay:var(--d)}
@keyframes rise{to{opacity:1;transform:none}}
::view-transition-group(prize-art){animation-duration:.5s;animation-timing-function:cubic-bezier(.2,.8,.2,1)}
::view-transition-old(prize-art),::view-transition-new(prize-art){height:100%;object-fit:contain;image-rendering:pixelated}
::view-transition-group(prize-name){animation-duration:.5s;animation-timing-function:cubic-bezier(.2,.8,.2,1)}
::view-transition-old(root),::view-transition-new(root){animation-duration:.25s}
@media (max-width:600px){.tiles{grid-template-columns:repeat(6,1fr);gap:6px 4px}.tiles li{grid-column:span 2}.tile{padding:12px 4px}.tile .pic{height:64px}.tile h3{font-size:13px}.detail .art{height:220px}.detail h2{font-size:22px}}
@media (prefers-reduced-motion:reduce){.tile img,.tiles li{transition:none}.detail .reveal{animation:none;opacity:1;transform:none}}
`;

const lower = (text) => text.toLowerCase().replace(/hack club/g, "Hack Club");

const domain = (url) => new URL(url).hostname.replace(/^www\./, "");

const FONT_PRELOADS = ["departure-mono"]
  .map((name) => `<link rel="preload" href="/fonts/${name}.woff2" as="font" type="font/woff2" crossorigin>\n`)
  .join("");

export function renderShop({ prizes, iconVersion, script }) {
  const description = "everything you can get for the hours you put into tty";
  const tile = (p) => {
    const n = prizes.indexOf(p) + 1;
    return `<li style="--i:${prizes.indexOf(p) % 16}"><button type="button" class="tile" data-prize="${n}">
<span class="pic"><img src="${escapeHtml(p.image)}" alt="" data-px="56" decoding="async"></span>
<h3>${escapeHtml(lower(p.name))}</h3>
<span class="cost">${escapeHtml(hoursLabel(p.hours))}</span>
</button></li>`;
  };
  const detail = (p, i) => {
    const n = i + 1;
    const link = p.url
      ? `<p class="link reveal" style="--d:.08s">check it out on <a href="${escapeHtml(p.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(domain(p.url))}</a></p>`
      : "";
    return `<article class="detail" id="prize-${n}" aria-labelledby="prize-${n}-name" hidden>
<div class="art"><img src="${escapeHtml(p.image)}" alt="${escapeHtml(p.name)}" loading="lazy" decoding="async"></div>
<h2 id="prize-${n}-name">${escapeHtml(lower(p.name))}</h2>
${link}
<p class="desc reveal" style="--d:.14s">${escapeHtml(lower(p.description))}</p>
<p class="meta reveal" style="--d:.2s"><b>${escapeHtml(hoursLabel(p.hours))}</b></p>
</article>`;
  };
  const sections = SECTIONS.map((match) => {
    const list = prizes.filter(match);
    if (!list.length) return "";
    return `<section class="section">
<ul class="tiles">
${list.map(tile).join("\n")}
</ul>
</section>`;
  }).join("\n");
  const body = `<div class="grid">\n${sections}\n</div>\n<div class="stage" hidden>\n<button type="button" class="back">back</button>\n${prizes.map(detail).join("\n")}\n</div>`;
  const page = layout({ title: "shop", description, crumbs: [["tty", "/"], ["shop"]], body, iconVersion, wide: true, extraCss: shopCss, footer: false, script, head: FONT_PRELOADS });
  return page.replace("<main", `<noscript><style>img[data-px]:not(.px-done){visibility:visible}</style></noscript>\n<main`);
}
