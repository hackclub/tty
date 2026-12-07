import { Marked } from "marked";
import { createHighlighter } from "shiki";
import { shopJsonLd } from "./agent-files.mjs";
import { HOUR_VALUE_CENTS, formatDollars } from "../src/lib/shells.mjs";
import { ARROW_ICON, BASE_CSS, headTags, tabBar } from "./site-layout.mjs";

const CODE_BACKGROUND = "#0f0f11";

const mellow = {
  name: "mellow",
  type: "dark",
  colors: { "editor.background": CODE_BACKGROUND, "editor.foreground": "#d0cfd6" },
  tokenColors: [
    { scope: ["comment", "punctuation.definition.comment"], settings: { foreground: "#7c7b85", fontStyle: "italic" } },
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

const readingMinutes = (markdown) => Math.max(1, Math.ceil(markdown.split(/\s+/).filter(Boolean).length / 200));

const MONO_PRELOAD = `<link rel="preload" href="/fonts/jetbrains-mono-latin.woff2" as="font" type="font/woff2" crossorigin>\n`;

const DOC_CSS = `@font-face{font-family:"JetBrains Mono";font-style:normal;font-weight:100 800;font-display:swap;src:url("/fonts/jetbrains-mono-latin.woff2") format("woff2")}
:root{--mono:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;--prose:#c9c8cf}
@media (prefers-reduced-motion:no-preference){html{scroll-behavior:smooth}}
.intro{overflow:clip}
.doc{flex:1;width:100%;min-width:0;padding:clamp(36px,7vh,72px) clamp(8px,3vw,32px) 64px}
.doc :is(h1,.lede,.name,.desc)::first-letter{text-transform:uppercase}
.head h1{font-size:clamp(34px,5.2vw,52px);font-weight:600;line-height:1.04;letter-spacing:-.04em;text-wrap:balance;overflow-wrap:break-word}
.head .lede{margin-top:14px;color:var(--soft);font-size:18px;line-height:1.5;max-width:54ch;text-wrap:pretty}
.head .meta{margin-top:16px;color:var(--mute);font-size:14px}
code{font-family:var(--mono);font-variant-ligatures:none;font-feature-settings:"calt" 0,"liga" 0}
:not(pre)>code{font-size:.86em;padding:.12em .38em;border-radius:6px;background:#1f1f23;border:1px solid var(--line);color:var(--text);-webkit-box-decoration-break:clone;box-decoration-break:clone}
.btn{display:inline-flex;align-items:center;gap:8px;height:40px;padding:0 18px;border-radius:999px;background:#2c2c31;color:var(--text);font-size:14px;font-weight:500;text-decoration:none;white-space:nowrap;transition:background-color .15s}
.btn:hover{background:#38383e}
.btn.primary{background:var(--text);color:#141416;font-weight:600}
.btn.primary:hover{background:#fff}
.btn svg{width:14px;height:14px;flex:none}
.flip svg{transform:scaleX(-1)}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}.btn{transition:none}}`;

const INDEX_CSS = `.index{max-width:760px;margin:0 auto}
.index .head{margin-bottom:clamp(32px,5vh,48px)}
.guides{list-style:none;border-top:1px solid var(--line)}
.guides a{display:flex;align-items:center;gap:20px;padding:20px 6px;border-bottom:1px solid var(--line);text-decoration:none;transition:background-color .15s}
.guides a:hover{background:#1b1b1e}
.guides .text{flex:1;min-width:0}
.guides .name{display:block;font-size:17px;font-weight:600;line-height:1.35;letter-spacing:-.015em;overflow-wrap:break-word}
.guides .desc{display:block;margin-top:4px;color:var(--soft);font-size:15px;line-height:1.5}
.guides .time{flex:none;color:var(--soft);font-size:14px;font-variant-numeric:tabular-nums}
.guides svg{width:14px;height:14px;color:var(--mute);flex:none}
.guides a:hover svg{color:var(--text)}
.empty{color:var(--soft);padding:24px 0;border-top:1px solid var(--line)}
.hint{margin-top:20px;font-size:14px;color:var(--mute)}
.hint code{white-space:nowrap}
@media (max-width:599px){.guides a{gap:14px;padding:18px 4px}.guides .time{display:none}}
@media (prefers-reduced-motion:reduce){.guides a{transition:none}}`;

const GUIDE_CSS = `.guide{display:grid;grid-template-columns:minmax(0,1fr)}
.article{width:100%;max-width:600px;min-width:0;margin:0 auto}
.up{display:inline-flex;align-items:center;gap:8px;margin-bottom:28px;color:var(--soft);font-size:14px;font-weight:500;text-decoration:none}
.up:hover{color:var(--text)}
.up svg{width:14px;height:14px}
.prose{margin-top:clamp(36px,5vh,52px);font-size:17px;line-height:1.75;color:var(--prose);overflow-wrap:break-word}
.prose>:first-child{margin-top:0}
.prose :is(p,ul,ol,blockquote,table){margin:0 0 22px}
.prose :is(h2,h3,h4){position:relative;color:var(--text);font-weight:600;scroll-margin-top:24px;text-wrap:balance}
.prose h2{margin:60px 0 16px;font-size:26px;line-height:1.25;letter-spacing:-.025em}
.prose h3{margin:40px 0 12px;font-size:20px;line-height:1.3;letter-spacing:-.02em}
.prose h4{margin:32px 0 10px;font-size:17px;line-height:1.4;letter-spacing:-.01em}
.prose :is(h2,h3,h4) a{color:inherit;text-decoration:none}
.prose :is(h2,h3,h4) a::before{content:"#";position:absolute;right:100%;padding-right:.35em;color:var(--mute);font-weight:400;opacity:0;transition:opacity .15s}
.prose :is(h2,h3,h4):hover a::before,.prose :is(h2,h3,h4) a:focus-visible::before{opacity:1}
.prose a{color:var(--text);text-decoration:underline 1px #5a5a63;text-underline-offset:3px;transition:text-decoration-color .15s}
.prose a:hover{text-decoration-color:var(--text)}
.prose strong{color:var(--text);font-weight:600}
.prose :is(ul,ol){padding-left:1.4em}
.prose li{padding-left:.3em}
.prose li+li{margin-top:8px}
.prose li::marker{color:var(--mute)}
.prose ol{font-variant-numeric:tabular-nums}
.prose li>:is(ul,ol){margin:8px 0 0}
.prose li>p{margin:0}
.prose blockquote{padding-left:20px;border-left:2px solid #3b3e45;color:var(--soft)}
.prose blockquote>:last-child{margin-bottom:0}
.prose hr{height:1px;border:0;background:var(--line);margin:48px 0}
.prose pre{margin:28px 0;padding:18px 20px;border:1px solid var(--line);border-radius:12px;background:${CODE_BACKGROUND};overflow-x:auto;font:400 14px/1.65 var(--mono);tab-size:2;scrollbar-width:thin;scrollbar-color:#3b3e45 transparent}
.prose pre code{font:inherit;font-variant-ligatures:none}
.prose figure{margin:36px 0}
.prose figure img{display:block;max-width:100%;height:auto;margin:0 auto}
.prose figcaption{margin-top:12px;color:var(--mute);font-size:14px;line-height:1.5;text-align:center;text-wrap:balance}
.prose figcaption::first-letter{text-transform:uppercase}
.prose table{display:block;width:max-content;max-width:100%;overflow-x:auto;border-collapse:collapse;font-size:15px;line-height:1.5}
.prose :is(th,td){padding:10px 24px 10px 0;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
.prose th{color:var(--text);font-weight:600;border-bottom-color:#3b3e45}
.end{display:flex;flex-wrap:wrap;justify-content:space-between;gap:12px;margin-top:64px;padding-top:28px;border-top:1px solid var(--line)}
.toc{display:none}
.toc p{margin-bottom:12px;color:var(--soft);font-size:13px;font-weight:500}
.toc ol{list-style:none;border-left:1px solid var(--line)}
.toc a{display:block;margin-left:-1px;padding:6px 0 6px 16px;border-left:1px solid transparent;color:var(--mute);font-size:13.5px;line-height:1.45;text-decoration:none;transition:color .15s,border-color .15s}
.toc .sub a{padding-left:28px}
.toc a:hover{color:var(--text)}
.toc a[aria-current]{color:var(--text);border-left-color:var(--text)}
@media (min-width:1180px){
  .guide{grid-template-columns:minmax(0,1fr) minmax(0,600px) minmax(0,1fr);column-gap:96px}
  .article{grid-column:2}
  .toc{display:block;grid-column:3;grid-row:1;position:sticky;top:28px;align-self:start;max-width:232px;margin-top:54px}
}
@media (min-width:860px){.prose :is(pre,figure){margin-inline:-60px}}
@media (hover:none){.prose :is(h2,h3,h4) a::before{display:none}}
@media (max-width:599px){
  .head .lede{font-size:17px}
  .prose{font-size:16px;line-height:1.65}
  .prose h2{margin-top:48px;font-size:22px}
  .prose h3{font-size:18px}
  .prose pre{margin:24px 0;padding:14px 16px;border-radius:10px;font-size:12.5px}
  .prose figure{margin:28px 0}
  .end .btn{flex:1;justify-content:center}
}
@media (prefers-reduced-motion:reduce){.prose a,.prose :is(h2,h3,h4) a::before,.toc a{transition:none}}`;

function layout({ title, description, current, body, iconVersion, css, script, head = "" }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
${headTags({ title: `${title} - tty`, description, iconVersion })}
${head}<style>${BASE_CSS}
${css}</style>
</head>
<body>
<div class="page">
<main class="intro">
${tabBar(current)}
${body}
</main>
</div>
${script ? `<script type="module" src="${script}"></script>\n` : ""}</body>
</html>
`;
}

function outlineNav(headings) {
  const items = headings
    .filter((h) => h.level <= 3)
    .map((h) => `<li${h.level === 3 ? ' class="sub"' : ""}><a href="#${h.id}">${h.label}</a></li>`);
  if (items.length < 2) return "";
  return `<nav class="toc" aria-labelledby="toc-title">
<p id="toc-title">On this page</p>
<ol>
${items.join("\n")}
</ol>
</nav>`;
}

export async function createGuideRenderer({ iconVersion, script }) {
  const highlighter = await createHighlighter({ themes: [mellow], langs: LANGS });
  const minutes = new Map();

  function renderGuide({ name, title, description, markdown, images }) {
    const headings = [];
    const slugs = new Map();
    const marked = new Marked({
      gfm: true,
      renderer: {
        html({ text }) {
          return escapeHtml(text);
        },
        heading({ tokens, depth }) {
          const text = this.parser.parseInline(tokens);
          const level = Math.min(Math.max(depth, 2), 4);
          const slug = slugify(text) || "section";
          const seen = (slugs.get(slug) ?? 0) + 1;
          slugs.set(slug, seen);
          const id = seen === 1 ? slug : `${slug}-${seen}`;
          headings.push({ level, id, label: text.replace(/<[^>]+>/g, "") });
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
    const content = marked.parse(markdown);
    const readTime = readingMinutes(markdown);
    minutes.set(name, readTime);
    const body = `<div class="doc guide">
<article class="article">
<a class="up flip" href="/guides/">${ARROW_ICON}All guides</a>
<header class="head">
<h1>${escapeHtml(title)}</h1>
<p class="lede">${escapeHtml(description)}</p>
<p class="meta">${readTime} min read</p>
</header>
<div class="prose">
${content}</div>
<footer class="end">
<a class="btn flip" href="/guides/">${ARROW_ICON}All guides</a>
<a class="btn primary" href="/me/projects">Ship a project${ARROW_ICON}</a>
</footer>
</article>
${outlineNav(headings)}
</div>`;
    return layout({
      title,
      description,
      current: "/guides/",
      body,
      iconVersion,
      css: `${DOC_CSS}\n${GUIDE_CSS}`,
      script,
      head: markdown.includes("`") ? MONO_PRELOAD : "",
    });
  }

  function renderIndex(entries) {
    const description = "Step-by-step guides for building terminal apps for tty.";
    const items = entries.map((g) => {
      const time = minutes.has(g.name) ? `<span class="time">${minutes.get(g.name)} min read</span>` : "";
      return `<li><a href="/guides/${g.name}"><span class="text"><span class="name">${escapeHtml(g.title)}</span><span class="desc">${escapeHtml(g.description)}</span></span>${time}${ARROW_ICON}</a></li>`;
    });
    const list = items.length
      ? `<ul class="guides">\n${items.join("\n")}\n</ul>`
      : `<p class="empty">No guides yet.</p>`;
    const body = `<div class="doc">
<div class="index">
<header class="head">
<h1>Guides</h1>
<p class="lede">${description}</p>
</header>
${list}
<p class="hint">You can also open them from the terminal with <code>hc guide</code>.</p>
</div>
</div>`;
    return layout({
      title: "Guides",
      description,
      current: "/guides/",
      body,
      iconVersion,
      css: `${DOC_CSS}\n${INDEX_CSS}`,
      script,
    });
  }

  return { renderGuide, renderIndex };
}

