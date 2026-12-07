import { pixelate } from "../lib/ansi-image";
import { loadMe, setUpSite } from "./site";
import { track } from "../lib/track";
import { formatShells, perLabel, shellsFor } from "../lib/shells.mjs";
import { dollars, promoText, whenPromoEnds, type RateInfo } from "../lib/shop-rate";

type ShopPrize = {
  slug: string;
  name: string;
  description: string;
  image: string;
  url: string | null;
  category: string;
  per: string | null;
  available: boolean;
  valueCents: number | null;
  regularLabel: string | null;
};
type Catalog = { region: string; prizes: ShopPrize[]; rate: RateInfo };

const esc = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const lower = (text: string) => text.toLowerCase().replace(/hack club/g, "Hack Club");
const domain = (url: string) => new URL(url).hostname.replace(/^www\./, "");
const SECTIONS = [(p: ShopPrize) => p.category !== "game", (p: ShopPrize) => p.category === "game"];

const priceTag = (p: ShopPrize, cls = "") =>
  p.available
    ? `<s data-regular hidden></s><span data-price data-value-cents="${p.valueCents}" data-per="${esc(p.per ?? "")}">${esc(p.regularLabel ?? "")}</span>`
    : `<span class="na${cls}">not available in your region</span>`;

function tileHtml(p: ShopPrize, index: number) {
  return `<li style="--i:${index % 16}"><button type="button" class="tile" data-prize="${esc(p.slug)}">
<span class="pic"><img src="${esc(p.image)}" alt="" data-px="56" decoding="async"></span>
<h3>${esc(lower(p.name))}</h3>
<span class="cost">${priceTag(p)}</span>
</button></li>`;
}

function detailHtml(p: ShopPrize) {
  const link = p.url ? `<p class="link reveal" style="--d:.08s">check it out on <a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${esc(domain(p.url))}</a></p>` : "";
  return `<article class="detail" id="prize-${esc(p.slug)}" aria-labelledby="prize-${esc(p.slug)}-name" hidden>
<div class="art"><img src="${esc(p.image)}" alt="${esc(p.name)}" loading="lazy" decoding="async"></div>
<h2 id="prize-${esc(p.slug)}-name">${esc(lower(p.name))}</h2>
${link}
<p class="desc reveal" style="--d:.14s">${esc(lower(p.description))}</p>
<p class="meta reveal" style="--d:.2s"><b>${priceTag(p)}</b></p>
</article>`;
}

const DISSOLVE = [32, 18, 10];
const SHARPEN = [14, 20, 28, 40, 56, 80, 112, 150, 190];
const STEP_MS = 55;

const grid = document.querySelector<HTMLElement>(".grid");
const stage = document.querySelector<HTMLElement>(".stage");
const details = document.querySelector<HTMLElement>("[data-details]");
const regionSelect = document.querySelector<HTMLSelectElement>("select[data-region]");
const back = document.querySelector<HTMLButtonElement>(".back");
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

type Opened = { tile: HTMLButtonElement; detail: HTMLElement; scroll: number };

let opened: Opened | null = null;
let busy = false;
let run = 0;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function original(img: HTMLImageElement) {
  return (img.dataset.original ??= img.getAttribute("src") ?? "");
}

function setName(el: Element | null | undefined, name: string) {
  if (el instanceof HTMLElement) el.style.viewTransitionName = name;
}

function transition(update: () => void) {
  if (reduced || !document.startViewTransition) {
    update();
    return Promise.resolve();
  }
  return document.startViewTransition(update).finished.catch(() => {});
}

async function play(img: HTMLImageElement, widths: number[], id: number) {
  const frames = await Promise.all(widths.map((width) => pixelate(original(img), width)));
  for (const frame of frames) {
    if (id !== run) return;
    img.src = frame;
    await wait(STEP_MS);
  }
}

function parts(tile: HTMLButtonElement, detail: HTMLElement) {
  return {
    tileImg: tile.querySelector("img")!,
    tileName: tile.querySelector("h3"),
    art: detail.querySelector<HTMLImageElement>(".art img")!,
    name: detail.querySelector("h2"),
  };
}

async function show(n: string, animate: boolean) {
  const tile = document.querySelector<HTMLButtonElement>(`.tile[data-prize="${CSS.escape(n)}"]`);
  const detail = document.getElementById(`prize-${n}`);
  if (!tile || !detail || !grid || !stage || opened || busy) return;
  busy = true;
  const id = ++run;
  const motion = animate && !reduced;
  const { tileImg, tileName, art, name } = parts(tile, detail);
  const item = tile.closest("li");
  opened = { tile, detail, scroll: scrollY };

  if (motion) {
    item?.classList.add("picked");
    grid.classList.add("leaving");
    await play(tileImg, DISSOLVE, id);
  }
  original(art);
  art.src = await pixelate(original(art), motion ? DISSOLVE[DISSOLVE.length - 1] : SHARPEN[SHARPEN.length - 1]);

  setName(tileImg, "prize-art");
  setName(tileName, "prize-name");
  const update = () => {
    setName(tileImg, "");
    setName(tileName, "");
    grid.hidden = true;
    stage.hidden = false;
    detail.hidden = false;
    setName(art, "prize-art");
    setName(name, "prize-name");
    scrollTo(0, 0);
  };
  if (motion) await transition(update);
  else update();

  setName(art, "");
  setName(name, "");
  if (tileImg.dataset.pixel) tileImg.src = tileImg.dataset.pixel;
  grid.classList.remove("leaving");
  item?.classList.remove("picked");
  back?.focus({ preventScroll: true });
  busy = false;

  if (motion) await play(art, SHARPEN, id);
}

