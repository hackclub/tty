const SVG = "http://www.w3.org/2000/svg";
const LEFT = 44;
const RIGHT = 2;
const TOP = 26;
const PANEL_GAP = 48;
const AXIS = 22;
const MAX_BARS = 120;
const WEEK = 7;

export type Bucket = { at: string; until?: string; [key: string]: number | string | null | undefined };
export type Panel = { key: string; label: string; unit: string; color: string; height: number; notMeasured?: string };
export type ChartOptions = { title: string; buckets: Bucket[]; panels: Panel[]; hourly: boolean; endsNow: boolean; extra?: (bucket: Bucket) => string };

type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attributes: Record<string, string> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  element.append(...children.filter((child): child is Node | string => child !== null && child !== undefined && child !== false));
  return element;
}

function s(tag: string, attributes: Record<string, string | number>, text = "") {
  const element = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
  if (text) element.textContent = text;
  return element;
}

export const count = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 2 });

export const dayLabel = (iso: string, withYear = false) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC", ...(withYear && { year: "numeric" }) });

const hourLabel = (iso: string) => new Date(iso).toISOString().slice(11, 16);

function bucketLabel(bucket: Bucket, hourly: boolean) {
  if (hourly) return `${dayLabel(bucket.at)} ${hourLabel(bucket.at)} UTC`;
  if (bucket.until) return `${dayLabel(bucket.at, true)} to ${dayLabel(bucket.until, true)}`;
  return new Date(bucket.at).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

function byWeek(buckets: Bucket[], keys: string[]) {
  const weeks: Bucket[] = [];
  for (let end = buckets.length; end > 0; end -= WEEK) {
    const part = buckets.slice(Math.max(0, end - WEEK), end);
    const week: Bucket = { at: part[0].at, until: part[part.length - 1].at };
    for (const key of keys) {
      const known = part.map((bucket) => bucket[key]).filter((value): value is number => typeof value === "number");
      week[key] = known.length ? known.reduce((sum, value) => sum + value, 0) : null;
    }
    weeks.unshift(week);
  }
  return weeks;
}

function niceTop(max: number) {
  if (max <= 2) return 2;
  const size = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 4, 5, 10].map((step) => step * size).find((top) => top >= max && top % 2 === 0) ?? 10 * size;
}

