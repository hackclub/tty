import { ADMIN, ADMIN_CSS } from "./admin-page.mjs";
import { ARROW_ICON, BASE_CSS, CLOSE_ICON, PRIVACY_URL, TERMS_URL, escapeHtml, headTags, siteFooter, tabBar } from "./site-layout.mjs";
import { BASE_RATE } from "../src/lib/shells.mjs";

const APP_CSS = `@font-face{font-family:"Departure Mono";src:url("/fonts/departure-mono.woff2") format("woff2");font-display:swap}
.app{flex:1;width:100%;max-width:1040px;margin:0 auto;padding:clamp(36px,7vh,72px) clamp(8px,3vw,32px) 56px;min-width:0}
.head{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:20px 32px;margin-bottom:clamp(32px,5vh,48px)}
.head h1{font-size:clamp(34px,5.2vw,52px);font-weight:600;line-height:1.02;letter-spacing:-.04em;overflow-wrap:anywhere}
.head .lede{margin-top:12px;color:var(--soft);max-width:54ch;text-wrap:pretty}
h2{font-size:20px;font-weight:600;line-height:1.3;letter-spacing:-.02em;margin-bottom:16px}
h2 .count{display:inline-block;color:var(--mute);font-weight:500;margin-left:6px;white-space:nowrap}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;height:40px;padding:0 18px;border:0;border-radius:999px;background:#2c2c31;color:var(--text);font:inherit;font-size:14px;font-weight:500;text-decoration:none;cursor:pointer;white-space:nowrap;transition:background-color .15s,color .15s}
.btn:hover{background:#38383e}
.btn svg{width:14px;height:14px}
.btn.primary{background:var(--text);color:#141416;font-weight:600}
.btn.primary:hover{background:#fff}
.btn.quiet{background:none;color:var(--soft);padding:0 12px}
.btn.quiet:hover{background:#232326;color:var(--text)}
.btn.danger{color:var(--bad)}
.btn[data-armed],.btn[data-armed]:hover{background:var(--warn);color:#141416;font-weight:600}
.btn.danger[data-armed]{background:var(--bad)}
.btn:disabled{opacity:.45;cursor:not-allowed}
.btn:disabled:hover{background:#2c2c31}
.btn.primary:disabled:hover{background:var(--text)}
.notice{margin-bottom:36px;padding:13px 16px;border-radius:12px;background:#1d1d20;border:1px solid var(--line);color:var(--soft);font-size:14.5px;max-width:720px}
.notice a{color:var(--text);text-underline-offset:3px}
.notice.relogin,.notice.retry{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px 16px;margin-bottom:28px}
.notice.relogin .btn{height:34px;padding:0 16px;font-size:13.5px;color:#141416}
body:has(.toast) .app{padding-bottom:128px}
.toasts{position:fixed;left:0;right:0;bottom:0;z-index:20;display:flex;justify-content:center;padding:0 16px max(16px,env(safe-area-inset-bottom));pointer-events:none}
.toast{display:flex;align-items:flex-start;gap:12px;width:100%;max-width:560px;padding:12px 10px 12px 16px;border-radius:14px;background:#232326;border:1px solid #3b3e45;box-shadow:0 18px 48px rgba(0,0,0,.55);color:var(--text);font-size:14.5px;line-height:1.5;pointer-events:auto;animation:toast-in .22s cubic-bezier(.2,.8,.2,1)}
.toast::before{content:"";flex:none;width:7px;height:7px;margin-top:8px;border-radius:50%;background:var(--ok)}
.toast[data-kind=error]{border-color:#5a3730}
.toast[data-kind=error]::before{background:var(--bad)}
.toast p{flex:1;min-width:0;overflow-wrap:anywhere}
.toast a{color:var(--text);text-underline-offset:3px}
.toast-close{display:grid;place-items:center;flex:none;width:28px;height:28px;margin:-2px 0;border:0;border-radius:8px;background:none;color:var(--mute);cursor:pointer}
.toast-close:hover{background:#2f2f34;color:var(--text)}
.toast-close svg{width:10px;height:10px}
.toast[data-leaving]{opacity:0;transform:translateY(8px);transition:opacity .16s,transform .16s}
@keyframes toast-in{from{opacity:0;transform:translateY(12px)}}
.status{display:inline-flex;align-items:center;gap:7px;height:24px;padding:0 10px;border-radius:999px;background:#232326;border:1px solid #2e2e33;font-size:12.5px;font-weight:500;color:var(--soft);white-space:nowrap}
.status::before{content:"";width:6px;height:6px;border-radius:50%;background:#8d8c95}
.status[data-status=submitted]::before,.status[data-status=changes]::before,.status[data-status=pending]::before{background:var(--warn)}
.status[data-status=active]::before{background:var(--ok)}
.status[data-status=approved]::before,.status[data-status=fulfilled]::before{background:var(--ok)}
.status[data-status=rejected]::before{background:var(--bad)}
.status[data-status=cancelled]{color:var(--mute)}
.list{list-style:none;border-top:1px solid var(--line)}
.empty{color:var(--soft);padding:24px 0;border-top:1px solid var(--line)}
.list:not([hidden])+.empty{border-top:0}
.empty a{color:var(--text);text-underline-offset:3px}
input,textarea,select{width:100%;font:inherit;font-size:15px;color:var(--text);background:#141416;border:1px solid var(--line);border-radius:10px;padding:10px 13px;transition:border-color .15s}
input:focus,textarea:focus,select:focus{outline:none;border-color:#5f5f69}
input:focus-visible,textarea:focus-visible,select:focus-visible{outline:2px solid var(--text);outline-offset:2px}
textarea{min-height:108px;resize:vertical;line-height:1.5}
select{cursor:pointer}
.editor{display:grid;gap:20px;padding:clamp(18px,3vw,28px);margin-bottom:36px;border-radius:16px;background:#1b1b1e;border:1px solid var(--line);max-width:860px}
.editor h2{margin:0}
.fields{display:grid;gap:16px}
.field{display:grid;gap:7px;font-size:13.5px;font-weight:500;color:var(--soft);align-content:start}
.field small{font-weight:400;color:var(--mute);font-size:12.5px}
.actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.form-error{display:flex;gap:10px;align-items:baseline;color:var(--bad);font-size:14.5px}
.form-error::before{content:"";flex:none;width:7px;height:7px;border-radius:50%;background:var(--bad);transform:translateY(-1px)}
.picker{position:relative}
.picker-box{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-height:46px;padding:7px 44px 7px 7px;background:#141416;border:1px solid var(--line);border-radius:10px;cursor:text;transition:border-color .15s}
.picker-box:focus-within,.picker[data-open] .picker-box{border-color:#5f5f69}
.picker-box input{flex:1 1 140px;width:auto;min-width:0;height:30px;padding:0 6px;border:0;border-radius:0;background:none}
.picker-box input::placeholder{color:var(--mute)}
.chips{display:contents;list-style:none}
.chip{display:inline-flex;align-items:center;gap:2px;max-width:100%;height:30px;padding:0 3px 0 11px;border-radius:999px;background:#2a2c31;border:1px solid #3b3e45;color:var(--text);font-size:13.5px;font-weight:500}
.chip span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.chip button{display:grid;place-items:center;flex:none;width:24px;height:24px;border:0;border-radius:50%;background:none;color:var(--soft);cursor:pointer}
.chip button:hover{background:#3d4047;color:var(--text)}
.chip button svg{width:9px;height:9px}
.picker-toggle{position:absolute;top:7px;right:7px;display:grid;place-items:center;width:30px;height:30px;border:0;border-radius:8px;background:none;color:var(--mute);cursor:pointer}
.picker-toggle:hover{background:#232326;color:var(--text)}
.picker-toggle svg{width:12px;height:12px;transition:transform .15s}
.picker[data-open] .picker-toggle svg{transform:rotate(180deg)}
.picker-pop{position:absolute;left:0;right:0;top:calc(100% + 6px);z-index:10;display:grid;padding:6px;border-radius:12px;background:#202024;border:1px solid #3b3e45;box-shadow:0 18px 48px rgba(0,0,0,.55)}
.picker[data-up] .picker-pop{top:auto;bottom:calc(100% + 6px)}
.picker-head{padding:5px 10px 7px;font-size:12.5px;font-weight:400;color:var(--mute)}
.options{position:relative;list-style:none;max-height:min(296px,42vh);overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin}
.option{display:flex;align-items:center;gap:11px;min-height:40px;padding:8px 10px;border-radius:8px;color:var(--text);font-size:14.5px;font-weight:400;cursor:pointer}
.option[data-active]{background:#2e2e34}
.option[aria-disabled=true]{color:var(--mute);cursor:not-allowed}
.option .box{display:grid;place-items:center;flex:none;width:17px;height:17px;border-radius:5px;border:1px solid #5b5b64}
.option[aria-selected=true] .box{background:var(--text);border-color:var(--text)}
.option[aria-selected=true] .box::after{content:"";width:8px;height:4px;border:solid #141416;border-width:0 0 2px 2px;transform:translateY(-1px) rotate(-45deg)}
.option[data-kind=add] .box{border-style:dashed}
.option .name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.option .time{flex:none;color:var(--soft);font-size:13px;font-variant-numeric:tabular-nums}
.option[data-kind] .time{color:var(--mute)}
.picker-note{padding:9px 10px;font-size:14px;color:var(--mute)}
.picker-status{font-size:13px;font-weight:400;line-height:1.5;color:var(--soft);max-width:72ch}
.picker-status a{color:var(--text);text-underline-offset:3px}
.picker-status button{border:0;background:none;padding:0;font:inherit;color:var(--text);text-decoration:underline;text-underline-offset:3px;cursor:pointer}
.picker-status .btn{display:flex;margin-top:10px;height:36px;padding:0 16px;font-size:13.5px;text-decoration:none}
.check{display:flex;gap:10px;align-items:flex-start;margin-top:20px;color:var(--soft);font-size:14px;cursor:pointer}
.check input{width:16px;height:16px;margin-top:3px;flex:none;accent-color:var(--text)}
.check a,.agree a{color:var(--text);text-underline-offset:3px}
.agree{margin-top:16px;font-size:13px;color:var(--mute)}
.choices{display:flex;flex-wrap:wrap;gap:8px}
.choice{position:relative;display:inline-flex}
.choice input{position:absolute;inset:0;width:100%;height:100%;margin:0;padding:0;border:0;opacity:0;cursor:pointer}
.choice span{display:inline-flex;align-items:center;gap:9px;height:40px;padding:0 18px 0 14px;border-radius:999px;border:1px solid var(--line);background:#141416;color:var(--soft);font-size:14.5px;font-weight:500;transition:border-color .15s,background-color .15s,color .15s}
.choice span::before{content:"";flex:none;width:14px;height:14px;border-radius:50%;border:1px solid #5b5b64;box-sizing:border-box}
.choice:hover span{border-color:#5f5f69;color:var(--text)}
.choice input:checked+span{border-color:#6a6a74;background:#2a2c31;color:var(--text)}
.choice input:checked+span::before{border:4px solid var(--text)}
.choice input:focus-visible+span{outline:2px solid var(--text);outline-offset:3px}
.ai-usage textarea{min-height:76px}
.ai-line{margin-top:10px;font-size:14px;color:var(--soft);max-width:68ch;white-space:pre-line;overflow-wrap:anywhere}
.ai-line strong{font-weight:500;color:var(--text)}
.project{display:grid;gap:16px 28px;padding:24px 0;border-bottom:1px solid var(--line)}
.title-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px}
.project h3{font-size:18px;font-weight:600;letter-spacing:-.02em;overflow-wrap:anywhere}
.project .desc{margin-top:8px;color:var(--soft);max-width:68ch;white-space:pre-line;overflow-wrap:anywhere}
.meta{display:flex;flex-wrap:wrap;gap:6px 18px;margin-top:12px;font-size:13.5px;color:var(--mute)}
.meta a{color:var(--soft);text-underline-offset:3px;overflow-wrap:anywhere}
.meta a:hover{color:var(--text)}
.review-note{display:grid;gap:4px;margin-top:14px;padding:12px 14px;border-radius:12px;background:#1d1d20;border:1px solid var(--line);max-width:68ch;white-space:pre-line;overflow-wrap:anywhere}
#adjustments{margin-top:40px}
.update-form{display:grid;gap:12px;margin-top:14px;max-width:68ch}
.order .order-note{flex-basis:100%;display:grid;gap:4px;padding:12px 14px;border-radius:12px;background:#1d1d20;border:1px solid var(--line);white-space:pre-line;overflow-wrap:anywhere;user-select:all}
.order .order-note .review-label{user-select:none}
.adjustment .reason{flex:1 1 20ch;overflow-wrap:anywhere}
.review-note[data-status=changes]{border-color:#5c4a3e}
.review-label{font-size:12.5px;font-weight:500;color:var(--soft);white-space:normal}
.queue-line{margin-top:10px;font-size:13.5px;color:var(--soft);max-width:68ch}
.challenge-line{margin-top:10px;font-size:13.5px;color:var(--soft);max-width:68ch}
.review-line{margin-top:10px;font-size:13.5px;color:var(--mute);max-width:68ch}
.me-head{justify-content:flex-start;align-items:center}
.me-head .avatar{width:76px;height:76px;font-size:30px}
.me-grid{display:grid;gap:48px}
.rows li{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px 16px;padding:13px 0;border-bottom:1px solid var(--line)}
.rows .meta{color:var(--soft);font-size:13.5px}
.ledger{display:grid}
.ledger div{display:flex;justify-content:space-between;align-items:baseline;gap:24px;padding:13px 0;border-bottom:1px solid var(--line)}
.ledger dt{color:var(--soft)}
.ledger dd{font-variant-numeric:tabular-nums;font-weight:500}
.ledger .total{border-bottom:0;padding-top:18px}
.ledger .total dt{color:var(--text);font-weight:600}
.ledger .total dd{font-size:34px;font-weight:600;letter-spacing:-.04em;line-height:1}
.hint{margin-top:14px;font-size:14px;color:var(--mute);max-width:52ch}
.hint a{color:var(--soft);text-underline-offset:3px}
.links{display:grid;border-top:1px solid var(--line)}
.links a{display:flex;align-items:center;gap:16px;padding:16px 6px;border-bottom:1px solid var(--line);text-decoration:none;transition:background-color .15s}
.links a:hover{background:#1b1b1e}
.links .name{font-weight:500}
.links .count{margin-left:auto;color:var(--soft);font-size:14.5px;text-align:right}
.links svg{width:14px;height:14px;color:var(--mute);flex:none}
.signout{margin:28px 0 0 -6px}
.balance{margin-left:auto;text-align:right}
.balance .label{font-size:13.5px;color:var(--soft)}
.balance .value{font-size:clamp(30px,4.4vw,44px);font-weight:600;letter-spacing:-.04em;line-height:1.05;font-variant-numeric:tabular-nums}
.prizes{list-style:none;display:grid;grid-template-columns:repeat(auto-fill,minmax(148px,1fr));gap:32px 16px;margin-bottom:64px}
.prize{display:flex;flex-direction:column;gap:10px;min-width:0}
.prize .pic{position:relative;aspect-ratio:4/3;border-radius:14px;background:#1d1d20;margin-bottom:4px}
.prize .pic img{position:absolute;inset:14%;width:72%;height:72%;object-fit:contain}
.prize .pic.cover{overflow:hidden}
.prize .pic.cover img{inset:0;width:100%;height:100%;object-fit:cover}
.prize h3{font-size:15.5px;font-weight:600;letter-spacing:-.01em;line-height:1.3}
.prize .cost{display:flex;flex-wrap:wrap;gap:0 8px;font-size:14px;color:var(--warn);font-variant-numeric:tabular-nums;margin-top:-6px}
.prize .cost s{color:var(--mute);text-decoration-thickness:1px}
.notice.promo{display:flex;gap:10px;align-items:baseline;color:var(--text);border-color:#4a4136}
.notice.promo::before{content:"";flex:none;width:7px;height:7px;border-radius:50%;background:var(--warn);transform:translateY(-1px)}
.prize .cost.unavailable{color:var(--mute);font-size:13.5px}
.prize .limit{font-size:13px;color:var(--mute);margin-top:-4px}
.prize .desc{font-size:13.5px;color:var(--mute);line-height:1.45;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.buy{display:flex;flex-wrap:wrap;gap:8px;margin-top:auto;padding-top:4px}
.buy select{flex:1 1 100%;height:40px;padding:0 12px;border-radius:999px}
.buy .btn{flex:1}
.order{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;padding:15px 0;border-bottom:1px solid var(--line)}
.order .what{font-weight:500;overflow-wrap:anywhere}
.order .when{color:var(--mute);font-size:13.5px}
.order .end{display:flex;align-items:center;gap:12px;margin-left:auto}
.order .hours{font-variant-numeric:tabular-nums;color:var(--soft)}
.order .end .btn{height:32px;margin-right:-12px}
.share{display:flex;gap:6px;max-width:640px;padding:6px;border-radius:999px;background:#1d1d20;border:1px solid var(--line);margin-bottom:56px}
.share input{border:0;background:none;padding:0 14px;min-width:0;height:44px;font-size:15px;color:var(--text);text-overflow:ellipsis}
.share .btn{height:44px}
.people,.people+.empty{max-width:640px}
.people li{display:flex;align-items:center;gap:12px 16px;padding:14px 0;border-bottom:1px solid var(--line)}
.people .who{flex:1;min-width:0;font-weight:500;overflow-wrap:anywhere}
.people .when{color:var(--mute);font-size:14px;white-space:nowrap}
.start{list-style:none;margin-bottom:56px;border-top:1px solid var(--line)}
.start>li{display:grid;grid-template-columns:28px minmax(0,1fr) auto;align-items:baseline;gap:0 12px;padding:18px 0;border-bottom:1px solid var(--line)}
.start h2{margin:0;font-size:17px;letter-spacing:-.01em}
.start .mark{font:22px/1 "Departure Mono",monospace;color:var(--mute)}
.start .mark svg{width:18px;height:18px;color:var(--ok);transform:translateY(3px)}
.start [data-step=next] h2,.start [data-step=done] h2{color:var(--mute);font-weight:500}
.start [data-step=now]{padding:26px 0 30px}
.start [data-step=now] h2{font-size:24px;letter-spacing:-.025em}
.start [data-step=now] .mark{color:var(--text)}
.start .side{font-size:14px;color:var(--mute);white-space:nowrap}
.start [data-step=now] .side{color:var(--warn)}
.start .sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.step-body{grid-column:2/-1;margin-top:10px;color:var(--soft)}
.step-body p{max-width:60ch}
.step-body strong{color:var(--text);font-weight:600}
.step-body .actions{margin-top:18px}
.step-body .about{margin-top:12px;font-size:14px;color:var(--mute)}
.ideas{display:grid;grid-template-columns:1fr 1fr;gap:20px 12px;margin-top:20px}
.idea{display:grid;gap:10px;align-content:start;padding:0;border:0;background:none;color:var(--soft);font:inherit;font-size:14.5px;font-weight:500;line-height:1.35;text-align:left;cursor:pointer;transition:color .15s}
.idea:hover{color:var(--text)}
.screen{display:grid;place-items:center;height:116px;border-radius:12px;background:#0c0c0d;border:1px solid var(--line);overflow:hidden;transition:border-color .15s}
.idea:hover .screen{border-color:#5f5f69}
.screen-text{font:11px/1.45 "Departure Mono",monospace;color:var(--text);white-space:pre}
.screen-text>span{display:block}
.screen-text.boxed{line-height:1.27}
.screen .ok{color:var(--ok)}.screen .warn{color:var(--warn)}.screen .bad{color:var(--bad)}.screen .dim{color:#5b5b64}
.screen .tile-ok,.screen .tile-warn,.screen .tile-dim{display:inline-block;margin:1px;color:#0c0c0d;background:var(--ok)}
.screen .tile-warn{background:var(--warn)}.screen .tile-dim{background:#3b3e45;color:var(--text)}
.start-name{display:grid;gap:20px;margin-top:20px}
.start-name .screen{height:150px}
.start-name .screen-text{font-size:16.5px}
.start-name input{max-width:420px}
.folders{display:flex;flex-wrap:wrap;gap:8px;margin-top:16px}
.folder{display:inline-flex;gap:10px;align-items:baseline;min-height:40px;padding:8px 14px;border:1px solid var(--line);border-radius:10px;background:#141416;color:var(--text);font:inherit;font-size:14.5px;cursor:pointer;overflow-wrap:anywhere;text-align:left;transition:border-color .15s}
.folder:hover{border-color:#5f5f69}
.folder .time{color:var(--mute);font-variant-numeric:tabular-nums}
.meter{height:10px;margin:14px 0 12px;max-width:560px;background:#26262a;border-radius:3px;overflow:hidden}
.meter span{display:block;height:100%;background:var(--ok);transition:width .5s}
[data-new][data-later]{display:none}
[data-starting] .review-line,[data-starting] .project:first-child .btn.primary{display:none}
@media (min-width:700px){
  .ideas{grid-template-columns:repeat(3,1fr);gap:24px 16px}
  .screen{height:132px}
  .screen-text{font-size:13.75px}
  .start-name{grid-template-columns:260px minmax(0,1fr);gap:28px}
  .fields{grid-template-columns:1fr 1fr}
  .fields .wide{grid-column:1/-1}
  .prizes{grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:36px 20px}
}
@media (min-width:760px){.project{grid-template-columns:minmax(0,1fr) auto;align-items:start}}
@media (min-width:900px){.me-grid{grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:64px}}
@media (max-width:599px){.balance{margin-left:0;text-align:left}.order .what{flex-basis:100%}
  .btn{height:44px}
  .notice.relogin .btn,.picker-status .btn,.order .end .btn{height:44px}
  .choice span{height:44px}
  .option{min-height:44px}
  .chip button{position:relative}
  .chip button::after{content:"";position:absolute;inset:-10px}
  .toast-close{position:relative}
  .toast-close::after{content:"";position:absolute;inset:-8px}
  .picker-toggle::after{content:"";position:absolute;inset:-7px}}
@media (max-width:520px){.share{flex-wrap:wrap;border-radius:18px}.share .btn{flex:1}}
@media (prefers-reduced-motion:reduce){.btn,.links a,input,textarea,select,.toast[data-leaving],.picker-box,.picker-toggle svg,.choice span{transition:none}.toast{animation:none}}`;