const SECTIONS = [(p) => p.category !== "game", (p) => p.category === "game"];

const priceTag = (item) =>
  `<s data-regular hidden></s><span data-price data-value-cents="${item.valueCents}" data-per="${escapeHtml(item.per ?? "")}">${escapeHtml(item.regularLabel)}</span>`;

const SHOP_CSS = `@font-face{font-family:"Departure Mono";src:url("/fonts/departure-mono.woff2") format("woff2");font-display:swap}
.shop{--accent:#f5a191;--link:#e6b99d;--pixel:"Departure Mono",ui-monospace,monospace;flex:1;display:flex;flex-direction:column;width:100%;max-width:800px;min-width:0;margin:0 auto;padding:clamp(36px,7vh,72px) clamp(8px,3vw,32px) 56px}
.shop:has(.stage:not([hidden])){padding-block:16px}
.shop-head{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:20px 32px;margin-bottom:clamp(32px,5vh,48px)}
.shop:has(.stage:not([hidden])) .shop-head{display:none}
.shop-head h1{font-size:clamp(34px,5.2vw,52px);font-weight:600;line-height:1.02;letter-spacing:-.04em}
.shop-head .lede{margin-top:12px;color:var(--soft);max-width:46ch;text-wrap:pretty}
.cta{display:inline-flex;align-items:center;gap:10px;height:44px;padding:0 20px;border-radius:999px;background:var(--text);color:#141416;font-size:15px;font-weight:600;letter-spacing:-.01em;text-decoration:none;white-space:nowrap;transition:background-color .15s}
.cta:hover{background:#fff}
.cta svg{width:14px;height:14px;flex:none}
.section{margin:56px 0 0}
.section:first-of-type{margin-top:0}
.tiles{list-style:none;display:grid;grid-template-columns:repeat(4,1fr);gap:10px 8px}
.tiles li{display:flex}
.tile{flex:1;font:inherit;color:inherit;background:none;cursor:pointer;display:flex;flex-direction:column;align-items:center;text-align:center;gap:10px;padding:16px 8px 14px;border-radius:12px;border:1px solid transparent;transition:background-color .15s,border-color .15s}
.tile:hover,.tile:focus-visible{background:var(--raise);border-color:var(--line);outline:none}
.tile .pic{height:84px;width:100%;display:flex;align-items:center;justify-content:center}
.tile img{max-width:92%;max-height:100%;object-fit:contain;border-radius:3px;transition:transform .2s}
.tile:hover img,.tile:focus-visible img{transform:translateY(-3px)}
.tile h3{font-size:14.5px;line-height:1.3;font-weight:600;letter-spacing:-.01em;color:var(--text)}
.tile .cost{display:flex;flex-wrap:wrap;justify-content:center;gap:0 6px;font-family:var(--pixel);font-size:11px;color:var(--accent);opacity:.85;line-height:1.2}
.tile .cost s,.detail .meta s{color:var(--mute);font-weight:400}
.detail .meta s{margin-right:8px}
.shop-head .promo{margin-top:10px;color:var(--accent);font-family:var(--pixel);font-size:12px;max-width:60ch}
img[data-px]{image-rendering:pixelated;border-radius:0!important}
img[data-px]:not(.px-done){visibility:hidden}
.tile img[data-px]{width:92%;height:auto}
.tiles li{transition:opacity .22s ease,transform .22s ease,filter .22s ease;transition-delay:calc(var(--i) * 12ms)}
.grid.leaving .tiles li{opacity:0;transform:translateY(14px) scale(.92);filter:blur(2px)}
.grid.leaving .tiles li.picked{opacity:1;transform:none;filter:none}
.stage{flex:1;min-height:calc(100dvh - 106px);display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:8px 0 40px}
.back{font:12px/1 var(--pixel);color:var(--soft);background:none;border:1px solid #3a3a3e;border-radius:6px;padding:7px 10px;cursor:pointer;margin:0 0 36px}
.back:hover,.back:focus-visible{color:#141416;background:var(--accent);border-color:var(--accent);outline:none}
.detail{display:flex;flex-direction:column;align-items:center;width:100%;max-width:56ch}
.detail .art{display:flex;align-items:center;justify-content:center;width:min(460px,100%);height:300px}
.detail .art img{width:100%;height:100%;object-fit:contain;image-rendering:pixelated}
.detail h2{margin:32px 0 6px;font-size:30px;line-height:1.15;font-weight:600;letter-spacing:-.03em}
.detail .link{margin:0 0 18px;color:var(--mute);font-size:14px}
.detail .link a{color:var(--link);text-underline-offset:3px}
.detail .link a:hover{color:var(--accent)}
.detail .desc{margin:0 0 18px;font-size:16px;line-height:1.65;color:var(--soft);text-wrap:pretty}
.detail .meta{font-family:var(--pixel);font-size:12px;color:var(--mute)}
.detail .meta b{color:var(--accent);font-weight:400}
.detail .reveal{opacity:0;transform:translateY(6px);animation:rise .35s ease forwards;animation-delay:var(--d)}
@keyframes rise{to{opacity:1;transform:none}}
::view-transition-group(prize-art){animation-duration:.5s;animation-timing-function:cubic-bezier(.2,.8,.2,1)}
::view-transition-old(prize-art),::view-transition-new(prize-art){height:100%;object-fit:contain;image-rendering:pixelated}
::view-transition-group(prize-name){animation-duration:.5s;animation-timing-function:cubic-bezier(.2,.8,.2,1)}
::view-transition-old(root),::view-transition-new(root){animation-duration:.25s}
@media (max-width:599px){.tiles{grid-template-columns:repeat(6,1fr);gap:6px 4px}.tiles li{grid-column:span 2}.tile{padding:12px 4px}.tile .pic{height:64px}.tile h3{font-size:13px}.detail .art{height:220px}.detail h2{font-size:24px}.shop-head .cta{width:100%;justify-content:center}}
@media (prefers-reduced-motion:reduce){.tile img,.tiles li,.cta{transition:none}.detail .reveal{animation:none;opacity:1;transform:none}}`;

