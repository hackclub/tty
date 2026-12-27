export const ADMIN_CSS = `@font-face{font-family:"JetBrains Mono";font-style:normal;font-weight:100 800;font-display:swap;src:url("/fonts/jetbrains-mono-latin.woff2") format("woff2")}
body[data-page=admin]{--mono:"JetBrains Mono",ui-monospace,Menlo,Consolas,monospace;--visits:#8c7cd6;--joined:#cc7f4c;--grid:#26262a}
body[data-page=admin] .app{max-width:1240px;padding-top:24px}
body[data-page=admin] section{margin:0}
.a-head{display:flex;flex-wrap:wrap;align-items:center;gap:10px 20px;padding-bottom:14px}
.a-head h1{font-size:22px;font-weight:600;letter-spacing:-.02em;line-height:1.2}
.seg{display:flex;flex-wrap:wrap;gap:2px}
.seg a,.seg button{display:inline-flex;align-items:center;height:32px;padding:0 12px;border:0;border-radius:8px;background:none;color:var(--soft);font:500 13.5px/1 var(--sans);text-decoration:none;cursor:pointer}
.seg a:hover,.seg button:hover{color:var(--text);background:#1f1f22}
.seg [aria-current],.seg [aria-pressed=true]{color:#fff;background:#2a2c31}
.a-head .ranges{margin-left:auto}
.custom{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding-bottom:14px;font-size:13.5px;color:var(--soft)}
.custom label{display:inline-flex;align-items:center;gap:8px}
.custom input{width:auto;height:34px;padding:0 10px;font-size:13.5px}
.custom .btn{height:34px;padding:0 14px;font-size:13.5px}
.custom .form-error{font-size:13.5px}
.a-bar{display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 24px;padding:9px 0;border-top:1px solid var(--line);font-size:13px;color:var(--mute)}
.a-bar nav{display:flex;flex-wrap:wrap;gap:2px 16px}
.a-bar nav a{color:var(--soft);text-decoration:none}
.a-bar nav a:hover{color:var(--text);text-decoration:underline;text-underline-offset:3px}
.stat-section{padding:26px 0 30px;border-top:1px solid var(--line);scroll-margin-top:12px}
.stat-section[data-section=overview]{padding-top:16px}
.stat-section h2{font-size:17px;margin:0}
.stat-section h3{font-size:14px;font-weight:600;line-height:1.4}
.stat-body{display:grid;gap:26px;margin-top:14px;min-width:0;transition:opacity .15s}
.stat-body>*,.two>*{min-width:0}
[data-section=overview] .stat-body{margin-top:0}
.stat-body[aria-busy=true]{opacity:.45}
.say{color:var(--mute);font-size:13.5px;max-width:92ch;text-wrap:pretty}
.say strong{color:var(--soft);font-weight:500}
.fail{display:flex;flex-wrap:wrap;align-items:center;gap:10px;color:var(--soft);font-size:14px}
.fail .btn{height:32px;padding:0 14px;font-size:13.5px}
.figures{display:grid;grid-template-columns:repeat(auto-fit,minmax(136px,1fr));gap:18px 0}
.figures div{padding:0 16px;border-left:1px solid var(--line);min-width:0}
.figures div:first-child{padding-left:0;border-left:0}
.figures dt{font-size:13px;color:var(--soft)}
.figures dd{font:500 26px/1.25 var(--mono);letter-spacing:-.03em}
.figures dd.was{font:400 12.5px/1.5 var(--sans);letter-spacing:0;color:var(--mute)}
.block{display:grid;gap:10px;align-content:start}
.stat-body>.block+.block{margin-top:8px}
.block-head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:2px 16px}
.link{border:0;background:none;padding:0;font:inherit;font-size:13px;color:var(--soft);text-decoration:underline;text-underline-offset:3px;cursor:pointer}
.link:hover{color:var(--text)}
.readout{display:flex;flex-wrap:wrap;gap:2px 18px;min-height:20px;font:400 12.5px/1.6 var(--mono);color:var(--soft)}
.readout b{font-weight:500;color:var(--text)}
.readout i{display:inline-block;width:8px;height:8px;margin-right:6px;border-radius:2px}
.chart{display:block;width:100%;touch-action:pan-y;cursor:crosshair}
.chart text{font:400 11px var(--mono);fill:var(--mute)}
.chart text.name{font:500 12.5px var(--sans);fill:var(--soft)}
.chart .grid{stroke:var(--grid);shape-rendering:crispEdges}
.chart .cursor{fill:#fff;opacity:0}
.chart:hover .cursor,.chart:focus .cursor{opacity:.07}
.chart .gap{fill:#fff;opacity:.025}
.chart-table summary,.maker summary{width:max-content;font-size:13px;color:var(--soft);cursor:pointer}
.chart-table summary:hover,.maker summary:hover{color:var(--text)}
.chart-table[open] .scroll{margin-top:10px;max-height:320px;overflow-y:auto}
table.t{width:100%;border-collapse:collapse;font-size:13.5px}
.t th{padding:0 0 8px 16px;font-weight:500;font-size:12.5px;line-height:1.35;color:var(--mute);text-align:right;vertical-align:bottom}
.t td{padding:5px 0 5px 16px;border-top:1px solid var(--grid);text-align:right;vertical-align:top;font:400 13px/1.55 var(--mono);white-space:nowrap}
.t th:first-child,.t td:first-child{padding-left:0;text-align:left}
.t td:first-child{white-space:normal;overflow-wrap:anywhere;font:400 14px/1.45 var(--sans);width:40%}
.t .text{text-align:left;white-space:normal;font-family:var(--sans)}
.t th.text{text-align:left}
.t .zero{color:#6f6e77}
.t .sub{margin-left:9px;font-size:12.5px;color:var(--mute)}
.t .bar-line{display:block;height:3px;margin-top:3px;border-radius:0 2px 2px 0;background:var(--visits);min-width:1px}
.t tbody tr:hover td{background:#1a1a1c}
.t .who{border:0;background:none;padding:0;font:inherit;color:var(--text);text-align:left;text-decoration:underline;text-decoration-color:#55555e;text-underline-offset:3px;cursor:pointer;overflow-wrap:anywhere}
.t .who:hover{text-decoration-color:currentColor}
.t .flag{display:block;color:var(--warn)}
.t tr.open>td{border-top-color:transparent;padding:4px 0 18px 20px;white-space:normal;width:auto}
.t tr.open:hover>td{background:none}
.two{display:grid;gap:30px 48px;align-items:start}
.stack{display:grid;gap:26px;min-width:0}
.referrers{margin-top:34px}
.steps{display:grid;list-style:none}
.steps li{display:grid;grid-template-columns:minmax(0,190px) minmax(0,1fr) 56px 110px 90px;align-items:center;gap:4px 16px;padding:6px 0;font-size:14px}
.steps .track{height:14px}
.steps .fill{display:block;height:100%;border-radius:0 3px 3px 0;background:var(--joined)}
.steps b{font:500 14px var(--mono);text-align:right}
.steps .part,.steps .was{font-size:13px;color:var(--soft);text-align:right;white-space:nowrap}
.steps .was{color:var(--mute)}
.steps.visits .fill{background:var(--visits)}
.tools{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;font-size:13.5px;color:var(--soft)}
.tools input[type=search]{width:240px;height:34px;padding:0 12px;font-size:13.5px}
.tools label{display:inline-flex;align-items:center;gap:8px;cursor:pointer}
.tools input[type=checkbox]{width:16px;height:16px;accent-color:var(--text)}
.maker form{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-top:12px;max-width:860px}
.maker label{display:grid;gap:5px;font-size:12.5px;color:var(--soft)}
.maker input,.maker select{height:36px;padding:0 11px;font-size:13.5px}
.maker .out{grid-column:1/-1;display:flex;gap:8px}
.maker .out input{font-family:var(--mono);font-size:12.5px}
.maker .out .btn{height:36px}
.settings{display:grid;gap:44px;padding-top:26px;border-top:1px solid var(--line)}
.settings .editor{margin:16px 0 0}
.settings .rows .meta{margin:0}
.vh{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
@media (min-width:900px){.two{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}}
@media (max-width:760px){
  .a-head .ranges{margin-left:0}
  .seg a,.seg button{height:40px}
  .figures{grid-template-columns:1fr 1fr}
  .figures div,.figures div:first-child{padding:0 0 0 12px;border-left:1px solid var(--line)}
  .steps li{grid-template-columns:minmax(0,1fr) auto auto;padding:9px 0}
  .steps .track{grid-column:1/-1;grid-row:2;height:8px}
  .steps .was,.steps .part:empty{display:none}
  .maker form{grid-template-columns:1fr 1fr}
  .maker input,.maker select,.maker .out .btn,.tools input[type=search]{height:44px}
  .tools input[type=search]{width:100%}
  .link,.t .who,.chart-table summary,.maker summary,.a-bar nav a{padding:8px 0}
  .t.wide thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
  .t.wide,.t.wide>tbody{display:block}
  .t.wide>tbody>tr{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));align-items:end;gap:4px 10px;padding:10px 0;border-top:1px solid var(--grid)}
  .t.wide>tbody>tr>td{display:block;width:auto;padding:0;border:0;text-align:left}
  .t.wide>tbody>tr>td:first-child,.t.wide>tbody>tr.open>td,.t.wide>tbody>tr>td.text{grid-column:1/-1}
  .t.wide>tbody>tr>td:empty{display:none}
  .t.wide>tbody>tr>td[data-label]:not(:first-child)::before{content:attr(data-label);display:block;font:400 11.5px/1.4 var(--sans);color:var(--mute);white-space:normal}
  .t.wide>tbody>tr.open{padding-top:0;border-top:0}
  .t.wide>tbody>tr.open>td{padding:0 0 6px 14px;border-left:2px solid #3b3e45}
}
@media (prefers-reduced-motion:reduce){.stat-body{transition:none}}`;

