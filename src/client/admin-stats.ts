import { utmValue } from "../lib/visit-source.mjs";
import { chart, count, dayLabel, h, type Bucket } from "./admin-chart";

type Named = { key: string; value: number | null; previous: number | null };
type Period = { range: string; hourly: boolean; from: string; to: string; prev: { from: string; to: string } | null };
type Since = { traffic: string | null; sources: string | null; referralVisits: string | null; signups: string | null; signupSources: string | null };
type Base = { period: Period; since: Since };
type Progress = { signups: number; referred: number; hackatime: number; created: number; shipped: number; approved: number };
type Overview = Base & { numbers: Named[]; days: Bucket[] };
type Source = Progress & { key: string; label: string; names: string[]; visitors: number };
type Link = Progress & { source: string; medium: string; campaign: string; folded: boolean; views: number; visitors: number };
type Site = Progress & { host: string; label: string; folded: boolean; views: number; visitors: number };
type Sources = Base & { groups: Source[]; links: Link[]; sites: Site[]; signups: number; unrecorded: number };
type Referrals = Base & { activeHours: number; signups: number; referrers: number; numbers: Named[]; days: Bucket[] };
type Funnel = Base & { visits: { visitors: number; landing: number; loginStarted: number }; steps: Named[] };
type Campaign = { sent: number; failed: number; opened: number; linked: number; started: number; shipped: number; unsubscribed: number; startedAt: string | null };
type Shop = {
  period: Period;
  shells: { issued: number; clawedBack: number; spent: number; reserved: number; outstanding: number; pendingOrders: number; baseRate: number };
  makers: number;
  limitHits: number;
  prizes: { name: string; orders: number; units: number; shells: number }[];
  regions: { name: string; orders: number; makers: number; shells: number }[];
};
type Metric = { key: string; views: number; visitors: number; previous?: number | null };
type Visits = Base & { total: { views: number; visitors: number }; pages: Metric[]; countries: Metric[]; devices: Metric[]; events: Metric[]; commands: Metric[]; guides: Metric[] };
type Flag = { code: string; title: string; detail: string };
type Referrer = { slackId: string; name: string | null; code: string | null; referrals: number; active: number; earnedPassive: number; earnedActive: number; latest: string | null; flags: Flag[] };
type Referrers = { leaders: Referrer[]; total: number; flaggedCount: number; totals: { referrals: number; referrers: number; active: number; earnedPassive: number; earnedActive: number } };
type Referred = { slackId: string; name: string | null; referredAt: string; projects: number; approvedHours: number; furthest: string; active: boolean };

type Cell = string | number | null | Node;
type Column = { label: string; text?: boolean };
type Row = { cells: Cell[]; sub?: string; share?: number };
type Query = { range: string; from: string; to: string };

const SHOWN = matchMedia("(max-width:760px)").matches ? 5 : 8;
const MIN_FOR_PERCENT = 10;
const MAX_PEOPLE = 500;

export async function api<T>(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, {
    method,
    signal,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `request failed with status ${res.status}`);
  return data as T;
}

const NBSP = "\u00a0";
const whole = (text: string) => text.replaceAll(" ", NBSP);
const longDay = (day: string) => whole(dayLabel(`${day.slice(0, 10)}T00:00:00Z`, true));
const YEAR_MS = 330 * 86_400_000;
const shortDay = (iso: string) => dayLabel(iso, Date.now() - Date.parse(iso) > YEAR_MS);
const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
const say = (...children: (Node | string)[]) => h("p", { class: "say" }, ...children);
const strong = (text: string) => h("strong", {}, text);

let query: Query = { range: "7d", from: "", to: "" };
const params = (extra: Record<string, string> = {}) => {
  const search = new URLSearchParams({ ...extra, range: query.range });
  if (query.range === "custom") {
    search.set("from", query.from);
    search.set("to", query.to);
  }
  return search;
};
const csv = (table: string) => h("a", { class: "link", href: `/api/admin/export?${params({ table })}`, download: "", "aria-label": `Download ${table} as CSV` }, "CSV");