async function hide() {
  if (!opened || !grid || !stage || busy) return;
  busy = true;
  run++;
  const { tile, detail, scroll } = opened;
  const { tileImg, tileName, art, name } = parts(tile, detail);
  opened = null;

  setName(art, "prize-art");
  setName(name, "prize-name");
  await transition(() => {
    setName(art, "");
    setName(name, "");
    detail.hidden = true;
    stage.hidden = true;
    grid.hidden = false;
    setName(tileImg, "prize-art");
    setName(tileName, "prize-name");
    scrollTo(0, scroll);
  });
  setName(tileImg, "");
  setName(tileName, "");
  tile.focus({ preventScroll: true });
  busy = false;
}

function close() {
  if (!opened) return;
  if (history.state?.prize) history.back();
  else {
    history.replaceState(null, "", location.pathname + location.search);
    void hide();
  }
}

function pixelateTiles() {
  for (const img of document.querySelectorAll<HTMLImageElement>("img[data-px]:not([data-started])")) {
    img.dataset.started = "1";
    if (!img.getAttribute("src")) continue;
    pixelate(original(img), Number(img.dataset.px))
      .then((url) => {
        img.dataset.pixel = url;
        img.src = url;
      })
      .catch(() => {})
      .finally(() => img.classList.add("px-done"));
  }
}

function render(prizes: ShopPrize[]) {
  if (!grid || !details) return;
  const sections = SECTIONS.map((match) => prizes.filter(match))
    .filter((list) => list.length)
    .map((list) => `<section class="section"><ul class="tiles">${list.map((p) => tileHtml(p, prizes.indexOf(p))).join("\n")}</ul></section>`);
  grid.innerHTML = sections.join("\n") || '<p class="loading">no prizes right now</p>';
  details.innerHTML = prizes.map(detailHtml).join("\n");
  pixelateTiles();
}

grid?.addEventListener("click", (event) => {
  const tile = (event.target as Element).closest<HTMLButtonElement>(".tile[data-prize]");
  if (!tile || opened || busy) return;
  const n = tile.dataset.prize!;
  history.pushState({ prize: n }, "", `#${n}`);
  void show(n, true);
});

back?.addEventListener("click", close);
stage?.addEventListener("click", (event) => {
  if (event.target === stage) close();
});
addEventListener("keydown", (event) => {
  if (event.key === "Escape") close();
});
addEventListener("popstate", () => {
  const n = location.hash.slice(1);
  if (opened) void hide();
  else if (n) void show(n, true);
});

setUpSite();

const orderLabel = document.querySelector<HTMLElement>("[data-order-label]");
if (orderLabel) {
  void loadMe().then(({ user }) => {
    if (user) orderLabel.textContent = "Open your shop";
  });
}

function applyRate(rate: RateInfo) {
  const rateText = document.querySelector<HTMLElement>("[data-rate]");
  if (rateText) rateText.textContent = dollars(rate.rate);
  const promo = document.querySelector<HTMLElement>("[data-promo]");
  if (promo) {
    promo.textContent = promoText(rate);
    promo.hidden = !rate.promo;
  }
  for (const price of document.querySelectorAll<HTMLElement>("[data-price][data-value-cents]")) {
    const value = Number(price.dataset.valueCents);
    if (!value) continue;
    const label = (r: number) => `${formatShells(shellsFor(value, r))}${perLabel(price.dataset.per || null)}`;
    price.textContent = label(rate.rate);
    const regular = price.previousElementSibling;
    if (regular instanceof HTMLElement && regular.hasAttribute("data-regular")) {
      regular.textContent = label(rate.baseRate);
      regular.hidden = rate.rate === rate.baseRate;
    }
  }
}

let loaded = 0;

async function load(region: string) {
  const id = ++loaded;
  const res = await fetch(`/api/shop/catalog?region=${encodeURIComponent(region)}`).catch(() => null);
  if (id !== loaded) return;
  if (!res?.ok) {
    if (grid && !grid.querySelector(".tile")) grid.innerHTML = '<p class="loading">couldn\'t load the prizes, try again later</p>';
    return;
  }
  const catalog = (await res.json()) as Catalog;
  render(catalog.prizes);
  applyRate(catalog.rate);
  whenPromoEnds(catalog.rate, () => void load(region));
  const hash = location.hash.slice(1);
  if (hash && !opened) void show(hash, false);
}

async function homeRegion() {
  const { user } = await loadMe();
  if (!user) return "us";
  const shop = await fetch("/api/shop", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return typeof shop?.region === "string" ? shop.region : "us";
}

regionSelect?.addEventListener("change", () => {
  track("shop_region_changed", regionSelect.value);
  void load(regionSelect.value);
});

void homeRegion().then((region) => {
  if (regionSelect && [...regionSelect.options].some((o) => o.value === region)) regionSelect.value = region;
  return load(regionSelect?.value ?? region);
});