const RANGES = [
  ["24h", "24h"],
  ["7d", "7d"],
  ["30d", "30d"],
  ["all", "All"],
  ["custom", "Custom"],
];

const SECTIONS = [
  ["overview", ""],
  ["sources", "Sources"],
  ["referrals", "Referrals"],
  ["funnel", "Funnel"],
  ["shop", "Shop"],
  ["visits", "Pages and events"],
];

const section = ([key, title]) => `<section class="stat-section" id="${key}" data-section="${key}"${title ? "" : ' aria-label="Overview"'}>
${title ? `<h2>${title}</h2>\n` : ""}<div class="stat-body" data-body aria-busy="true"><p class="say">Loading...</p></div>
</section>`;

export const ADMIN = `<header class="a-head">
<h1>Admin</h1>
<nav class="seg" aria-label="Admin views"><a href="#stats" data-view-link="stats" aria-current="page">Stats</a><a href="#settings" data-view-link="settings">Settings</a></nav>
<div class="seg ranges" role="group" aria-label="Period" data-ranges>${RANGES.map(([key, label]) => `<button type="button" data-range="${key}" aria-pressed="false">${label}</button>`).join("")}</div>
</header>
<div data-view="stats">
<form class="custom" data-custom hidden>
<label>From <input type="date" name="from" required></label>
<label>to <input type="date" name="to" required></label>
<button class="btn" type="submit">Show</button>
<p class="form-error" role="alert" data-custom-error hidden></p>
</form>
<div class="a-bar">
<nav aria-label="Sections">${SECTIONS.filter(([, title]) => title).map(([key, title]) => `<a href="#${key}">${title}</a>`).join("")}</nav>
<p data-period role="status"></p>
</div>
${SECTIONS.map(section).join("\n")}
</div>
<div class="settings" data-view="settings" hidden>
<p class="say">Only owners can save changes here. Users, prizes, orders, shells and review are in Thesis.</p>
<p class="fail" role="alert" data-settings-error hidden></p>
<section>
<h2>Referral rewards</h2>
<form class="editor" data-reward-form>
<div class="fields">
<label class="field">Passive reward, shells<small>Paid when a referred person verifies their Hack Club identity. 0 turns it off.</small><input name="passive" type="number" min="0" step="0.01" required></label>
<label class="field">Active reward, shells<small>Paid when a referred person reaches the approved hours. 0 turns it off.</small><input name="active" type="number" min="0" step="0.01" required></label>
</div>
<p class="form-error" role="alert" data-reward-error hidden></p>
<div class="actions"><button class="btn primary" type="submit">Save rewards</button><span class="say" role="status" data-reward-saved></span></div>
</form>
</section>
<section>
<h2>Challenges<span class="count" data-challenge-count></span></h2>
<ul class="list" data-challenges></ul>
<p class="empty" data-challenges-empty hidden>No challenges yet.</p>
<form class="editor" data-challenge-form>
<h2 data-challenge-heading>New challenge</h2>
<div class="fields">
<label class="field">Title<input name="title" maxlength="80" required></label>
<label class="field">Slug<small>Lowercase letters and digits separated by dashes. Fixed once created.</small><input name="slug" maxlength="60" pattern="[a-z0-9]+(-[a-z0-9]+)*"></label>
<label class="field">Description<textarea name="description" maxlength="500"></textarea></label>
<label class="field">Shells per hour<small data-base-rate></small><input name="shellsPerHour" type="number" min="0.01" step="0.01" required></label>
<label class="field">Starts<input name="startsAt" type="datetime-local" required></label>
<label class="field">Ends<small>Never extended automatically.</small><input name="endsAt" type="datetime-local" required></label>
<label class="check"><input name="active" type="checkbox" checked><span>Active</span></label>
</div>
<p class="form-error" role="alert" data-challenge-error hidden></p>
<div class="actions">
<button class="btn primary" type="submit" data-challenge-save>Create challenge</button>
<button class="btn quiet" type="button" data-challenge-reset hidden>Cancel edit</button>
</div>
</form>
</section>
</div>`;