function change({ value, previous }: Named, hasPrevious: boolean, from?: string | null) {
  if (value === null) return "not measured yet";
  if (from) return `counted from ${longDay(from)}`;
  if (!hasPrevious) return "";
  if (previous === null) return "";
  if (previous < MIN_FOR_PERCENT) return `was ${count(previous)}`;
  const percent = Math.round(((value - previous) / previous) * 100);
  return `${percent > 0 ? "+" : ""}${percent}%, was ${count(previous)}`;
}

function figures(numbers: Named[], labels: Record<string, string>, hasPrevious: boolean, from: Record<string, string | null> = {}) {
  return h(
    "dl",
    { class: "figures" },
    ...numbers.map((number) =>
      h("div", {}, h("dt", {}, labels[number.key] ?? number.key), h("dd", {}, number.value === null ? "-" : count(number.value)), h("dd", { class: "was" }, change(number, hasPrevious, from[number.key]))),
    ),
  );
}

function cellNode(cell: Cell, column: Column) {
  const attributes: Record<string, string> = { "data-label": column.label, role: "cell" };
  const empty = cell === null || cell === "";
  const classes = [column.text && "text", (cell === 0 || (empty && !column.text)) && "zero"].filter(Boolean).join(" ");
  if (classes) attributes.class = classes;
  return h("td", attributes, typeof cell === "number" ? count(cell) : empty ? (column.text ? "" : "-") : cell);
}

function tableRow(row: Row, columns: Column[]) {
  const [first, ...rest] = row.cells;
  return h(
    "tr",
    { role: "row" },
    h(
      "td",
      { "data-label": columns[0].label, role: "cell" },
      first instanceof Node ? first : String(first ?? ""),
      row.sub ? h("span", { class: "sub" }, row.sub) : null,
      row.share === undefined ? null : h("span", { class: "bar-line", style: `width:${Math.max(0, Math.min(100, row.share * 100)).toFixed(1)}%` }),
    ),
    ...rest.map((cell, i) => cellNode(cell, columns[i + 1])),
  );
}

function tableShell(caption: string, columns: Column[], rows: HTMLElement[]) {
  const head = h("tr", { role: "row" }, ...columns.map((column) => h("th", { scope: "col", role: "columnheader", ...(column.text && { class: "text" }) }, column.label)));
  return h("table", { class: columns.length > 4 ? "t wide" : "t", role: "table" }, h("caption", { class: "vh" }, caption), h("thead", { role: "rowgroup" }, head), h("tbody", { role: "rowgroup" }, ...rows));
}

type Block = { title: string; note?: string; columns: Column[]; rows: Row[]; empty: string; table?: string };

function block({ title, note, columns, rows, empty, table }: Block) {
  const head = h("div", { class: "block-head" }, h("h3", {}, title), table && rows.length ? csv(table) : null);
  const parts: Node[] = [head];
  if (note) parts.push(say(note));
  if (!rows.length) return h("div", { class: "block" }, ...parts, say(empty));
  const built = rows.map((row) => tableRow(row, columns));
  const extra = built.slice(SHOWN);
  for (const row of extra) row.hidden = true;
  parts.push(tableShell(title, columns, built));
  if (extra.length) {
    const more = h("button", { class: "link", type: "button", "aria-expanded": "false" }, `Show all ${count(rows.length)}`);
    more.addEventListener("click", () => {
      const open = more.getAttribute("aria-expanded") !== "true";
      for (const row of extra) row.hidden = !open;
      more.setAttribute("aria-expanded", String(open));
      more.textContent = open ? "Show fewer" : `Show all ${count(rows.length)}`;
    });
    parts.push(h("div", {}, more));
  }
  return h("div", { class: "block" }, ...parts);
}

const endsNow = (period: Period) => Date.parse(period.to) >= Date.now() - 60_000;
const startsBefore = (period: Period, since: string | null) => Boolean(since) && period.from.slice(0, 10) < (since as string);

const lateStart = (period: Period, since: string | null) => (startsBefore(period, since) ? since : null);

const OVERVIEW_LABELS = { visitors: "Visitors", signups: "Signups", referred: "Signups by referral", shipped: "Projects shipped", approved: "Projects approved", orders: "Orders" };

