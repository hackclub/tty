import { setUpSite } from "./site";

type Challenge = {
  slug: string;
  title: string;
  description: string;
  startsAt: string;
  endsAt: string;
  active: boolean;
  running: boolean;
  shellsPerHour: number;
  entries?: number;
  shipped?: number;
};
type Challenges = { challenges: Challenge[]; baseRate: number };
type Referrals = {
  settings: { active: number; passive: number; max: number };
  overview: { totals: { referrals: number; referrers: number; active: number; passive: number; earnedActive: number; earnedPassive: number } };
};
type Totals = { visits: number; views: number; signups: number; orders: number; loginsStarted: number; linksCopied: number };
type Row = { key: string; views: number; visitors: number };
type Analytics = {
  funnel: { label: string; n: number }[];
  traffic: { totals: Totals; previous: Totals; pages: Row[]; referrers: Row[] };
  shells: { issued: number; spent: number; outstanding: number; reserved: number; baseRate: number };
};

const $ = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;

async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? "something went wrong");
  return data as T;
}

function setError(selector: string, message: string) {
  const target = $<HTMLElement>(selector);
  target.textContent = message;
  target.hidden = !message;
}

function ledger(target: Element, rows: [string, string | number][]) {
  target.replaceChildren(
    ...rows.map(([label, value]) => {
      const row = document.createElement("div");
      const dt = document.createElement("dt");
      const dd = document.createElement("dd");
      dt.textContent = label;
      dd.textContent = String(value);
      row.append(dt, dd);
      return row;
    }),
  );
}

function listRows(target: Element, rows: Row[]) {
  target.classList.add("rows");
  target.replaceChildren(
    ...rows.slice(0, 10).map((row) => {
      const li = document.createElement("li");
      const name = document.createElement("span");
      const count = document.createElement("span");
      name.textContent = row.key || "direct";
      count.className = "meta";
      count.textContent = `${row.views} views, ${row.visitors} visitors`;
      li.append(name, count);
      return li;
    }),
  );
}

async function loadAnalytics() {
  const data = await api<Analytics>(`/api/admin/analytics?range=${encodeURIComponent($<HTMLSelectElement>("[data-range]").value)}`);
  const t = data.traffic.totals;
  const p = data.traffic.previous;
  const delta = (now: number, before: number) => `${now} (was ${before})`;
  ledger($("[data-traffic]"), [
    ["Visitors", delta(t.visits, p.visits)],
    ["Page views", delta(t.views, p.views)],
    ["Signups", delta(t.signups, p.signups)],
    ["Logins started", delta(t.loginsStarted, p.loginsStarted)],
    ["Referral links copied", delta(t.linksCopied, p.linksCopied)],
    ["Orders", delta(t.orders, p.orders)],
  ]);
  ledger($("[data-funnel]"), data.funnel.map((step) => [step.label, step.n]));
  const s = data.shells;
  ledger($("[data-shells]"), [
    ["Issued", s.issued],
    ["Spent", s.spent],
    ["Reserved by pending orders", s.reserved],
    ["Outstanding", s.outstanding],
    ["Base rate per approved hour", s.baseRate],
  ]);
  listRows($("[data-pages]"), data.traffic.pages);
  listRows($("[data-referrers]"), data.traffic.referrers);
}

function loadReferrals(data: Referrals) {
  const form = $<HTMLFormElement>("[data-reward-form]");
  (form.elements.namedItem("passive") as HTMLInputElement).value = String(data.settings.passive);
  (form.elements.namedItem("active") as HTMLInputElement).value = String(data.settings.active);
  const t = data.overview.totals;
  $("[data-referral-totals]").textContent = `${t.referrals} referred by ${t.referrers} people, ${t.active} active and ${t.passive} passive. Rewards paid: ${t.earnedPassive} shells passive, ${t.earnedActive} shells active.`;
}