export function chart({ title, buckets: raw, panels, hourly, endsNow, extra }: ChartOptions) {
  if (!raw.length) return h("p", { class: "say" }, "Nothing to draw for this period.");
  const keys = Object.keys(raw[0]).filter((key) => key !== "at");
  const weekly = raw.length > MAX_BARS;
  const buckets = weekly ? byWeek(raw, keys) : raw;
  const last = buckets.length - 1;
  const unit = hourly ? "hour" : weekly ? "week" : "day";
  let active = last;

  const readout = h("p", { class: "readout", "aria-hidden": "true" });
  const svg = s("svg", { class: "chart", role: "slider", tabindex: 0, "aria-label": `${title} per ${unit}`, "aria-valuemin": 0, "aria-valuemax": last }) as SVGSVGElement;
  let cursors: Element[] = [];
  let slot = 1;

  const name = (i: number) => `${bucketLabel(buckets[i], hourly)}${endsNow && i === last ? " so far" : ""}`;
  const valueText = (i: number, panel: Panel) => {
    const value = buckets[i][panel.key];
    return typeof value === "number" ? `${count(value)} ${value === 1 ? panel.unit.replace(/s$/, "") : panel.unit}` : `${panel.unit} not measured`;
  };

  function select(i: number) {
    active = Math.min(last, Math.max(0, i));
    const more = extra?.(buckets[active]) ?? "";
    readout.replaceChildren(
      h("b", {}, name(active)),
      ...panels.map((panel) => h("span", {}, h("i", { style: `background:var(${panel.color})` }), valueText(active, panel))),
      ...(more ? [h("span", {}, more)] : []),
    );
    svg.setAttribute("aria-valuenow", String(active));
    svg.setAttribute("aria-valuetext", [name(active), ...panels.map((panel) => valueText(active, panel)), more].filter(Boolean).join(", "));
    for (const cursor of cursors) cursor.setAttribute("x", String(LEFT + active * slot));
  }

  function draw() {
    const width = Math.max(260, Math.round(svg.getBoundingClientRect().width || svg.parentElement?.clientWidth || 800));
    const height = TOP + panels.reduce((sum, panel) => sum + panel.height, 0) + PANEL_GAP * (panels.length - 1) + AXIS;
    slot = (width - LEFT - RIGHT) / buckets.length;
    const bar = Math.max(1, Math.min(56, slot * 0.72));
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("height", String(height));
    const parts: Element[] = [];
    cursors = [];
    let top = TOP;
    for (const panel of panels) {
      const values = buckets.map((bucket) => bucket[panel.key]);
      const known = values.filter((value): value is number => typeof value === "number");
      const ceiling = niceTop(Math.max(0, ...known));
      const base = top + panel.height;
      parts.push(s("text", { class: "name", x: 0, y: top - 12 }, `${panel.label} per ${unit}`));
      for (const tick of [0, ceiling / 2, ceiling]) {
        const y = Math.round(base - (tick / ceiling) * panel.height) + 0.5;
        parts.push(s("line", { class: "grid", x1: LEFT, x2: width - RIGHT, y1: y, y2: y }), s("text", { x: LEFT - 8, y: y + 4, "text-anchor": "end" }, count(tick)));
      }
      const firstKnown = values.findIndex((value) => typeof value === "number");
      const gap = firstKnown < 0 ? buckets.length : firstKnown;
      if (gap > 0) {
        parts.push(s("rect", { class: "gap", x: LEFT, y: top, width: gap * slot, height: panel.height }));
        const note = panel.notMeasured ?? "not measured";
        const wide = gap * slot > note.length * 7 + 12;
        parts.push(s("text", { x: LEFT + 6, y: top + 14 }, wide ? note : ""));
      }
      const cursor = s("rect", { class: "cursor", x: LEFT, y: top, width: slot, height: panel.height });
      cursors.push(cursor);
      parts.push(cursor);
      values.forEach((value, i) => {
        if (typeof value !== "number" || !value) return;
        const tall = Math.max(1.5, (value / ceiling) * panel.height);
        const x = LEFT + i * slot + (slot - bar) / 2;
        const r = Math.min(3, bar / 2, tall);
        parts.push(
          s("path", {
            d: `M${x} ${base}V${base - tall + r}Q${x} ${base - tall} ${x + r} ${base - tall}H${x + bar - r}Q${x + bar} ${base - tall} ${x + bar} ${base - tall + r}V${base}Z`,
            style: `fill:var(${panel.color})`,
            ...(endsNow && i === last && { "fill-opacity": 0.55 }),
          }),
        );
      });
      top = base + PANEL_GAP;
    }
    const axisY = top - PANEL_GAP + 17;
    const every = Math.max(1, Math.ceil(buckets.length / Math.max(2, Math.floor((width - LEFT) / 92))));
    for (let i = last; i >= 0; i -= every) {
      const center = LEFT + i * slot + slot / 2;
      const anchor = center + 28 > width ? "end" : center - 28 < LEFT ? "start" : "middle";
      const x = anchor === "end" ? width - RIGHT : anchor === "start" ? LEFT : center;
      parts.push(s("text", { x, y: axisY, "text-anchor": anchor }, hourly ? hourLabel(buckets[i].at) : dayLabel(buckets[i].at)));
    }
    svg.replaceChildren(...parts);
    select(active);
  }

  const at = (event: PointerEvent) => {
    const box = svg.getBoundingClientRect();
    select(Math.floor((event.clientX - box.left - LEFT) / slot));
  };
  svg.addEventListener("pointermove", at);
  svg.addEventListener("pointerdown", at);
  svg.addEventListener("pointerleave", (event) => {
    if (event.pointerType === "mouse" && document.activeElement !== svg) select(last);
  });
  svg.addEventListener("keydown", (event) => {
    const moves: Record<string, number> = { ArrowLeft: active - 1, ArrowRight: active + 1, ArrowDown: active - 1, ArrowUp: active + 1, PageDown: active - 7, PageUp: active + 7, Home: 0, End: last };
    if (!Object.hasOwn(moves, event.key)) return;
    event.preventDefault();
    select(moves[event.key]);
  });
  let drawn = 0;
  new ResizeObserver(([entry]) => {
    const width = Math.round(entry.contentRect.width);
    if (width === drawn) return;
    drawn = width;
    draw();
  }).observe(svg);

  const table = h("details", { class: "chart-table" }, h("summary", {}, "Show as a table"));
  table.addEventListener("toggle", () => {
    if (!table.open || table.querySelector("table")) return;
    const rows = buckets.map((bucket, i) => h("tr", {}, h("td", {}, name(i)), ...panels.map((panel) => h("td", {}, typeof bucket[panel.key] === "number" ? count(bucket[panel.key] as number) : "not measured")))).reverse();
    table.append(
      h("div", { class: "scroll", tabindex: "0", role: "region", "aria-label": `${title} per ${unit}, table` },
        h("table", { class: "t" }, h("thead", {}, h("tr", {}, h("th", { scope: "col" }, unit[0].toUpperCase() + unit.slice(1)), ...panels.map((panel) => h("th", { scope: "col" }, panel.label)))), h("tbody", {}, ...rows))),
    );
  });
  return h("div", { class: "block" }, readout, svg, table);
}