function periodText({ period, numbers }: Overview) {
  if (period.hourly) return "The last 24 hours, compared with the 24 before. Times are UTC.";
  const lastDay = (iso: string) => whole(dayLabel(new Date(Date.parse(iso) - 1).toISOString(), true));
  const now = `${whole(dayLabel(period.from, true))} to ${lastDay(period.to)}${endsNow(period) ? ", today so far" : ""}`;
  const compared = numbers.some((number) => number.previous !== null);
  const before = compared ? `, compared with ${whole(dayLabel(period.prev!.from))} to ${lastDay(period.prev!.to)}` : period.prev ? ". Nothing to compare with, the period before wasn't fully counted" : "";
  return `${now}${before}. Days are UTC.`;
}

function overview(data: Overview) {
  document.querySelector("[data-period]")!.textContent = periodText(data);
  const since = data.since.traffic;
  return [
    figures(data.numbers, OVERVIEW_LABELS, Boolean(data.period.prev), { visitors: lateStart(data.period, since) }),
    chart({
      title: "Visitors and signups",
      buckets: data.days,
      hourly: data.period.hourly,
      endsNow: endsNow(data.period),
      panels: [
        { key: "visitors", label: "Visitors", unit: "visitors", color: "--visits", height: 104, notMeasured: since ? `not measured before ${longDay(since)}` : "no visits recorded yet" },
        { key: "signups", label: "Signups", unit: "signups", color: "--joined", height: 66 },
      ],
      extra: (bucket) => (bucket.signups ? `${count(Number(bucket.referred ?? 0))} of them by referral` : ""),
    }),
    say(
      data.period.hourly ? "Someone who comes back after midnight UTC counts as a new visitor. " : "A visitor is one person on one day. ",
      "Bots and browsers that ask not to be tracked are left out.",
    ),
  ];
}

const PROGRESS_COLUMNS: Column[] = [{ label: "Signups" }, { label: "By referral" }, { label: "Hackatime" }, { label: "Created" }, { label: "Shipped" }, { label: "Approved" }];
const progress = (row: Progress): Cell[] => [row.signups, row.referred, row.hackatime, row.created, row.shipped, row.approved];

const GROUP_NOTES: Record<string, string> = {
  direct: "typed in, bookmarked, or the app they came from hid it",
  unrecorded: "from before this was kept, asked not to be tracked, or unclear",
  folded: "past the 200 biggest of a day, added together",
};

function sources(data: Sources) {
  const rank = (key: string) => (key === "unrecorded" ? 2 : key === "folded" ? 1 : 0);
  const groups = [...data.groups].sort((a, b) => rank(a.key) - rank(b.key));
  const top = Math.max(1, ...groups.map((group) => group.visitors));
  const kept = data.since.signupSources;
  const notes = ["From Signups on: people who signed up in this period and how far they are now."];
  if (startsBefore(data.period, data.since.sources)) notes.push(`Visitors by source are counted from ${longDay(data.since.sources!)}.`);
  if (!kept) notes.push("No signup has a recorded source yet.");
  else if (data.unrecorded) notes.push(`${whole(`${count(data.unrecorded)} of ${plural(data.signups, "signup")}`)} have no recorded source.`);
  return [
    block({
      title: "Where people come from",
      note: notes.join(" "),
      table: "sources",
      columns: [{ label: "Source" }, { label: "Visitors" }, ...PROGRESS_COLUMNS],
      rows: groups.map((group) => ({
        cells: [group.label, group.key === "unrecorded" ? null : group.visitors, ...progress(group)],
        sub: GROUP_NOTES[group.key] ?? (group.names.length === 1 && group.names[0] === group.label ? "" : group.names.join(", ")),
        share: group.key === "unrecorded" ? undefined : group.visitors / top,
      })),
      empty: "No visits or signups in this period.",
    }),
    block({
      title: "Links with UTM tags",
      table: "links",
      columns: [{ label: "Source, medium, campaign" }, { label: "Views" }, { label: "Visitors" }, ...PROGRESS_COLUMNS],
      rows: data.links.map((link) => ({ cells: [link.folded ? "Small links, added together" : [link.source, link.medium, link.campaign].map((part) => part || "-").join(" / "), link.views, link.visitors, ...progress(link)] })),
      empty: "Nobody came through a tagged link in this period.",
    }),
    linkMaker(),
    block({
      title: "Sites that link here",
      note: "Names like com.slack are phone apps. Coming back from the Hack Club login doesn't count.",
      table: "sites",
      columns: [{ label: "Site" }, { label: "Views" }, { label: "Visitors" }, ...PROGRESS_COLUMNS],
      rows: data.sites.map((site) => ({ cells: [site.folded ? "Small sites, added together" : site.host, site.views, site.visitors, ...progress(site)], sub: site.folded || site.label === site.host ? "" : `part of ${site.label}` })),
      empty: "No visits from other sites in this period.",
    }),
  ];
}

