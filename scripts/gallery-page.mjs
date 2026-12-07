import { ARROW_ICON, BASE_CSS, headTags, siteFooter, tabBar } from "./site-layout.mjs";

const GALLERY_CSS = `.app{flex:1;width:100%;max-width:1040px;margin:0 auto;padding:clamp(36px,7vh,72px) clamp(8px,3vw,32px) 40px;min-width:0}
.head h1{font-size:clamp(34px,5.2vw,52px);font-weight:600;line-height:1.02;letter-spacing:-.04em}
.head .lede{margin-top:12px;color:var(--soft);max-width:54ch;text-wrap:pretty}
.grid{list-style:none;display:grid;gap:28px 20px;margin-top:clamp(28px,5vh,44px);grid-template-columns:repeat(auto-fill,minmax(280px,1fr))}
.card{display:flex;flex-direction:column;gap:12px;min-width:0}
.shot{aspect-ratio:16/10;border-radius:12px;overflow:hidden;background:var(--raise);border:1px solid var(--line)}
.shot img{width:100%;height:100%;object-fit:cover;display:block}
.card h2{font-size:18px;font-weight:600;letter-spacing:-.02em;line-height:1.25;overflow-wrap:anywhere}
.by{font-size:13px;color:var(--mute)}
.desc{color:var(--soft);font-size:14.5px;text-wrap:pretty;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
.out{display:flex;gap:16px;margin-top:auto;font-size:14px}
.out a{color:var(--text);text-underline-offset:3px;display:inline-flex;align-items:center;gap:6px}
.out svg{width:12px;height:12px}
.status{margin-top:28px;color:var(--soft)}
.more{display:inline-flex;align-items:center;justify-content:center;height:40px;margin-top:36px;padding:0 18px;border:0;border-radius:999px;background:#2c2c31;color:var(--text);font:inherit;font-size:14px;font-weight:500;cursor:pointer}
.more:hover{background:#38383e}
.more:disabled{opacity:.45;cursor:not-allowed}`;

export function renderGallery({ iconVersion, script }) {
  const description = "Terminal apps shipped by teens for tty, a Hack Club YSWS.";
  return `<!DOCTYPE html>
<html lang="en">
<head>
${headTags({ title: "Gallery - tty", description, iconVersion })}
<meta property="og:title" content="Gallery - tty">
<meta property="og:description" content="${description}">
<style>${BASE_CSS}
${GALLERY_CSS}</style>
</head>
<body>
<div class="page">
<main class="intro">
${tabBar("/gallery")}
<div class="app">
<header class="head">
<h1>Gallery</h1>
<p class="lede">Terminal apps that teens built, shipped and had approved for tty.</p>
</header>
<ul class="grid" data-grid aria-label="Approved projects"></ul>
<p class="status" data-status role="status">Loading projects...</p>
<button class="more" type="button" data-more hidden>Show more</button>
<template data-card><li class="card"><div class="shot"><img alt="" loading="lazy" decoding="async"></div><h2></h2><p class="by"></p><p class="desc"></p><p class="out"><a data-code hidden target="_blank" rel="noopener noreferrer">Code${ARROW_ICON}</a><a data-demo hidden target="_blank" rel="noopener noreferrer">Demo${ARROW_ICON}</a></p></li></template>
</div>
${siteFooter()}
</main>
</div>
<script type="module" src="${script}"></script>
</body>
</html>
`;
}
