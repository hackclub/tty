import { api, loadStats, referrerBlock } from "./admin-stats";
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
type Referrals = { settings: { active: number; passive: number; max: number } };

const $ = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;

function setError(selector: string, message: string) {
  const target = $<HTMLElement>(selector);
  target.textContent = message;
  target.hidden = !message;
}

function loadReferrals(data: Referrals) {
  const form = $<HTMLFormElement>("[data-reward-form]");
  (form.elements.namedItem("passive") as HTMLInputElement).value = String(data.settings.passive);
  (form.elements.namedItem("active") as HTMLInputElement).value = String(data.settings.active);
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
      meta.textContent = `${challenge.shellsPerHour} shells per hour, until ${new Date(challenge.endsAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}, ${challenge.entries ?? 0} entered, ${challenge.shipped ?? 0} shipped`;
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
    $("[data-reward-saved]").textContent = "";
    try {
      const saved = await api<{ settings: Referrals["settings"] }>("/api/admin/referrals", "POST", {
        passive: Number((form.elements.namedItem("passive") as HTMLInputElement).value),
        active: Number((form.elements.namedItem("active") as HTMLInputElement).value),
      });
      (form.elements.namedItem("passive") as HTMLInputElement).value = String(saved.settings.passive);
      (form.elements.namedItem("active") as HTMLInputElement).value = String(saved.settings.active);
      $("[data-reward-saved]").textContent = "Saved.";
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
}

const RANGES = ["24h", "7d", "30d", "all", "custom"];
const MAX_DAYS_BACK = 729;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (value: string) => DATE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

function rangeFromAddress() {
  const search = new URLSearchParams(location.search);
  const range = search.get("range") ?? "";
  const from = search.get("from") ?? "";
  const to = search.get("to") ?? "";
  if (range === "custom") return isDate(from) && isDate(to) ? { range, from, to } : { range: "7d", from: "", to: "" };
  return { range: RANGES.includes(range) ? range : "7d", from: "", to: "" };
}

function markRange(range: string) {
  for (const button of document.querySelectorAll<HTMLButtonElement>("button[data-range]")) button.setAttribute("aria-pressed", String(button.dataset.range === range));
  $<HTMLElement>("[data-custom]").hidden = range !== "custom";
}

function showRange(next: { range: string; from: string; to: string }) {
  const url = new URL(location.href);
  url.search = new URLSearchParams(next.range === "custom" ? next : { range: next.range }).toString();
  history.replaceState(null, "", url);
  markRange(next.range);
  return loadStats(next);
}

function wireRange() {
  const form = $<HTMLFormElement>("[data-custom]");
  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
  const today = new Date().toISOString().slice(0, 10);
  field("to").max = today;
  field("from").max = today;
  field("from").min = field("to").min = new Date(Date.now() - MAX_DAYS_BACK * 86_400_000).toISOString().slice(0, 10);
  for (const button of document.querySelectorAll<HTMLButtonElement>("button[data-range]")) {
    button.addEventListener("click", () => {
      const range = button.dataset.range!;
      if (range !== "custom") return void showRange({ range, from: "", to: "" });
      field("to").value ||= today;
      field("from").value ||= new Date(Date.now() - 13 * 86_400_000).toISOString().slice(0, 10);
      markRange("custom");
      field("from").focus();
    });
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const from = field("from").value;
    const to = field("to").value;
    const problem = !isDate(from) || !isDate(to) ? "Pick both days." : from > to ? "The first day is after the last." : "";
    setError("[data-custom-error]", problem);
    if (!problem) void showRange({ range: "custom", from, to });
  });
  const initial = rangeFromAddress();
  if (initial.range === "custom") {
    field("from").value = initial.from;
    field("to").value = initial.to;
  }
  return initial;
}

let settingsLoaded = false;

async function loadSettings() {
  if (settingsLoaded) return;
  settingsLoaded = true;
  setError("[data-settings-error]", "");
  const [referrals, challenges] = await Promise.allSettled([api<Referrals>("/api/admin/referrals"), api<Challenges>("/api/admin/challenges")]);
  if (referrals.status === "fulfilled") loadReferrals(referrals.value);
  if (challenges.status === "fulfilled") loadChallenges(challenges.value);
  const failed = [referrals, challenges].find((result) => result.status === "rejected") as PromiseRejectedResult | undefined;
  if (!failed) return;
  settingsLoaded = false;
  setError("[data-settings-error]", `Couldn't load the settings: ${(failed.reason as Error).message}. Reload the page to try again.`);
}

function showView() {
  const settings = location.hash === "#settings";
  $<HTMLElement>('[data-view="stats"]').hidden = settings;
  $<HTMLElement>('[data-view="settings"]').hidden = !settings;
  $<HTMLElement>("[data-ranges]").hidden = settings;
  for (const link of document.querySelectorAll<HTMLElement>("[data-view-link]")) {
    if ((link.dataset.viewLink === "settings") === settings) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if (settings) void loadSettings();
}

setUpSite();
wire();
const firstLoad = showRange(wireRange());
$('[data-section="referrals"]').append(referrerBlock());
showView();
let moved = false;
for (const type of ["wheel", "touchstart", "keydown", "pointerdown"]) window.addEventListener(type, () => (moved = true), { once: true, passive: true });
void firstLoad.then(() => {
  if (!moved && location.hash.length > 1) document.getElementById(location.hash.slice(1))?.scrollIntoView();
});
window.addEventListener("hashchange", showView);