const LINK_PAGES = [["/", "Landing page"], ["/guides/", "Guides"], ["/gallery", "Gallery"], ["/shop/public", "Shop"], ["/terminal", "Terminal"]];
let makerValues: Record<string, string> = {};
let makerOpen = false;

function linkMaker() {
  const page = h("select", { name: "page" }, ...LINK_PAGES.map(([value, label]) => h("option", { value }, label)));
  const field = (name: string, placeholder: string) => h("input", { name, placeholder, maxlength: "40", autocomplete: "off", autocapitalize: "off", spellcheck: "false" });
  const fields: Record<string, HTMLInputElement> = { source: field("source", "slack"), medium: field("medium", "social"), campaign: field("campaign", "launch") };
  const out = h("input", { readonly: "", "aria-label": "Tagged link", name: "link" });
  const copy = h("button", { class: "btn", type: "submit" }, "Copy");
  const status = h("span", { class: "say", role: "status" });
  const clean = (value: string) => utmValue(value.trim().replace(/\s+/g, "-").replace(/[^A-Za-z0-9._-]/g, "")) ?? "";
  const update = () => {
    const link = new URL(page.value, location.origin);
    for (const [name, input] of Object.entries(fields)) if (clean(input.value)) link.searchParams.set(`utm_${name}`, clean(input.value));
    out.value = clean(fields.source.value) ? link.href : "";
    copy.disabled = !out.value;
    status.textContent = "";
    makerValues = { page: page.value, ...Object.fromEntries(Object.entries(fields).map(([name, input]) => [name, input.value])) };
  };
  if (makerValues.page) page.value = makerValues.page;
  for (const [name, input] of Object.entries(fields)) input.value = makerValues[name] ?? "";
  out.placeholder = "Fill in a source";
  const form = h(
    "form",
    {},
    h("label", {}, "Page", page),
    ...Object.entries(fields).map(([name, input]) => h("label", {}, name[0].toUpperCase() + name.slice(1), input)),
    h("div", { class: "out" }, out, copy),
    status,
  );
  form.addEventListener("input", update);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!out.value) return;
    try {
      await navigator.clipboard.writeText(out.value);
      status.textContent = "Copied.";
    } catch {
      out.select();
      status.textContent = "Couldn't copy it. It's selected, copy it by hand.";
    }
  });
  update();
  const details = h("details", { class: "maker" }, h("summary", {}, "Make a tagged link"), form);
  details.open = makerOpen;
  details.addEventListener("toggle", () => (makerOpen = details.open));
  return details;
}

const REFERRAL_LABELS: Record<string, string> = { copied: "Links copied", visits: "Visits with a code", joined: "Signups by referral", active: "Now active" };

function referrals(data: Referrals) {
  const joined = data.numbers.find((number) => number.key === "joined")?.value ?? 0;
  const since = data.since.referralVisits;
  const share = data.signups ? `${count(joined)} of ${plural(data.signups, "signup")} (${Math.round((joined / data.signups) * 100)}%) came through ${plural(data.referrers, "person", "people")}. ` : "No signups in this period. ";
  return [
    figures(data.numbers, REFERRAL_LABELS, Boolean(data.period.prev), { copied: lateStart(data.period, data.since.traffic), visits: lateStart(data.period, since) }),
    say(
      share,
      `Active means at least ${data.activeHours} approved hours by now. Links copied counts the copy button only. `,
      since ? "" : "No visit with a code has been counted yet.",
    ),
    chart({
      title: "Referral visits and signups",
      buckets: data.days,
      hourly: data.period.hourly,
      endsNow: endsNow(data.period),
      panels: [
        { key: "visits", label: "Visits with a code", unit: "visits", color: "--visits", height: 66, notMeasured: since ? `not measured before ${longDay(since)}` : "not measured yet" },
        { key: "joined", label: "Signups by referral", unit: "signups", color: "--joined", height: 66 },
      ],
    }),
  ];
}

