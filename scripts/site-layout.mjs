export const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const TABS = [
  ["/", "tty"],
  ["/terminal", "Terminal"],
  ["/gallery", "Gallery"],
  ["/me/projects", "Projects"],
  ["/me/shop", "Shop"],
  ["/me/refer", "Refer"],
  ["/guides/", "Guides"],
];

export const ARROW_ICON = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8h10M9 4l4 4-4 4"/></svg>`;
export const CLOSE_ICON = `<svg viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7"/></svg>`;
const PLUS_ICON = `<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M6 1.5v9M1.5 6h9"/></svg>`;

export const BASE_CSS = `@font-face{font-family:"Geist";font-style:normal;font-weight:100 900;font-display:swap;src:url("/fonts/geist-latin.woff2") format("woff2")}
:root{--gutter:#000;--panel:#161617;--raise:#1d1d20;--line:#2c2c31;--text:#eeedf2;--mute:#6f6e76;--soft:#a3a2ab;
--ok:#90b99f;--warn:#e6b99d;--bad:#f5a191;
--sans:"Geist",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color-scheme:dark}
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
[hidden]{display:none!important}
html{background:var(--gutter);-webkit-text-size-adjust:100%;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}
body{background:var(--gutter);color:var(--text);font:400 16px/1.55 var(--sans)}
a{color:inherit}
:focus-visible{outline:2px solid var(--text);outline-offset:3px}
.page{display:grid;padding:8px;min-height:100dvh}
.intro{position:relative;border-radius:18px;overflow:hidden;background:var(--panel);display:flex;flex-direction:column;padding:12px;min-width:0}
.bar{display:flex;align-items:center;gap:8px;flex:none;min-width:0}
.tabs{display:flex;align-items:center;gap:4px;overflow-x:auto;scrollbar-width:none;flex:1;min-width:0}
.tabs::-webkit-scrollbar{display:none}
.tab{display:inline-flex;align-items:center;height:34px;border:1px solid transparent;border-radius:9px;flex:none;color:var(--soft);transition:background-color .15s,color .15s}
.tab a{display:flex;align-items:center;height:100%;padding:0 6px 0 14px;font-size:13.5px;font-weight:500;color:inherit;text-decoration:none;white-space:nowrap}
.tab:hover{background:#1f1f22;color:var(--text)}
.tab[data-current]{background:#2a2c31;border-color:#3b3e45;color:#fff}
.close{display:grid;place-items:center;width:20px;height:20px;margin-right:7px;border:0;border-radius:6px;background:none;color:#8d8c95;cursor:pointer;opacity:0}
.tab:hover .close,.tab[data-current] .close,.close:focus-visible{opacity:1}
.close:hover{background:#3d4047;color:#fff}
.close svg{width:10px;height:10px}
.new-tab{display:grid;place-items:center;width:30px;height:30px;border-radius:8px;color:var(--mute);flex:none}
.new-tab:hover{background:#1f1f22;color:var(--text)}
.new-tab svg{width:12px;height:12px}
.avatar{display:grid;place-items:center;width:38px;height:38px;border-radius:50%;background:linear-gradient(135deg,#3b3e45,#26272b);font-weight:600;font-size:15px;flex:none}
.me-chip{display:inline-flex;align-items:center;gap:8px;height:34px;padding:0 12px 0 4px;border:1px solid transparent;border-radius:999px;flex:none;color:var(--soft);font-size:13.5px;font-weight:500;text-decoration:none;transition:background-color .15s,color .15s}
.me-chip:hover{background:#1f1f22;color:var(--text)}
.me-chip[data-current]{background:#2a2c31;border-color:#3b3e45;color:#fff}
.me-chip .avatar{width:26px;height:26px;font-size:12px}
.me-chip .me-name{max-width:16ch;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@media (max-width:599px),(hover:none){.tab:not([data-current]) .close{display:none}.tab:not([data-current]) a{padding-right:14px}}
@media (max-width:599px){.me-chip{padding-right:4px}.me-chip .me-name{display:none}
  .tabs{padding-right:28px;-webkit-mask-image:linear-gradient(to right,#000 calc(100% - 32px),transparent);mask-image:linear-gradient(to right,#000 calc(100% - 32px),transparent)}}
.legal{display:flex;flex-wrap:wrap;gap:6px 20px;justify-content:center;padding:20px 12px 8px;font-size:13px;color:var(--mute)}
.legal a{color:var(--mute);text-underline-offset:3px}
.legal a:hover{color:var(--text)}
@media (prefers-reduced-motion:reduce){.tab,.me-chip{transition:none}}`;

export const siteFooter = () =>
  `<footer class="legal"><a href="/rules">Rules</a><a href="/privacy">Privacy</a><a href="/gallery">Gallery</a></footer>`;

export function tabBar(current) {
  const items = TABS.map(([href, label]) => {
    const on = href === current;
    return `<div class="tab"${on ? " data-current" : ""}><a href="${href}"${on ? ' aria-current="page"' : ""}>${label}</a><button class="close" type="button" aria-label="Close ${label} tab">${CLOSE_ICON}</button></div>`;
  });
  items.push(`<a class="new-tab" href="/terminal" target="_blank" rel="noopener" aria-label="Open a new terminal tab">${PLUS_ICON}</a>`);
  const chip = `<a class="me-chip" href="/me"${current === "/me" ? ' data-current aria-current="page"' : ""} hidden><span class="avatar" aria-hidden="true"></span><span class="me-name"></span></a>`;
  return `<div class="bar">\n<nav class="tabs" aria-label="site">\n${items.join("\n")}\n</nav>\n${chip}\n</div>`;
}

export function headTags({ title, description, iconVersion }) {
  return `<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<meta name="theme-color" content="#000000">
<link rel="icon" href="/ico.png?v=${iconVersion}" type="image/png" sizes="64x64">
<link rel="preload" href="/fonts/geist-latin.woff2" as="font" type="font/woff2" crossorigin>`;
}