const localInput = (iso: string) => {
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

let editing: string | null = null;

function resetChallengeForm() {
  editing = null;
  const form = $<HTMLFormElement>("[data-challenge-form]");
  form.reset();
  (form.elements.namedItem("slug") as HTMLInputElement).disabled = false;
  $("[data-challenge-heading]").textContent = "New challenge";
  $("[data-challenge-save]").textContent = "Create challenge";
  $<HTMLElement>("[data-challenge-reset]").hidden = true;
  setError("[data-challenge-error]", "");
}

function editChallenge(challenge: Challenge) {
  editing = challenge.slug;
  const form = $<HTMLFormElement>("[data-challenge-form]");
  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
  field("title").value = challenge.title;
  field("slug").value = challenge.slug;
  field("slug").disabled = true;
  field("description").value = challenge.description;
  field("shellsPerHour").value = String(challenge.shellsPerHour);
  field("startsAt").value = localInput(challenge.startsAt);
  field("endsAt").value = localInput(challenge.endsAt);
  field("active").checked = challenge.active;
  $("[data-challenge-heading]").textContent = `Edit ${challenge.slug}`;
  $("[data-challenge-save]").textContent = "Save challenge";
  $<HTMLElement>("[data-challenge-reset]").hidden = false;
  form.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function loadChallenges(data: Challenges) {
  $("[data-challenge-count]").textContent = String(data.challenges.length);
  $<HTMLElement>("[data-challenges-empty]").hidden = data.challenges.length > 0;
  $("[data-base-rate]").textContent = `The base rate is ${data.baseRate} shells per approved hour.`;
  const list = $("[data-challenges]");
  list.classList.add("rows");
  list.replaceChildren(
    ...data.challenges.map((challenge) => {
      const li = document.createElement("li");
      const text = document.createElement("span");
      text.textContent = challenge.title;
      const status = document.createElement("span");
      status.className = "status";
      status.dataset.status = challenge.running ? "active" : "cancelled";
      status.textContent = challenge.running ? "running" : challenge.active ? "scheduled or ended" : "closed";
      const meta = document.createElement("span");
      meta.className = "meta";
      meta.textContent = `${challenge.shellsPerHour} shells per hour, until ${new Date(challenge.endsAt).toLocaleString()}, ${challenge.entries ?? 0} entered, ${challenge.shipped ?? 0} shipped`;
      const edit = document.createElement("button");
      edit.className = "btn quiet";
      edit.type = "button";
      edit.textContent = "Edit";
      edit.addEventListener("click", () => editChallenge(challenge));
      li.append(text, status, meta, edit);
      return li;
    }),
  );
}

async function refreshChallenges() {
  loadChallenges(await api<Challenges>("/api/admin/challenges"));
}

function challengeBody(form: HTMLFormElement) {
  const field = (name: string) => (form.elements.namedItem(name) as HTMLInputElement).value;
  const body: Record<string, unknown> = {
    title: field("title"),
    description: field("description"),
    shellsPerHour: Number(field("shellsPerHour")),
    startsAt: new Date(field("startsAt")).toISOString(),
    endsAt: new Date(field("endsAt")).toISOString(),
    active: (form.elements.namedItem("active") as HTMLInputElement).checked,
  };
  if (!editing && field("slug").trim()) body.slug = field("slug").trim();
  return body;
}

function wire() {
  $<HTMLFormElement>("[data-reward-form]").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    setError("[data-reward-error]", "");
    try {
      const saved = await api<{ settings: Referrals["settings"] }>("/api/admin/referrals", "POST", {
        passive: Number((form.elements.namedItem("passive") as HTMLInputElement).value),
        active: Number((form.elements.namedItem("active") as HTMLInputElement).value),
      });
      (form.elements.namedItem("passive") as HTMLInputElement).value = String(saved.settings.passive);
      (form.elements.namedItem("active") as HTMLInputElement).value = String(saved.settings.active);
    } catch (err) {
      setError("[data-reward-error]", (err as Error).message);
    }
  });
  $<HTMLFormElement>("[data-challenge-form]").addEventListener("submit", async (event) => {
    event.preventDefault();
    setError("[data-challenge-error]", "");
    try {
      const body = challengeBody(event.currentTarget as HTMLFormElement);
      if (editing) await api(`/api/admin/challenges?slug=${encodeURIComponent(editing)}`, "PUT", body);
      else await api("/api/admin/challenges", "POST", body);
      resetChallengeForm();
      await refreshChallenges();
    } catch (err) {
      setError("[data-challenge-error]", (err as Error).message);
    }
  });
  $("[data-challenge-reset]").addEventListener("click", resetChallengeForm);
  $("[data-range]").addEventListener("change", () => void loadAnalytics());
}

async function start() {
  setUpSite();
  wire();
  const [referrals, challenges] = await Promise.all([api<Referrals>("/api/admin/referrals"), api<Challenges>("/api/admin/challenges")]);
  loadReferrals(referrals);
  loadChallenges(challenges);
  await loadAnalytics();
}

start().catch((err: Error) => {
  $("[data-referral-totals]").textContent = err.message;
});