const FURTHEST: Record<string, string> = { none: "no project yet", building: "building", rejected: "rejected", changes: "changes asked for", t1: "in review", t2: "in final review", approved: "approved" };
const REFERRER_COLUMNS: Column[] = [{ label: "Person" }, { label: "Referred" }, { label: "Active" }, { label: "Shells earned" }, { label: "Latest" }, { label: "Worth a look", text: true }];

async function people(slackId: string) {
  const { referred } = await api<{ referred: Referred[] }>(`/api/admin/referrers?id=${encodeURIComponent(slackId)}`);
  const columns: Column[] = [{ label: "Referred person" }, { label: "Joined" }, { label: "Projects" }, { label: "Hours" }, { label: "Furthest", text: true }];
  const rows = referred.map((person) =>
    tableRow({ cells: [person.name ?? person.slackId, shortDay(person.referredAt), person.projects, person.approvedHours, `${FURTHEST[person.furthest] ?? person.furthest}${person.active ? ", active" : ""}`], sub: person.slackId }, columns),
  );
  return h("div", {}, tableShell("People referred", columns, rows), referred.length === MAX_PEOPLE ? say(`Only the first ${MAX_PEOPLE} are shown.`) : null);
}

function referrerRows(referrer: Referrer, index: number) {
  const id = `referrer-${index}`;
  const button = h("button", { class: "who", type: "button", "aria-expanded": "false", "aria-controls": id }, referrer.name ?? referrer.slackId);
  const flags = referrer.flags.length ? h("div", {}, ...referrer.flags.map((flag) => h("span", { class: "flag", title: flag.detail }, flag.title))) : "";
  const row = tableRow({ cells: [button, referrer.referrals, referrer.active, referrer.earnedPassive + referrer.earnedActive, referrer.latest ? shortDay(referrer.latest) : null, flags], sub: referrer.slackId }, REFERRER_COLUMNS);
  const cell = h("td", { colspan: String(REFERRER_COLUMNS.length), role: "cell" });
  const detail = h("tr", { class: "open", id, role: "row", hidden: "" }, cell);
  let loaded = false;
  button.addEventListener("click", async () => {
    const open = button.getAttribute("aria-expanded") !== "true";
    button.setAttribute("aria-expanded", String(open));
    detail.hidden = !open;
    if (!open || loaded) return;
    loaded = true;
    cell.replaceChildren(say("Loading..."));
    try {
      const details = referrer.flags.map((flag) => say(strong(`${flag.title}. `), flag.detail));
      cell.replaceChildren(...details, await people(referrer.slackId));
    } catch (err) {
      loaded = false;
      cell.replaceChildren(say(`Couldn't load them: ${(err as Error).message}. Close and open to try again.`));
    }
  });
  return [row, detail];
}