const CHEVRON_ICON = `<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5"/></svg>`;

const TOASTS = `<div class="toasts" role="status" aria-live="polite" data-flash></div>
<template data-toast><div class="toast"><p></p><button class="toast-close" type="button" aria-label="Dismiss">${CLOSE_ICON}</button></div></template>`;

function appPage({ page, path, title, description, iconVersion, script, body, css = "" }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
${headTags({ title: `${title} - tty`, description, iconVersion })}
<meta name="robots" content="noindex">
<style>${BASE_CSS}
${APP_CSS}${css && `\n${css}`}</style>
</head>
<body data-page="${page}">
<div class="page">
<main class="intro">
${tabBar(path)}
<div class="app">
${body}
</div>
${siteFooter()}
</main>
</div>
${TOASTS}
<script type="module" src="${script}"></script>
</body>
</html>
`;
}

const ME = `<header class="head me-head">
<span class="avatar" aria-hidden="true" data-avatar></span>
<div>
<h1 data-name>Your account</h1>
<p class="lede" data-joined>Signed in with Hack Club</p>
</div>
</header>
<p class="notice retry" role="status" data-loading>Loading your account...</p>
<div class="me-grid">
<section>
<h2>Shells</h2>
<dl class="ledger">
<div><dt>Earned from approved projects</dt><dd data-approved></dd></div>
<div hidden data-adjustments-row><dt>Adjustments</dt><dd data-adjustments-total></dd></div>
<div><dt>Spent in the shop</dt><dd data-spent></dd></div>
<div class="total"><dt>Available</dt><dd data-available></dd></div>
</dl>
<ul class="list" data-adjustment-list hidden></ul>
<p class="hint">Every hour a reviewer approves on a shipped project earns <span data-rate>${BASE_RATE}</span> shells. Spend them in the <a href="/me/shop">shop</a>.</p>
</section>
<section>
<h2>Your stuff</h2>
<nav class="links" aria-label="account">
<a href="/me/projects"><span class="name">Projects</span><span class="count" data-projects></span>${ARROW_ICON}</a>
<a href="/me/shop#orders"><span class="name">Orders</span><span class="count" data-orders></span>${ARROW_ICON}</a>
<a href="/me/refer"><span class="name">Referrals</span><span class="count" data-referrals></span>${ARROW_ICON}</a>
</nav>
<button class="btn quiet signout" type="button" data-logout>Log out</button>
</section>
</div>`;

const PROJECTS = `<header class="head">
<div>
<h1>Projects</h1>
<p class="lede" data-lede>Keep track of the terminal apps you're building. Shipping one sends it to a reviewer and is final until they respond, and its approved hours go to your balance.</p>
</div>
<button class="btn primary" type="button" data-new>New project</button>
</header>
<p class="notice" data-queue-busy hidden></p>
<p class="notice promo" data-challenge-banner hidden></p>
<p class="notice retry" role="status" data-loading>Loading your projects...</p>
<ol class="start" data-start hidden></ol>
<form class="editor" data-editor hidden>
<h2 data-editor-title>New project</h2>
<div class="fields">
<label class="field wide">Name<input name="name" required maxlength="80" autocomplete="off" placeholder="my-tui"></label>
<label class="field wide">What it does<textarea name="description" maxlength="1000" placeholder="A terminal app that..."></textarea></label>
<label class="field">Code<input name="codeUrl" type="url" maxlength="300" placeholder="https://github.com/you/my-tui"></label>
<label class="field">Playable link<small>A release page, install instructions or a web demo all count. Needed to ship</small><input name="demoUrl" type="url" maxlength="300" placeholder="https://www.npmjs.com/package/my-tui"></label>
<label class="field wide">Screenshot<small>An https link to a still image of the app running (png, jpg or webp, no GIFs). Needed to ship</small><input name="screenshotUrl" type="url" maxlength="300" placeholder="https://raw.githubusercontent.com/you/my-tui/main/screenshot.png"></label>
<div class="field wide">
<label for="hackatime-input" id="hackatime-label">Hackatime projects</label>
<small id="hackatime-hint">Where you tracked the time for this app, up to 10 projects</small>
<div class="picker" data-picker>
<div class="picker-box" data-picker-box>
<ul class="chips" aria-label="Selected Hackatime projects" data-chips></ul>
<input id="hackatime-input" type="text" role="combobox" aria-expanded="false" aria-controls="hackatime-options" aria-autocomplete="list" aria-describedby="hackatime-hint hackatime-status" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="80" enterkeyhint="done" data-picker-input>
<button class="picker-toggle" type="button" tabindex="-1" aria-label="Show your Hackatime projects" data-picker-toggle>${CHEVRON_ICON}</button>
</div>
<div class="picker-pop" data-picker-pop hidden>
<p class="picker-head" data-picker-head></p>
<ul class="options" id="hackatime-options" role="listbox" aria-multiselectable="true" aria-labelledby="hackatime-label" data-picker-options></ul>
</div>
</div>
<div class="picker-status" id="hackatime-status" aria-live="polite" data-picker-status hidden></div>
<template data-chip><li class="chip"><span></span><button type="button">${CLOSE_ICON}</button></li></template>
</div>
<label class="field wide" data-challenge-field hidden>Challenge<small data-challenge-hint>Enter a running challenge before you ship. It only applies if you ship before it ends.</small><select name="challengeSlug"><option value="">No challenge</option></select></label>
<div class="field wide" role="radiogroup" aria-labelledby="ai-label" aria-describedby="ai-hint">
<span id="ai-label">Did you use AI to build this?</span>
<small id="ai-hint">AI-assisted time counts at one third.</small>
<div class="choices">
<label class="choice"><input type="radio" name="usedAi" value="yes" required><span>Yes</span></label>
<label class="choice"><input type="radio" name="usedAi" value="no"><span>No</span></label>
</div>
</div>
<label class="field wide ai-usage" data-ai-usage hidden>How did you use it?<small>Which tools, and for which parts of the app</small><textarea name="aiUsage" maxlength="500" placeholder="Copilot autocomplete in the renderer, ChatGPT to explain ANSI escape codes"></textarea></label>
</div>
<label class="check wide"><input type="checkbox" name="showInGallery" checked><span>Show this project in the public <a href="/gallery" target="_blank" rel="noopener">gallery</a> once it is approved. Only its name, description, screenshot, links and your display name are shown. You can change this any time from the project card.</span></label>
<p class="form-error" role="alert" data-form-error hidden></p>
<div class="actions">
<button class="btn primary" type="submit" data-save>Save project</button>
<button class="btn quiet" type="button" data-cancel>Cancel</button>
</div>
<p class="agree">By shipping you agree to the <a href="/rules" target="_blank" rel="noopener">rules</a> and the Hack Club <a href="${TERMS_URL}" target="_blank" rel="noopener">terms</a> and <a href="${PRIVACY_URL}" target="_blank" rel="noopener">privacy notice</a>.</p>
</form>
<ul class="list" data-list></ul>
<p class="empty" data-empty hidden>No projects yet. Add the terminal app you're working on to start tracking it.</p>`;

const REFER = `<header class="head">
<div>
<h1>Refer friends</h1>
<p class="lede">Send your link to friends who like building things. Anyone who signs in to tty for the first time through it shows up here as passive, and turns active once they have <span data-active-hours>2h</span> of approved projects.</p>
</div>
</header>
<p class="notice" data-rewards hidden></p>
<div class="share">
<input readonly aria-label="Your referral link" data-link value="">
<button class="btn primary" type="button" data-copy disabled>Copy link</button>
</div>
<section>
<h2>People you brought in<span class="count" data-count></span></h2>
<ul class="list people" data-people></ul>
<p class="empty" data-empty hidden>Nobody yet. Your link works for anyone who hasn't signed in to tty before.</p>
</section>`;

function shopBody() {
  return `<header class="head">
<div>
<h1>Shop</h1>
</div>
<div class="balance"><div class="label">Available</div><div class="value" data-balance>0 shells</div></div>
</header>
<p class="notice" data-zero hidden>You have 0 shells to spend. You earn them once a reviewer approves one of your <a href="/me/projects">projects</a>.</p>
<p class="notice" data-region hidden></p>
<ul class="prizes" data-prizes aria-label="Prizes"></ul>
<section id="orders">
<h2>Your orders</h2>
<ul class="list" data-orders></ul>
<p class="empty" data-empty hidden>No orders yet.</p>
</section>
<section id="adjustments" data-adjustments-section hidden>
<h2>Adjustments</h2>
<ul class="list" data-adjustment-list></ul>
</section>`;
}

export function renderAppPages({ iconVersion, script }) {
  const common = { iconVersion, script };
  return {
    "me/index.html": appPage({ ...common, page: "me", path: "/me", title: "Account", description: "Your tty account, shells and activity.", body: ME }),
    "me/projects.html": appPage({ ...common, page: "projects", path: "/me/projects", title: "Projects", description: "Track the terminal apps you're building for tty.", body: PROJECTS }),
    "me/refer.html": appPage({ ...common, page: "refer", path: "/me/refer", title: "Refer friends", description: "Your tty referral link and the people who joined through it.", body: REFER }),
    "me/shop.html": appPage({ ...common, page: "shop", path: "/me/shop", title: "Shop", description: "Spend your tty shells on prizes.", body: shopBody() }),
  };
}

export function renderAdminPage({ iconVersion, script }) {
  return appPage({ iconVersion, script, page: "admin", path: "/admin", title: "Admin", description: "tty admin.", body: ADMIN, css: ADMIN_CSS });
}