const lower = (text) => text.toLowerCase().replace(/hack club/g, "Hack Club");

const domain = (url) => new URL(url).hostname.replace(/^www\./, "");

const FONT_PRELOADS = ["departure-mono"]
  .map((name) => `<link rel="preload" href="/fonts/${name}.woff2" as="font" type="font/woff2" crossorigin>\n`)
  .join("");

const jsonLdScript = (data) => `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>\n`;

export function renderShop({ prizes, catalog, origin, iconVersion, script }) {
  const description = "everything you can get for the shells you earn in tty";
  const tile = (p) => {
    const n = prizes.indexOf(p) + 1;
    const item = catalog[n - 1];
    return `<li style="--i:${prizes.indexOf(p) % 16}"><button type="button" class="tile" data-prize="${n}">
<span class="pic"><img src="${escapeHtml(p.image)}" alt="" data-px="56" decoding="async"></span>
<h3>${escapeHtml(lower(p.name))}</h3>
<span class="cost">${priceTag(item)}</span>
</button></li>`;
  };
  const detail = (p, i) => {
    const n = i + 1;
    const item = catalog[i];
    const link = p.url
      ? `<p class="link reveal" style="--d:.08s">check it out on <a href="${escapeHtml(p.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(domain(p.url))}</a></p>`
      : "";
    return `<article class="detail" id="prize-${n}" aria-labelledby="prize-${n}-name" hidden>
<div class="art"><img src="${escapeHtml(p.image)}" alt="${escapeHtml(p.name)}" loading="lazy" decoding="async"></div>
<h2 id="prize-${n}-name">${escapeHtml(lower(p.name))}</h2>
${link}
<p class="desc reveal" style="--d:.14s">${escapeHtml(lower(p.description))}</p>
<p class="meta reveal" style="--d:.2s"><b>${priceTag(item)}</b></p>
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
  const body = `<div class="shop">
<header class="shop-head">
<div>
<h1>Shop</h1>
<p class="lede">Everything you can get for the shells you earn in tty. Every approved hour earns 1 shell, worth <span data-rate>${formatDollars(HOUR_VALUE_CENTS)}</span> in prizes.</p>
<p class="promo" data-promo hidden></p>
</div>
<a class="cta" href="/me/shop"><span data-order-label>Log in to order</span>${ARROW_ICON}</a>
</header>
<div class="grid">
${sections}
</div>
<div class="stage" hidden>
<button type="button" class="back">back</button>
${prizes.map(detail).join("\n")}
</div>
</div>`;
  const head = `${FONT_PRELOADS}<link rel="canonical" href="${escapeHtml(`${origin}/shop/public`)}">
<link rel="alternate" type="application/json" href="/shop/public.json">
${jsonLdScript(shopJsonLd({ origin, catalog }))}<noscript><style>img[data-px]:not(.px-done){visibility:visible}</style></noscript>
`;
  return layout({ title: "Shop", description, current: "/shop/public", body, iconVersion, css: SHOP_CSS, script, head });
}