export function referrerBlock() {
  const search = h("input", { type: "search", placeholder: "Name, Slack ID or code", "aria-label": "Search referrers", maxlength: "80" });
  const flagged = h("input", { type: "checkbox" });
  const flaggedLabel = h("span", {}, "Only flagged");
  const status = h("p", { class: "say", role: "status" });
  const list = h("div");
  const more = h("button", { class: "link", type: "button", hidden: "" }, "Show more");
  const block = h(
    "div",
    { class: "block referrers" },
    h("div", { class: "block-head" }, h("h3", {}, "Who brings people in"), h("a", { class: "link", href: "/api/admin/export?table=referrers", download: "", "aria-label": "Download referrers as CSV" }, "CSV")),
    status,
    h("div", { class: "tools" }, search, h("label", {}, flagged, flaggedLabel)),
    list,
    h("div", {}, more),
  );
  let pairs: HTMLElement[][] = [];
  let shown = SHOWN;
  let total = 0;
  let turn = 0;
  let timer = 0;
  const render = () => {
    const filtered = Boolean(search.value.trim()) || flagged.checked;
    list.replaceChildren(pairs.length ? tableShell("Referrers", REFERRER_COLUMNS, pairs.slice(0, shown).flat()) : say(filtered ? "Nobody matches." : "Nobody has referred anyone yet."));
    more.hidden = shown >= total;
    more.textContent = `Show more (${count(Math.max(0, total - shown))} left)`;
  };
  const load = async (offset: number) => {
    const mine = ++turn;
    const filter = new URLSearchParams({ q: search.value.trim(), offset: String(offset), ...(flagged.checked && { flagged: "1" }) });
    try {
      const data = await api<Referrers>(`/api/admin/referrers?${filter}`);
      if (mine !== turn) return;
      const t = data.totals;
      status.textContent = `All time, not only the period above: ${plural(t.referrals, "signup")} through ${plural(t.referrers, "person", "people")}, ${count(t.active)} active, ${plural(t.earnedPassive + t.earnedActive, "shell")} paid out. Open a name to see who they brought.`;
      flaggedLabel.textContent = `Only flagged (${count(data.flaggedCount)})`;
      total = data.total;
      pairs = [...(offset ? pairs : []), ...data.leaders.map((leader, i) => referrerRows(leader, offset + i))];
      shown = offset ? pairs.length : SHOWN;
      render();
    } catch (err) {
      if (mine !== turn) return;
      list.replaceChildren(failure((err as Error).message, () => void load(offset)));
      more.hidden = true;
    }
  };
  search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => void load(0), 250);
  });
  flagged.addEventListener("change", () => void load(0));
  more.addEventListener("click", () => {
    if (shown >= pairs.length) return void load(pairs.length);
    shown = pairs.length;
    render();
  });
  void load(0);
  return block;
}

const STEP_LABELS: Record<string, string> = { signed_up: "Signed up", hackatime: "Connected Hackatime", created: "Created a project", shipped: "Shipped a project", approved: "Had one approved", ordered: "Placed an order" };

function bars(rows: { label: string; value: number; of: number; share: string }[], kind = "") {
  return h(
    "ol",
    { class: `steps ${kind}`.trim() },
    ...rows.map((row) =>
      h(
        "li",
        {},
        h("span", {}, row.label),
        h("span", { class: "track", "aria-hidden": "true" }, h("span", { class: "fill", style: `width:${row.of ? Math.min(100, (row.value / row.of) * 100).toFixed(1) : 0}%` })),
        h("b", {}, count(row.value)),
        h("span", { class: "part" }, row.share),
      ),
    ),
  );
}

function funnel(data: Funnel) {
  const [first] = data.steps;
  const signups = first.value ?? 0;
  const { visitors, landing, loginStarted } = data.visits;
  return [
    h(
      "div",
      { class: "block" },
      h("h3", {}, "After signing up, counted in accounts"),
      say("People who signed up in this period and what they have done by now."),
      signups
        ? bars(
            data.steps.map((step) => ({
              label: STEP_LABELS[step.key] ?? step.key,
              value: step.value ?? 0,
              of: signups,
              share: step === first ? (step.previous === null ? "" : `was ${count(step.previous)}`) : `${Math.round(((step.value ?? 0) / signups) * 100)}% of signups`,
            })),
          )
        : say("Nobody signed up in this period."),
    ),
    h(
      "div",
      { class: "block" },
      h("h3", {}, "Before signing up, counted in visitors per day"),
      say("Visitors are not accounts. Login clicks include people who already have one."),
      visitors
        ? bars(
            [
              { label: "Visited any page", value: visitors },
              { label: "Saw the landing page", value: landing },
              { label: "Clicked log in", value: loginStarted },
            ].map((row) => ({ ...row, of: visitors, share: row.label === "Visited any page" ? "" : `${Math.round((row.value / visitors) * 100)}% of visitors` })),
            "visits",
          )
        : say("No visits recorded in this period."),
    ),
  ];
}

