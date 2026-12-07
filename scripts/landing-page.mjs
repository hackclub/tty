import { ARROW_ICON, BASE_CSS, escapeHtml, headTags, siteFooter, tabBar } from "./site-layout.mjs";
import { HOUR_VALUE_CENTS, formatDollars } from "../src/lib/shells.mjs";

const css = `${BASE_CSS}
.stage{flex:1;display:grid;align-items:center;gap:clamp(28px,4vw,64px);margin:0 clamp(16px,4vw,44px);padding:clamp(32px,7vh,72px) 0}
.copy{container-type:inline-size;min-width:0}
.icon{display:block;width:76px;height:76px;margin:0 0 32px -5px}
h1{position:relative;font-size:clamp(34px,8.2cqi,64px);font-weight:600;line-height:1.02;letter-spacing:-.04em;margin-bottom:24px}
h1>span{display:block;text-wrap:balance}
h1 .later{color:var(--mute)}
.pre{display:inline-block;width:0;white-space:nowrap;vertical-align:bottom;transition:width .45s cubic-bezier(.4,0,.2,1),filter .4s ease,opacity .4s ease,transform .4s ease}
.pre.out{filter:blur(12px);opacity:0;transform:translateY(.08em) scale(.96)}
.sizer{position:absolute;visibility:hidden;white-space:pre;pointer-events:none}
.lede{color:var(--soft);font-size:16px;line-height:1.6;max-width:44ch;text-wrap:pretty}
.promo{display:flex;gap:10px;align-items:baseline;margin-top:14px;color:var(--text);font-size:15px;line-height:1.5;max-width:44ch}
.promo::before{content:"";flex:none;width:7px;height:7px;border-radius:50%;background:var(--warn);transform:translateY(-1px)}
.auth{margin-top:34px}
.login{display:inline-flex;align-items:center;gap:10px;height:52px;padding:0 24px;border-radius:999px;background:var(--text);color:#141416;font-size:16px;font-weight:600;letter-spacing:-.01em;text-decoration:none;transition:background-color .15s}
.login:hover{background:#fff}
.login svg{width:16px;height:16px;flex:none}
.account{display:inline-flex;align-items:center;gap:12px;padding:7px;border-radius:999px;background:#1f1f22;border:1px solid #2c2c31}
.who{display:flex;flex-direction:column;line-height:1.25;min-width:0;padding-right:6px;text-decoration:none}
.who:hover .name{text-decoration:underline;text-underline-offset:3px}
.who .name{font-weight:600;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:22ch}
.who .via{font-size:12.5px;color:var(--mute)}
.logout{height:38px;padding:0 16px;border:0;border-radius:999px;background:#2c2c31;color:var(--text);font:inherit;font-size:14px;font-weight:500;cursor:pointer;transition:background-color .15s}
.logout:hover{background:#38383e}
.note{margin-top:14px;font-size:14px;color:var(--soft)}
.note a{color:var(--text);text-underline-offset:3px}
.art{display:block;justify-self:center;order:-1;width:min(78%,320px);height:auto;filter:drop-shadow(0 24px 40px rgba(0,0,0,.55))}
@media (max-width:899px){.icon{display:none}}
@media (min-width:900px){
  .stage{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
  .art{order:0;justify-self:end;width:min(100%,620px,68vh)}
}
@media (prefers-reduced-motion:reduce){.pre,.login,.logout{transition:none}}`;

export function renderLanding({ iconVersion, script, assets, origin }) {
  const lede = `A Hack Club YSWS (You Ship, We Ship) for teens 18 and under. Build a terminal app, track your time with Hackatime and ship it. Every approved hour earns 1 shell, worth <span data-rate>${formatDollars(HOUR_VALUE_CENTS)}</span> toward games, gear and gift cards.`;
  const description = `tty is a Hack Club YSWS for teens 18 and under: ship a terminal app and we ship you prizes. Every approved hour earns 1 shell, worth ${formatDollars(HOUR_VALUE_CENTS)} in the shop.`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
${headTags({ title: "tty", description, iconVersion })}
<meta property="og:title" content="tty">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:image" content="${origin}${assets.og}">
<meta name="twitter:card" content="summary_large_image">
<style>${css}</style>
</head>
<body>
<div class="page">
<main class="intro">
${tabBar("/")}
<div class="stage">
<div class="copy">
<img class="icon" src="${assets.icon}" width="76" height="76" alt="">
<h1><span><span class="pre" aria-hidden="true"></span>tty.</span><span class="later">You ship a terminal app,</span><span class="later">we ship you prizes.</span><span class="sizer" aria-hidden="true"></span></h1>
<p class="lede">${lede}</p>
<p class="promo" data-promo hidden></p>
<p class="promo" data-challenge hidden></p>
<div class="auth" data-auth>
<a class="login" href="/api/auth/login?next=/">Log in with Hack Club${ARROW_ICON}</a>
<div class="account" hidden>
<span class="avatar" aria-hidden="true"></span>
<a class="who" href="/me"><span class="name"></span><span class="via">Signed in with Hack Club</span></a>
<button class="logout" type="button">Log out</button>
</div>
<p class="note" hidden></p>
</div>
</div>
<img class="art" src="${assets.sticker}" width="1100" height="1100" alt="A dinosaur and a penguin at a computer, with a speech bubble saying TTY!">
</div>
${siteFooter()}
</main>
</div>
<script type="module" src="${script}"></script>
</body>
</html>
`;
}