function shop(data: Shop) {
  const { shells } = data;
  const number = (key: string, value: number): Named => ({ key, value, previous: null });
  return [
    h(
      "div",
      { class: "block" },
      h("h3", {}, "Shells, all time"),
      figures(
        [number("issued", shells.issued), number("spent", shells.spent), number("outstanding", shells.outstanding), number("reserved", shells.reserved), number("rate", shells.baseRate)],
        { issued: "Earned or granted", spent: "Spent", outstanding: "Left to spend", reserved: "In pending orders", rate: "Per approved hour" },
        false,
      ),
      shells.pendingOrders || shells.clawedBack
        ? say(shells.pendingOrders ? `Spent includes ${plural(shells.pendingOrders, "pending order")}. ` : "", shells.clawedBack ? `${plural(shells.clawedBack, "shell")} taken back, not in what is left to spend.` : "")
        : null,
    ),
    h(
      "div",
      { class: "two" },
      block({
        title: "Prizes ordered in this period",
        table: "prizes",
        columns: [{ label: "Prize" }, { label: "Orders" }, { label: "Units" }, { label: "Shells" }],
        rows: data.prizes.map((prize) => ({ cells: [prize.name, prize.orders, prize.units, prize.shells], share: prize.orders / Math.max(1, data.prizes[0].orders) })),
        empty: "No orders in this period.",
      }),
      block({
        title: "Where orders go",
        note: data.makers ? `${plural(data.makers, "maker")} ordered. ${data.limitHits ? `${plural(data.limitHits, "order")} stopped by a prize limit. ` : ""}Cancelled and rejected orders are left out.` : undefined,
        columns: [{ label: "Region" }, { label: "Orders" }, { label: "Makers" }, { label: "Shells" }],
        rows: data.regions.map((region) => ({ cells: [region.name, region.orders, region.makers, region.shells], share: region.orders / Math.max(1, data.regions[0].orders) })),
        empty: "No orders in this period.",
      }),
    ),
  ];
}

const EVENT_LABELS: Record<string, [string, string]> = {
  login_started: ["Clicked log in", ""],
  login_completed: ["Finished logging in", "every login, not only new accounts"],
  referral_visit: ["Opened a referral link", ""],
  referral_link_copied: ["Copied their referral link", "the button on the refer page"],
  terminal_command: ["Ran a terminal command", ""],
  guide_viewed: ["Opened a guide", ""],
  gallery_viewed: ["Opened the gallery", ""],
  shop_region_changed: ["Changed the shop region", ""],
  hackatime_connected: ["Connected Hackatime", ""],
  project_created: ["Created a project", ""],
  project_shipped: ["Shipped a project", "every ship, repeats included"],
  order_placed: ["Placed an order", ""],
  order_limit_hit: ["Hit a prize limit", ""],
  review_approved_t1: ["T1 approval", ""],
  review_approved_t2: ["T2 approval", ""],
};
const DEVICES: Record<string, string> = { mobile: "Phone or tablet", desktop: "Computer" };

const countryNames = new Intl.DisplayNames(["en"], { type: "region", fallback: "code" });
function countryName(code: string) {
  if (code === "other") return "Smaller countries, added together";
  try {
    return countryNames.of(code) ?? code;
  } catch {
    return code;
  }
}

function pageName(path: string): Pick<Row, "sub"> & { name: string } {
  if (path === "other") return { name: "Smaller pages, added together" };
  if (path === "/other") return { name: "Unusual addresses", sub: "paths with characters tty doesn't use" };
  return { name: path, sub: path === "/" ? "landing page" : "" };
}

const VIEW_COLUMNS = (label: string): Column[] => [{ label }, { label: "Views" }, { label: "Visitors" }];

function visits(data: Visits) {
  const known = data.countries.reduce((sum, row) => sum + row.visitors, 0);
  const missing = Math.max(0, data.total.visitors - known);
  const top = (rows: Metric[]) => Math.max(1, ...rows.map((row) => row.visitors));
  const list = (rows: Metric[], name: (key: string) => string): Row[] => rows.map((row) => ({ cells: [name(row.key), row.views, row.visitors], share: row.visitors / top(rows) }));
  return [
    h(
      "div",
      { class: "two" },
      block({
        title: "Pages",
        table: "pages",
        columns: VIEW_COLUMNS("Page"),
        rows: data.pages.map((row) => ({ cells: [pageName(row.key).name, row.views, row.visitors], sub: pageName(row.key).sub, share: row.visitors / top(data.pages) })),
        empty: "No page views in this period.",
      }),
      h(
        "div",
        { class: "stack" },
        block({
          title: "Countries",
          note: data.total.visitors && missing ? `Not known for ${count(missing)} of ${plural(data.total.visitors, "visitor")}.` : undefined,
          table: "countries",
          columns: VIEW_COLUMNS("Country"),
          rows: list(data.countries, countryName),
          empty: data.total.visitors ? "The host sent no country for these visits." : "No page views in this period.",
        }),
        block({ title: "Devices", columns: VIEW_COLUMNS("Device"), rows: list(data.devices, (key) => DEVICES[key] ?? key), empty: "No page views in this period." }),
      ),
    ),
    h(
      "div",
      { class: "two" },
      block({
        title: "Events",
        table: "events",
        columns: [{ label: "Event" }, { label: "Times" }, { label: "Before" }],
        rows: data.events.map((row) => {
          const [name, sub] = EVENT_LABELS[row.key] ?? [row.key, ""];
          return { cells: [name, row.views, row.previous ?? null], sub };
        }),
        empty: "No events in this period.",
      }),
      h(
        "div",
        { class: "stack" },
        block({ title: "Guides", columns: [{ label: "Guide" }, { label: "Opened" }, { label: "Visitors" }], rows: list(data.guides, (key) => key), empty: "No guide was opened in this period." }),
        block({ title: "Terminal commands", columns: [{ label: "Command" }, { label: "Runs" }, { label: "Visitors" }], rows: list(data.commands, (key) => key), empty: "No command was run in this period." }),
      ),
    ),
  ];
}

function campaign(data: Campaign) {
  if (!data.startedAt) return [say("No DMs sent yet.")];
  const share = (value: number) => `${((value / Math.max(1, data.sent)) * 100).toFixed(1)}% of DMs`;
  const steps: [string, number][] = [
    ["Pressed Link Hackatime", data.opened],
    ["Linked Hackatime", data.linked],
    ["Made a project", data.started],
    ["Shipped a project", data.shipped],
  ];
  return [
    h(
      "div",
      { class: "block" },
      h("h3", {}, `Hackatime DM, from ${dayLabel(data.startedAt.slice(0, 10))}`),
      say("What people did after they got the DM. The period above doesn't change this."),
      bars([{ label: "Got the DM", value: data.sent, of: data.sent, share: "" }, ...steps.map(([label, value]) => ({ label, value, of: data.sent, share: share(value) }))]),
      say(`${count(data.unsubscribed)} unsubscribed, ${count(data.failed)} couldn't be reached.`),
    ),
  ];
}

const RENDER: Record<string, (data: never) => Node[]> = { overview, sources, referrals, funnel, campaign, shop, visits };

function failure(message: string, retry: () => void) {
  const button = h("button", { class: "btn", type: "button" }, "Try again");
  button.addEventListener("click", retry);
  return h("div", { class: "fail", role: "alert" }, h("span", {}, `Couldn't load this part: ${message}`), button);
}

let loading: AbortController | null = null;

async function loadSection(section: HTMLElement, signal: AbortSignal) {
  const key = section.dataset.section!;
  const body = section.querySelector<HTMLElement>("[data-body]")!;
  body.setAttribute("aria-busy", "true");
  try {
    const data = await api<never>(`/api/admin/analytics?${params({ section: key })}`, "GET", undefined, signal);
    if (signal.aborted) return;
    body.replaceChildren(...RENDER[key](data));
  } catch (err) {
    if (signal.aborted) return;
    if (key === "overview") document.querySelector("[data-period]")!.textContent = "";
    body.replaceChildren(failure((err as Error).message, () => void loadSection(section, signal)));
  }
  body.removeAttribute("aria-busy");
}

export function loadStats(next: Query) {
  query = next;
  loading?.abort();
  loading = new AbortController();
  const { signal } = loading;
  return Promise.all([...document.querySelectorAll<HTMLElement>("[data-section]")].map((section) => loadSection(section, signal)));
}
