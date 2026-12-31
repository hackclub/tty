import { setUpSite, showAvatar } from "./site";
import { loginHref, track } from "../lib/track";
import { formatShells, perLabel } from "../lib/shells.mjs";
import { challengeEarns, challengeLine, loadRate, shellCount, shellsPerHour, type RateInfo } from "../lib/shop-rate";
import { BUSY_LINE, formatWait } from "../lib/queue-wait.mjs";

type Balance = { approved: number; adjustments?: number; spent: number; available: number };
type ProjectStatus = "building" | "submitted" | "changes" | "approved" | "rejected";
type Project = {
  id: string;
  name: string;
  description: string;
  codeUrl: string;
  demoUrl: string;
  hackatimeProjects: string[];
  status: ProjectStatus;
  approvedHours: number;
  approvedShells?: number;
  baselineShells?: number;
  shellRate?: number | null;
  makerNote?: string;
  isUpdate?: boolean;
  updates?: number;
  updateNote?: string;
  baselineHours?: number;
  usedAi?: boolean | null;
  aiUsage?: string;
  screenshotUrl?: string;
  showInGallery?: boolean;
  challengeSlug?: string | null;
  challengeMultiplier?: number | null;
  queue?: { stage: "t1" | "fraud" | "t2"; position: number | null; waitMinutes: number | null; thesis?: { stage: string | null; phase: string | null; sendState?: "failed" | "waiting" } } | null;
  createdAt: string;
  updatedAt: string;
};
type Challenge = { slug: string; title: string; description: string; multiplier: number; endsAt: string; baseRate?: number; shellsPerHour?: number };
type OrderStatus = "pending" | "fulfilled" | "cancelled" | "rejected";
type Order = { id: string; prize: string; prizeName: string; quantity: number; hours: number; shells?: number; status: OrderStatus; statusNote?: string; fulfilmentNote?: string; createdAt: string };
type Adjustment = { id: string; amount: number; reason: string; kind: string; createdAt: string };
type ShippingAddress = {
  id: string;
  version: string;
  firstName: string;
  lastName: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
  primary: boolean;
};
type Prize = {
  slug: string;
  name: string;
  description: string;
  image: string;
  url: string | null;
  per: string | null;
  maxQuantity: number;
  personLimit: number | null;
  ordered?: number;
  physical: boolean;
  available: boolean;
  shells: number | null;
  category?: string;
};
type RegionInfo = { code: string; label: string };
type Account = {
  user: { name: string; slackId: string; dev?: boolean };
  joinedAt: string | null;
  projects: number;
  approvedProjects: number;
  orders: number;
  referrals: number;
  activeReferrals?: number;
  passiveReferrals?: number;
  balance: Balance;
  adjustments?: Adjustment[];
  identityReason?: "missing" | "unverified" | "stale" | null;
};
type Referral = { name: string; at: string; active?: boolean };
type Referrals = {
  code: string;
  link: string;
  activeHours?: number;
  referrals: Referral[];
  counts: { active: number; passive: number };
  rewards: { active?: number; passive?: number };
  earned: number;
};
type Shop = { prizes: Prize[]; region: string | null; regions: RegionInfo[]; balance: Balance; adjustments?: Adjustment[]; orders: Order[]; rate?: RateInfo };
type OrderResult = { order: Order; balance: Balance };
type Child = Node | string | null | undefined | false;
type HackatimeProject = { name: string; seconds: number };
type HackatimeList = { projects: HackatimeProject[]; since: string | null };
type PickerState = "loading" | "ok" | "not_connected" | "not_configured" | "unavailable";
type PickerOption = { name: string; seconds: number | null; kind: "project" | "saved" | "add" };

class ApiError extends Error {
  status: number;
  reason: string;
  constructor(status: number, message: string, reason = "") {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

const PROJECT_STATUS: Record<ProjectStatus, string> = { building: "Building", submitted: "In review", changes: "Changes requested", approved: "Approved", rejected: "Rejected" };
const REVIEW_LINE: Partial<Record<ProjectStatus, string>> = {
  submitted: "Shipped and waiting for a reviewer. It stays locked until they respond.",
  changes: "A reviewer asked for changes. Update it, then ship it again.",
  rejected: "A reviewer rejected this project, so tty won't accept it.",
};
const ORDER_STATUS: Record<OrderStatus, string> = { pending: "Pending", fulfilled: "Sent", cancelled: "Cancelled", rejected: "Rejected" };
const toasts = document.querySelector<HTMLElement>("[data-flash]");
const toastTemplate = document.querySelector<HTMLTemplateElement>("template[data-toast]");
const TOAST_MS = { ok: 5000, error: 9000 };
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    cache: "no-store",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => {
    throw new ApiError(0, "couldn't reach the server, check your connection");
  });
  if (res.status === 401) {
    track("login_started");
    location.href = loginHref(location.pathname);
    throw new ApiError(401, "log in first");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const message = typeof data?.error === "string" ? data.error : `request failed with status ${res.status}`;
    throw new ApiError(res.status, message, typeof data?.reason === "string" ? data.reason : "");
  }
  return data as T;
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: Child[]) {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
  el.append(...children.filter((child): child is Node | string => child !== null && child !== undefined && child !== false));
  return el;
}

function $<T extends HTMLElement = HTMLElement>(selector: string) {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`missing ${selector} on this page`);
  return el;
}

const fill = (selector: string, text: string) => ($(selector).textContent = text);
const round = (n: number) => Math.round(n * 100) / 100;
const hours = (n: number) => `${round(n)}h`;
const date = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const safeLink = (url: string, label: string) =>
  /^https?:\/\//i.test(url) ? h("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, label) : null;

function sentence(message: string) {
  const text = message.trim();
  if (!text) return "Something went wrong.";
  const capped = text[0].toUpperCase() + text.slice(1);
  return /[.?!]$/.test(capped) ? capped : `${capped}.`;
}

function dismiss(toast: HTMLElement) {
  if (!toast.isConnected || toast.hasAttribute("data-leaving")) return;
  if (reducedMotion.matches) return toast.remove();
  toast.setAttribute("data-leaving", "");
  window.setTimeout(() => toast.remove(), 160);
}

function flash(kind: "ok" | "error", ...content: (Node | string)[]) {
  const toast = toastTemplate?.content.firstElementChild?.cloneNode(true);
  if (!toasts || !(toast instanceof HTMLElement)) return;
  toast.dataset.kind = kind;
  toast.querySelector("p")!.replaceChildren(...content);
  toast.querySelector("button")!.addEventListener("click", () => dismiss(toast));
  let timer = 0;
  const schedule = () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => dismiss(toast), TOAST_MS[kind]);
  };
  toast.addEventListener("pointerenter", () => clearTimeout(timer));
  toast.addEventListener("pointerleave", schedule);
  toast.addEventListener("focusin", () => clearTimeout(timer));
  toast.addEventListener("focusout", schedule);
  toasts.replaceChildren(toast);
  schedule();
}

const errorText = (err: unknown) => sentence(err instanceof Error ? err.message : String(err));

function fail(err: unknown) {
  if (err instanceof ApiError && err.status === 401) return;
  flash("error", errorText(err));
}

async function busy(button: HTMLButtonElement, action: () => Promise<void>, onError: (err: unknown) => void = fail) {
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  try {
    await action();
  } catch (err) {
    onError(err);
  } finally {
    button.removeAttribute("aria-busy");
    button.disabled = false;
  }
}

function confirmable(button: HTMLButtonElement, confirmText: string | (() => string), action: () => Promise<void>, settled?: () => void) {
  const label = button.textContent ?? "";
  let timer = 0;
  const disarm = () => {
    clearTimeout(timer);
    button.removeAttribute("data-armed");
    button.textContent = label;
  };
  button.addEventListener("click", async () => {
    if (!button.hasAttribute("data-armed")) {
      button.setAttribute("data-armed", "");
      button.textContent = typeof confirmText === "function" ? confirmText() : confirmText;
      timer = window.setTimeout(disarm, 4000);
      return;
    }
    disarm();
    await busy(button, action);
    settled?.();
  });
  return disarm;
}

const IDENTITY_NOTICE = {
  missing: "tty is missing your Hack Club details, so you can't ship or order yet.",
  unverified: "Your Hack Club account isn't verified yet, so you can't ship or order.",
  stale: "Your Hack Club details need refreshing before you can ship or order.",
};

function showIdentityNotice(account: Account) {
  const reason = account.identityReason;
  if (!reason || account.user.dev) return;
  const login = h("a", { class: "btn primary", href: loginHref(location.pathname) }, "Log in again");
  const notice = h("p", { class: "notice relogin", role: "status" }, h("span", {}, IDENTITY_NOTICE[reason]), login);
  document.querySelector(".app")?.prepend(notice);
}

async function mePage() {
  const logout = $<HTMLButtonElement>("[data-logout]");
  const loading = $("[data-loading]");
  logout.addEventListener("click", () =>
    busy(logout, async () => {
      await api("/api/auth/logout", "POST");
      location.href = "/";
    }),
  );
  void loadRate().then((current) => {
    if (current) fill("[data-rate]", String(current.rate));
  });

  async function run() {
    const account = await api<Account>("/api/account");
    showIdentityNotice(account);
    const name = account.user.name.trim();
    const { approved, spent, available } = account.balance;
    const adjustments = account.adjustments ?? [];
    fill("[data-name]", name);
    for (const avatar of document.querySelectorAll("[data-avatar]")) showAvatar(avatar, name);
    const via = account.user.dev ? "Signed in with DEV_USER, local only." : "Signed in with Hack Club.";
    fill("[data-joined]", account.joinedAt ? `Joined tty on ${date(account.joinedAt)}. ${via}` : via);
    fill("[data-approved]", formatShells(approved));
    const adjusted = account.balance.adjustments ?? 0;
    $("[data-adjustments-row]").hidden = adjustments.length === 0;
    fill("[data-adjustments-total]", adjusted < 0 ? `−${formatShells(-adjusted)}` : formatShells(adjusted));
    const adjustmentList = $("[data-adjustment-list]");
    adjustmentList.replaceChildren(
      ...adjustments.map((a) =>
        h(
          "li",
          { class: "order adjustment" },
          h("span", { class: "reason" }, a.reason),
          h("span", { class: "when" }, date(a.createdAt)),
          h("span", { class: "hours" }, `${a.amount > 0 ? "+" : "−"}${formatShells(Math.abs(a.amount))}`),
        ),
      ),
    );
    adjustmentList.hidden = adjustments.length === 0;
    fill("[data-spent]", spent > 0 ? `−${formatShells(spent)}` : formatShells(spent));
    fill("[data-available]", formatShells(available));
    fill("[data-projects]", account.projects ? `${account.projects} tracked, ${account.approvedProjects} approved` : "None yet");
    fill("[data-orders]", account.orders ? plural(account.orders, "order") : "None yet");
    fill("[data-referrals]", account.referrals ? `${account.activeReferrals ?? 0} active, ${account.passiveReferrals ?? account.referrals - (account.activeReferrals ?? 0)} passive` : "None yet");
  }

  function showLoadError(err: unknown) {
    if (err instanceof ApiError && err.status === 401) return;
    loading.setAttribute("role", "alert");
    const retry = h("button", { class: "btn primary", type: "button" }, "Try again");
    retry.addEventListener("click", () => {
      loading.setAttribute("role", "status");
      loading.replaceChildren("Loading your account...");
      void run().then(
        () => (loading.hidden = true),
        showLoadError,
      );
    });
    loading.replaceChildren(h("span", {}, `${errorText(err)} `), retry);
  }

  await run().then(
    () => (loading.hidden = true),
    showLoadError,
  );
}

const MAX_HACKATIME_PROJECTS = 10;
const HACKATIME_URL = "https://hackatime.hackclub.com";
const DRAFT_KEY = "tty:project-draft";
const EDITABLE: ProjectStatus[] = ["building", "changes"];
const HACKATIME_RESULT: Record<string, ["ok" | "error", string]> = {
  connected: ["ok", "Connected your Hackatime account."],
  rewarded: ["ok", "Connected your Hackatime account. You got 2 free shells!"],
  next: ["ok", "Connected your Hackatime account. Now add a project to get 2 free shells."],
  denied: ["error", "Hackatime wasn't connected because the request was declined."],
  mismatch: ["error", "That Hackatime account uses a different Slack account. Log in to Hackatime with the Slack account you use for tty, then connect again."],
  no_slack: ["error", "Your Hackatime account isn't linked to Slack. Log out of Hackatime, log in again with Hack Club, then connect again."],
  taken: ["error", "That Hackatime account is already connected to another tty account. Ask in #tty if that looks wrong."],
  expired: ["error", "The Hackatime connection timed out. Try connecting again."],
  failed: ["error", "Couldn't connect Hackatime. Try again in a minute."],
  unavailable: ["error", "Hackatime connections aren't set up on this server."],
};
type ProjectDraft = { id: string; name: string; description: string; codeUrl: string; demoUrl: string; screenshotUrl: string; hackatimeProjects: string[]; usedAi: string; aiUsage: string; showInGallery: boolean; challengeSlug: string };

function takeDraft(): ProjectDraft | null {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    sessionStorage.removeItem(DRAFT_KEY);
    const draft = raw ? JSON.parse(raw) : null;
    if (!draft || typeof draft !== "object") return null;
    const text = (value: unknown) => (typeof value === "string" ? value : "");
    const names = Array.isArray(draft.hackatimeProjects) ? draft.hackatimeProjects.filter((name: unknown): name is string => typeof name === "string") : [];
    return {
      id: text(draft.id),
      name: text(draft.name),
      description: text(draft.description),
      codeUrl: text(draft.codeUrl),
      demoUrl: text(draft.demoUrl),
      screenshotUrl: text(draft.screenshotUrl),
      hackatimeProjects: names.slice(0, MAX_HACKATIME_PROJECTS),
      usedAi: text(draft.usedAi),
      aiUsage: text(draft.aiUsage),
      showInGallery: draft.showInGallery !== false,
      challengeSlug: text(draft.challengeSlug),
    };
  } catch {
    return null;
  }
}

function keepDraft(draft: ProjectDraft) {
  try {
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {}
}
const PICKER_NOTE: Record<PickerState, string> = {
  loading: "",
  ok: "No Hackatime projects yet.",
  not_connected: "Connect Hackatime to pick from your projects.",
  not_configured: "Type a project name and press Enter.",
  unavailable: "Couldn't load your Hackatime projects.",
};

function duration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const h = Math.floor(minutes / 60);
  return h ? `${h}h ${minutes % 60}m` : `${minutes}m`;
}

function hackatimePicker(onConnect: () => void) {
  const root = $("[data-picker]");
  const box = $("[data-picker-box]");
  const chips = $("[data-chips]");
  const input = $<HTMLInputElement>("[data-picker-input]");
  const toggleButton = $("[data-picker-toggle]");
  const pop = $("[data-picker-pop]");
  const head = $("[data-picker-head]");
  const list = $("[data-picker-options]");
  const status = $("[data-picker-status]");
  const chipTemplate = $<HTMLTemplateElement>("template[data-chip]");
  const note = h("p", { class: "picker-note" });
  pop.append(note);

  let selected: string[] = [];
  let saved: string[] = [];
  let projects: HackatimeProject[] = [];
  let since: string | null = null;
  let state: PickerState = "loading";
  let options: PickerOption[] = [];
  let active = -1;
  let navigated = false;
  let expanded = false;
  let request = 0;

  const hackatimeLink = (label: string, path = "") => h("a", { href: `${HACKATIME_URL}${path}`, target: "_blank", rel: "noopener noreferrer" }, label);
  const retryButton = () => {
    const retry = h("button", { type: "button" }, "try again");
    retry.addEventListener("click", () => void load());
    return retry;
  };
  const full = () => selected.length >= MAX_HACKATIME_PROJECTS;
  const manual = () => state === "not_configured";
  const connectButton = () => {
    const connect = h("button", { class: "btn primary", type: "button" }, "Connect Hackatime");
    connect.addEventListener("click", onConnect);
    return connect;
  };

  function renderStatus(err?: unknown) {
    const message: Child[] =
      state === "ok" && projects.length === 0
        ? ["No Hackatime projects yet. Install Hackatime from ", hackatimeLink("hackatime.hackclub.com"), " and code for a bit, and they'll show up here."]
        : state === "not_connected"
          ? ["Connect your Hackatime account so tty can list your projects and count their hours. You need it before you can ship."]
          : state === "not_configured"
            ? ["Hackatime isn't connected on this server, so type your project names the way they appear in Hackatime."]
            : state === "unavailable"
              ? [`Couldn't load your Hackatime projects, ${err instanceof Error ? err.message : "something went wrong"}. You can `, retryButton(), "."]
              : [];
    status.replaceChildren(...(message.length ? [h("p", {}, ...message)] : []), ...(state === "not_connected" ? [connectButton()] : []));
    status.hidden = message.length === 0;
  }

  function renderPlaceholder() {
    input.placeholder = full()
      ? ""
      : selected.length
        ? "Add another"
        : manual()
          ? "Type a project name and press Enter"
          : state === "not_connected"
            ? "Connect Hackatime first"
            : "Search your Hackatime projects";
  }

  function renderChips() {
    chips.replaceChildren(
      ...selected.map((name) => {
        const chip = chipTemplate.content.firstElementChild!.cloneNode(true) as HTMLElement;
        chip.querySelector("span")!.textContent = name;
        chip.title = name;
        const remove = chip.querySelector("button")!;
        remove.setAttribute("aria-label", `Remove ${name}`);
        remove.addEventListener("click", (event) => {
          event.stopPropagation();
          unselect(name);
          input.focus();
        });
        return chip;
      }),
    );
    renderPlaceholder();
  }

  function computeOptions(): PickerOption[] {
    const query = input.value.trim();
    const needle = query.toLowerCase();
    const matches = (name: string) => !needle || name.toLowerCase().includes(needle);
    const known = new Set(projects.map((project) => project.name));
    const extra = [...new Set([...saved, ...selected])].filter((name) => !known.has(name));
    const found: PickerOption[] = [
      ...extra.filter(matches).map((name): PickerOption => ({ name, seconds: null, kind: "saved" })),
      ...projects.filter((project) => matches(project.name)).map((project): PickerOption => ({ name: project.name, seconds: project.seconds, kind: "project" })),
    ];
    if (manual() && query && !extra.includes(query)) found.push({ name: query, seconds: null, kind: "add" });
    return found;
  }

  function optionRow(option: PickerOption, index: number) {
    const isSelected = selected.includes(option.name);
    const meta =
      option.kind === "project" ? duration(option.seconds ?? 0) : state === "ok" ? "not in your Hackatime" : option.kind === "saved" ? "saved" : "";
    const row = h(
      "li",
      { id: `hackatime-option-${index}`, class: "option", role: "option", "aria-selected": String(isSelected) },
      h("span", { class: "box", "aria-hidden": "true" }),
      h("span", { class: "name" }, option.kind === "add" ? `Add “${option.name}”` : option.name),
      meta && h("span", { class: "time" }, meta),
    );
    if (option.kind !== "project") row.dataset.kind = option.kind;
    if (full() && !isSelected) row.setAttribute("aria-disabled", "true");
    row.addEventListener("pointermove", () => {
      if (active !== index) setActive(index, false);
    });
    row.addEventListener("click", () => {
      setActive(index, false);
      choose(index);
    });
    return row;
  }

  function renderOptions() {
    const keep = options[active]?.name;
    options = computeOptions();
    list.replaceChildren(...options.map(optionRow));
    const query = input.value.trim();
    head.textContent =
      state === "loading"
        ? "Loading your Hackatime projects..."
        : full()
          ? `That's ${MAX_HACKATIME_PROJECTS}, the most one app can link. Remove one to pick another.`
          : state === "ok" && projects.length
            ? since
              ? `Time tracked since ${date(`${since}T00:00:00`)}`
              : "All time tracked in Hackatime"
            : "";
    head.hidden = !head.textContent;
    note.textContent = options.length
      ? ""
      : state === "ok" && projects.length && query
        ? `No projects match “${query}”.`
        : PICKER_NOTE[state];
    note.hidden = !note.textContent;
    list.hidden = !options.length;
    const kept = keep ? options.findIndex((option) => option.name === keep) : -1;
    setActive(kept >= 0 ? kept : -1, false);
  }

  function setActive(index: number, scroll = true) {
    active = index;
    [...list.children].forEach((row, i) => row.toggleAttribute("data-active", i === index));
    const row = list.children[index] as HTMLElement | undefined;
    if (!row) return input.removeAttribute("aria-activedescendant");
    input.setAttribute("aria-activedescendant", row.id);
    if (!scroll) return;
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
  }

  function move(step: number) {
    if (!options.length) return;
    let index = active;
    for (let tries = 0; tries < options.length; tries++) {
      index = index < 0 ? (step > 0 ? 0 : options.length - 1) : (index + step + options.length) % options.length;
      if (list.children[index]?.getAttribute("aria-disabled") !== "true") return setActive(index);
    }
  }

  function place() {
    root.removeAttribute("data-up");
    const rect = box.getBoundingClientRect();
    const viewport = window.visualViewport?.height ?? window.innerHeight;
    const below = viewport - rect.bottom;
    if (below < pop.offsetHeight + 12 && rect.top > below) root.setAttribute("data-up", "");
  }

  function open() {
    if (expanded) return;
    expanded = true;
    pop.hidden = false;
    root.setAttribute("data-open", "");
    input.setAttribute("aria-expanded", "true");
    renderOptions();
    place();
  }

  function close() {
    if (!expanded) return;
    expanded = false;
    pop.hidden = true;
    root.removeAttribute("data-open");
    root.removeAttribute("data-up");
    input.setAttribute("aria-expanded", "false");
    navigated = false;
    setActive(-1, false);
  }

  function unselect(name: string) {
    selected = selected.filter((item) => item !== name);
    renderChips();
    if (expanded) renderOptions();
  }

  function choose(index: number) {
    const option = options[index];
    if (!option || list.children[index]?.getAttribute("aria-disabled") === "true") return;
    if (selected.includes(option.name)) return unselect(option.name);
    if (full()) return;
    selected = [...selected, option.name];
    if (input.value.trim()) input.value = "";
    renderChips();
    renderOptions();
    const again = options.findIndex((item) => item.name === option.name);
    setActive(again, false);
  }

  function setState(next: PickerState, err?: unknown) {
    state = next;
    renderStatus(err);
    renderPlaceholder();
    if (expanded) renderOptions();
  }

  async function load() {
    const id = ++request;
    projects = [];
    since = null;
    setState("loading");
    try {
      const result = await api<HackatimeList>("/api/hackatime/projects");
      if (id !== request) return;
      projects = Array.isArray(result.projects) ? result.projects : [];
      since = result.since ?? null;
      setState("ok");
    } catch (err) {
      if (id !== request || (err instanceof ApiError && err.status === 401)) return;
      const reason = err instanceof ApiError ? err.reason : "";
      setState(reason === "not_connected" || reason === "not_configured" ? reason : "unavailable", err);
    }
  }

  input.addEventListener("input", () => {
    navigated = false;
    open();
    renderOptions();
    if (!input.value.trim()) return setActive(-1, false);
    const fresh = full() ? -1 : options.findIndex((option) => !selected.includes(option.name));
    setActive(fresh >= 0 ? fresh : options.length ? 0 : -1);
  });

  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp":
        event.preventDefault();
        navigated = true;
        open();
        move(event.key === "ArrowDown" ? 1 : -1);
        break;
      case "Enter":
        if (!expanded && !input.value.trim()) return;
        event.preventDefault();
        if (!expanded) open();
        if (active >= 0) choose(active);
        else if (input.value.trim()) move(1);
        break;
      case " ":
        if (expanded && navigated && active >= 0) {
          event.preventDefault();
          choose(active);
        }
        break;
      case "Escape":
        if (expanded) {
          event.preventDefault();
          event.stopPropagation();
          close();
        } else if (input.value) {
          event.preventDefault();
          input.value = "";
        }
        break;
      case "Backspace":
        if (!input.value && selected.length) {
          event.preventDefault();
          unselect(selected[selected.length - 1]);
        }
        break;
      case "Tab":
        close();
        break;
    }
  });

  box.addEventListener("click", (event) => {
    if ((event.target as Element).closest(".chip button")) return;
    const fromToggle = toggleButton.contains(event.target as Node);
    input.focus();
    if (fromToggle && expanded) close();
    else open();
  });
  pop.addEventListener("pointerdown", (event) => event.preventDefault());
  toggleButton.addEventListener("pointerdown", (event) => event.preventDefault());
  root.addEventListener("focusout", (event) => {
    if (!root.contains(event.relatedTarget as Node | null)) close();
  });

  return {
    reset(names: string[], keep: string[] = names) {
      request++;
      selected = [...names];
      saved = [...new Set([...keep, ...names])];
      input.value = "";
      close();
      renderChips();
    },
    load,
    names: () => [...selected],
    value() {
      const pending = input.value.trim();
      const known = manual() || projects.some((project) => project.name === pending);
      if (pending && known && !selected.includes(pending) && !full()) {
        selected = [...selected, pending];
        input.value = "";
        renderChips();
      }
      return [...selected];
    },
  };
}

async function projectsPage() {
  void api<Account>("/api/account").then(showIdentityNotice, () => {});
  const list = $("[data-list]");
  const empty = $("[data-empty]");
  const editor = $<HTMLFormElement>("form[data-editor]");
  const editorTitle = $("[data-editor-title]");
  const newButton = $<HTMLButtonElement>("[data-new]");
  const save = $<HTMLButtonElement>("[data-save]");
  const formError = $("[data-form-error]");
  const field = (name: string) => editor.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement;
  const showInGallery = () => editor.elements.namedItem("showInGallery") as HTMLInputElement;
  const aiUsageField = $("[data-ai-usage]");
  const aiChoice = () => (editor.elements.namedItem("usedAi") as RadioNodeList).value;
  const syncAi = () => {
    const yes = aiChoice() === "yes";
    aiUsageField.hidden = !yes;
    field("aiUsage").required = yes;
  };
  const picker = hackatimePicker(connectHackatime);
  let projects: Project[] = [];
  let challenges: Challenge[] = [];
  let hackatimeRequired = false;
  let editing: Project | null = null;
  const challengeField = $("[data-challenge-field]");
  const challengeSelect = field("challengeSlug") as unknown as HTMLSelectElement;
  const challengeBanner = $("[data-challenge-banner]");
  const queueBusy = $("[data-queue-busy]");
  const earnsPerHour = (c: Challenge) => challengeEarns(c);
  const challengeTitle = (slug: string) => challenges.find((c) => c.slug === slug)?.title ?? slug;
  const syncChallenges = (kept: string | null | undefined) => {
    const keptOption = kept && !challenges.some((c) => c.slug === kept) ? [h("option", { value: kept }, `${kept} (ended)`)] : [];
    challengeSelect.replaceChildren(
      h("option", { value: "" }, "No challenge"),
      ...keptOption,
      ...challenges.map((c) => h("option", { value: c.slug }, `${c.title}, ${earnsPerHour(c) === null ? "bonus shells" : `${shellCount(earnsPerHour(c)!)} per hour`} until ${date(c.endsAt)}`)),
    );
    challengeField.hidden = !challenges.length && !keptOption.length;
  };

  function draftFromForm(): ProjectDraft {
    return {
      id: editing?.id ?? "new",
      name: field("name").value,
      description: field("description").value,
      codeUrl: field("codeUrl").value,
      demoUrl: field("demoUrl").value,
      screenshotUrl: field("screenshotUrl").value,
      hackatimeProjects: picker.names(),
      usedAi: aiChoice(),
      aiUsage: field("aiUsage").value,
      showInGallery: showInGallery().checked,
      challengeSlug: challengeSelect.value,
    };
  }

  function draftFromProject(project: Project): ProjectDraft {
    return {
      id: project.id,
      name: project.name,
      description: project.description,
      codeUrl: project.codeUrl,
      demoUrl: project.demoUrl,
      screenshotUrl: project.screenshotUrl ?? "",
      hackatimeProjects: project.hackatimeProjects,
      usedAi: project.usedAi === true ? "yes" : project.usedAi === false ? "no" : "",
      aiUsage: project.aiUsage ?? "",
      showInGallery: project.showInGallery !== false,
      challengeSlug: project.challengeSlug ?? "",
    };
  }

  function connectHackatime() {
    keepDraft(draftFromForm());
    location.href = `/api/hackatime/connect?next=${encodeURIComponent(`/me/projects?edit=${editing?.id ?? "new"}`)}`;
  }

  const render = () => {
    list.replaceChildren(...projects.map(row));
    list.hidden = !projects.length;
    empty.hidden = projects.length > 0;
  };

  const showNotices = (queue: { busy: boolean } | null) => {
    queueBusy.textContent = BUSY_LINE;
    queueBusy.hidden = !(queue?.busy && projects.some((p) => p.status === "submitted"));
    const first = challenges[0];
    challengeBanner.textContent = first ? `${challengeLine(first)} Pick it when you edit a project.` : "";
    challengeBanner.hidden = !first;
  };

  const challengeCardLine = (name: string, project: Project, active: Challenge | undefined) => {
    const base = typeof project.shellRate === "number" ? project.shellRate : active?.baseRate;
    const per = typeof base === "number" ? shellsPerHour(base, project.challengeMultiplier!) : null;
    return per === null ? `Challenge ${name}: the hours you tracked during the challenge earn extra shells, credited when it is approved.` : `Challenge ${name}: the hours you tracked during the challenge earn ${shellCount(per)} each instead of ${base}, credited when it is approved.`;
  };

  const put = (project: Project) => {
    projects = projects.some((p) => p.id === project.id) ? projects.map((p) => (p.id === project.id ? project : p)) : [project, ...projects];
    render();
  };

  const reload = async () => {
    const data = await api<{ projects: Project[]; queue?: { busy: boolean } | null; challenges?: Challenge[]; hackatimeRequired?: boolean }>("/api/projects");
    projects = data.projects;
    challenges = data.challenges ?? [];
    hackatimeRequired = data.hackatimeRequired === true;
    render();
    showNotices(data.queue ?? null);
  };

  const resyncOnConflict = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (err) {
      if (err instanceof ApiError && [0, 404, 409].includes(err.status)) await reload().catch(() => {});
      throw err;
    }
  };

  const ship = async (project: Project) => {
    const { project: updated, challenge } = await api<{ project: Project; challenge?: { slug: string; applied: boolean } | null }>(`/api/projects/status?id=${encodeURIComponent(project.id)}`, "POST", { status: "submitted" });
    if (editing?.id === project.id) close();
    put(updated);
    void reload().catch(() => {});
    if (challenge && !challenge.applied) flash("error", `${challengeTitle(challenge.slug)} had already ended when you shipped, so its bonus doesn't apply to this project.`);
    return updated;
  };

  function open(project: Project | null, draft: ProjectDraft | null = null) {
    editing = project;
    editor.reset();
    const source = draft ?? (project && draftFromProject(project));
    picker.reset(source?.hackatimeProjects ?? [], project?.hackatimeProjects ?? []);
    void picker.load();
    formError.hidden = true;
    editorTitle.textContent = project ? `Edit ${project.name}` : "New project";
    if (source) {
      field("name").value = source.name;
      field("description").value = source.description;
      field("codeUrl").value = source.codeUrl;
      field("demoUrl").value = source.demoUrl;
      field("screenshotUrl").value = source.screenshotUrl;
      field("aiUsage").value = source.aiUsage;
      if (source.usedAi === "yes" || source.usedAi === "no") (editor.elements.namedItem("usedAi") as RadioNodeList).value = source.usedAi;
    }
    showInGallery().checked = source?.showInGallery ?? true;
    syncChallenges(source?.challengeSlug || project?.challengeSlug);
    challengeSelect.value = source?.challengeSlug ?? "";
    syncAi();
    editor.hidden = false;
    newButton.hidden = true;
    field("name").focus();
    editor.scrollIntoView({ block: "nearest" });
  }

  function close() {
    editing = null;
    editor.reset();
    syncAi();
    picker.reset([]);
    formError.hidden = true;
    editor.hidden = true;
    newButton.hidden = false;
  }

  function button(label: string, className: string) {
    return h("button", { class: className, type: "button" }, label);
  }

  function row(project: Project) {
    const label = project.status === "approved" ? `${PROJECT_STATUS.approved}, ${formatShells(project.approvedShells ?? 0)}` : project.isUpdate && project.status === "submitted" ? "Update in review" : PROJECT_STATUS[project.status] ?? project.status;
    const info = h(
      "div",
      {},
      h("div", { class: "title-row" }, h("h3", {}, project.name), h("span", { class: "status", "data-status": project.status }, label)),
      project.description ? h("p", { class: "desc" }, project.description) : null,
      h(
        "p",
        { class: "meta" },
        safeLink(project.codeUrl, "Code"),
        safeLink(project.demoUrl, "Demo"),
        safeLink(project.screenshotUrl ?? "", "Screenshot"),
        project.hackatimeProjects.length > 0 && h("span", {}, `Hackatime: ${project.hackatimeProjects.join(", ")}`),
        project.usedAi === false && h("span", {}, "No AI used"),
        project.showInGallery === false && h("span", {}, "Hidden from the gallery"),
        h("span", {}, `Updated ${date(project.updatedAt)}`),
      ),
      project.usedAi === true && h("p", { class: "ai-line" }, h("strong", {}, "AI use: "), project.aiUsage || "yes"),
    );
    const note = project.makerNote?.trim();
    if (note) info.append(h("div", { class: "review-note", "data-status": project.status }, h("p", { class: "review-label" }, "Note from your reviewer"), h("p", {}, note)));
    if (project.isUpdate && project.updateNote) {
      info.append(h("p", { class: "review-line" }, `Update in review (${formatShells(project.baselineShells ?? 0)} already earned stay in your balance): ${project.updateNote}`));
    }
    if (typeof project.shellRate === "number" && project.status !== "rejected") {
      info.append(h("p", { class: "review-line" }, `${project.status === "approved" ? "Earned" : "Earns"} ${project.shellRate} shells per approved hour, locked in when you shipped.`));
    }
    const line = REVIEW_LINE[project.status];
    if (line) info.append(h("p", { class: "review-line" }, line));
    if (project.status === "submitted" && project.queue) {
      const stageLabel = project.queue.thesis?.phase ?? project.queue.thesis?.stage;
      const { position, waitMinutes } = project.queue;
      if (position !== null && waitMinutes !== null) info.append(h("p", { class: "queue-line" }, `Number ${position} in the ${project.queue.stage === "t1" ? "first" : "second"} review queue, estimated wait ${formatWait(waitMinutes)}.`));
      if (project.queue.thesis?.sendState === "failed") info.append(h("p", { class: "queue-line" }, "Not sent to review yet, staff have been notified."));
      else if (project.queue.thesis?.sendState === "waiting") info.append(h("p", { class: "queue-line" }, "Sending to review, will retry automatically."));
      else if (stageLabel) info.append(h("p", { class: "queue-line" }, `Review status: ${stageLabel}.`));
    }
    if (project.challengeSlug) {
      const name = challengeTitle(project.challengeSlug);
      const applied = typeof project.challengeMultiplier === "number";
      const active = challenges.find((c) => c.slug === project.challengeSlug);
      const text = applied
        ? challengeCardLine(name, project, active)
        : project.status === "building" || project.status === "changes"
          ? active
            ? `Entered in ${name}. It only counts if you ship before ${date(active.endsAt)}.`
            : `Entered in ${name}, which has ended, so shipping it won't earn the bonus.`
          : project.isUpdate || (project.updates ?? 0) > 0
            ? `Entered in ${name}. The bonus applies to the first approval only.`
            : `Entered in ${name}, but it shipped after the deadline, so no bonus applies.`;
      info.append(h("p", { class: "challenge-line" }, text));
    }
    if (EDITABLE.includes(project.status) && typeof project.usedAi !== "boolean") info.append(h("p", { class: "review-line" }, "Edit it to say whether you used AI before you ship it."));
    if (EDITABLE.includes(project.status) && !project.screenshotUrl) info.append(h("p", { class: "review-line" }, "Edit it to add a screenshot before you ship it."));
    if (EDITABLE.includes(project.status) && hackatimeRequired && !project.hackatimeProjects.length) info.append(h("p", { class: "review-line" }, "Edit it to pick the Hackatime project you tracked it in before you ship it."));
    if (EDITABLE.includes(project.status) && !project.demoUrl) info.append(h("p", { class: "review-line" }, "Edit it to add a playable link before you ship it: a release page, install instructions or a web demo."));

    const actions = h("div", { class: "actions" });
    if (EDITABLE.includes(project.status)) {
      const shipButton = button(project.status === "changes" ? "Ship again" : "Ship for review", "btn primary");
      confirmable(shipButton, "Confirm ship", () =>
        resyncOnConflict(async () => {
          const updated = await ship(project);
          flash("ok", `Shipped ${updated.name}. It's locked until a reviewer responds.`);
        }),
      );
      const edit = button("Edit", "btn quiet");
      edit.addEventListener("click", () => open(project));
      const remove = button("Delete", "btn quiet danger");
      confirmable(remove, "Confirm delete", () =>
        resyncOnConflict(async () => {
          await api(`/api/projects?id=${encodeURIComponent(project.id)}`, "DELETE");
          projects = projects.filter((p) => p.id !== project.id);
          if (editing?.id === project.id) close();
          render();
          flash("ok", `Deleted ${project.name}.`);
        }),
      );
      actions.append(shipButton, edit);
      if (!project.isUpdate) actions.append(remove);
    }
    let updateForm: HTMLFormElement | null = null;
    if (project.status === "approved" && !project.isUpdate) {
      const updateButton = button("Ship an update", "btn quiet");
      const note = h("textarea", { name: "note", rows: "3", maxlength: "500", required: "", placeholder: "Added a multiplayer mode and three new levels" });
      const error = h("p", { class: "form-error", role: "alert", hidden: "" });
      const send = h("button", { class: "btn primary", type: "submit" }, "Ship update");
      const cancel = button("Cancel", "btn quiet");
      updateForm = h(
        "form",
        { class: "update-form", hidden: "" },
        h("label", { class: "field wide" }, "What changed", h("small", {}, "Say what you added since this was approved. Only hours tracked since then count, and you need at least 2."), note),
        error,
        h("div", { class: "actions" }, send, cancel),
      );
      updateButton.addEventListener("click", () => {
        updateForm!.hidden = false;
        updateButton.hidden = true;
        note.focus();
      });
      cancel.addEventListener("click", () => {
        updateForm!.hidden = true;
        updateButton.hidden = false;
      });
      updateForm.addEventListener("submit", (event) => {
        event.preventDefault();
        error.hidden = true;
        void busy(
          send,
          async () => {
            const { project: updated } = await api<{ project: Project }>(`/api/projects/update?id=${encodeURIComponent(project.id)}`, "POST", { note: note.value.trim() });
            put(updated);
            flash("ok", `Shipped an update to ${updated.name}. It's locked until a reviewer responds.`);
          },
          (err) => {
            if (err instanceof ApiError && err.status === 401) return;
            error.textContent = err instanceof Error ? err.message : "something went wrong";
            error.hidden = false;
          },
        );
      });
      actions.append(updateButton);
    }
    const shown = project.showInGallery !== false;
    const galleryButton = button(shown ? "Hide from gallery" : "Show in gallery", "btn quiet");
    galleryButton.addEventListener("click", () =>
      busy(galleryButton, () =>
        resyncOnConflict(async () => {
          const { project: updated } = await api<{ project: Project }>(`/api/projects/gallery?id=${encodeURIComponent(project.id)}`, "POST", { show: !shown });
          if (editing?.id === project.id) showInGallery().checked = updated.showInGallery !== false;
          put({ ...updated, queue: project.queue });
          flash("ok", shown ? `${updated.name} is hidden from the public gallery.` : updated.status === "approved" ? `${updated.name} is shown in the public gallery.` : `${updated.name} will be shown in the public gallery once it is approved.`);
        }),
      ),
    );
    actions.append(galleryButton);

    return h("li", { class: "project", "data-status": project.status }, info, actions.childElementCount > 0 && actions, updateForm);
  }

  newButton.addEventListener("click", () => open(null));
  $("[data-cancel]").addEventListener("click", close);
  editor.addEventListener("change", (event) => {
    if ((event.target as HTMLInputElement).name === "usedAi") syncAi();
  });
  editor.addEventListener("submit", (event) => {
    event.preventDefault();
    const value = (name: string) => field(name).value.trim();
    const body = {
      name: value("name"),
      description: value("description"),
      codeUrl: value("codeUrl"),
      demoUrl: value("demoUrl"),
      screenshotUrl: value("screenshotUrl"),
      hackatimeProjects: picker.value(),
      usedAi: aiChoice() === "yes",
      aiUsage: aiChoice() === "yes" ? value("aiUsage") : "",
      showInGallery: showInGallery().checked,
      challengeSlug: challengeSelect.value,
    };
    formError.hidden = true;
    void busy(
      save,
      () =>
        resyncOnConflict(async () => {
          const { project, starterShells } = editing
            ? await api<{ project: Project; starterShells?: number }>(`/api/projects?id=${encodeURIComponent(editing.id)}`, "PUT", body)
            : await api<{ project: Project; starterShells?: number }>("/api/projects", "POST", body);
          put(project);
          close();
          flash("ok", starterShells ? `Saved ${project.name}. You got ${formatShells(starterShells)} for getting started!` : `Saved ${project.name}.`);
        }),
      (err) => {
        if (err instanceof ApiError && err.status === 401) return;
        formError.textContent = errorText(err);
        formError.hidden = false;
      },
    );
  });

  const loading = $("[data-loading]");
  let loaded = false;

  function showLoadError(err: unknown) {
    if (err instanceof ApiError && err.status === 401) return;
    loading.setAttribute("role", "alert");
    const retry = h("button", { class: "btn primary", type: "button" }, "Try again");
    retry.addEventListener("click", () => {
      loading.setAttribute("role", "status");
      loading.replaceChildren("Loading your projects...");
      void reload().then(
        () => {
          loading.hidden = true;
          loaded = true;
        },
        showLoadError,
      );
    });
    loading.replaceChildren(h("span", {}, `${errorText(err)} `), retry);
  }

  await reload().then(
    () => {
      loading.hidden = true;
      loaded = true;
    },
    showLoadError,
  );

  const params = new URLSearchParams(location.search);
  const result = params.get("hackatime");
  const target = params.get("edit");
  if (result || target) history.replaceState(null, "", location.pathname);
  if (loaded && target) {
    const draft = takeDraft();
    const project = target === "new" ? null : projects.find((p) => p.id === target);
    if (project === null || (project && EDITABLE.includes(project.status))) open(project, draft?.id === target ? draft : null);
  }
  const message = result ? HACKATIME_RESULT[result] : undefined;
  if (message) flash(...message);
}

async function referPage() {
  const input = $<HTMLInputElement>("input[data-link]");
  const copy = $<HTMLButtonElement>("[data-copy]");
  const people = $("[data-people]");
  const empty = $("[data-empty]");
  const copyLabel = copy.textContent ?? "";
  let reset = 0;

  const selectAll = () => input.select();
  input.addEventListener("focus", selectAll);
  input.addEventListener("click", selectAll);
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(input.value);
      track("referral_link_copied");
      copy.textContent = "Copied";
      clearTimeout(reset);
      reset = window.setTimeout(() => (copy.textContent = copyLabel), 1800);
    } catch {
      input.focus();
      input.select();
      flash("error", "Couldn't copy the link. It's selected, so copy it manually.");
    }
  });

  const { link, activeHours, referrals, counts, rewards, earned } = await api<Referrals>("/api/refer");
  input.value = link;
  copy.disabled = false;
  if (typeof activeHours === "number") fill("[data-active-hours]", hours(activeHours));
  fill("[data-count]", referrals.length ? `${counts.active} active, ${counts.passive} passive` : "");
  const rewardLines = [
    rewards.active ? `${formatShells(rewards.active)} for each friend who reaches ${hours(activeHours ?? 2)} of approved projects` : "",
    rewards.passive ? `${formatShells(rewards.passive)} for each friend who signs up through your link with a verified Hack Club identity` : "",
  ].filter(Boolean);
  const rewardNote = $("[data-rewards]");
  rewardNote.hidden = !rewardLines.length;
  rewardNote.textContent = rewardLines.length ? `You get ${rewardLines.join(" and ")}.${earned > 0 ? ` Earned so far: ${formatShells(earned)}.` : ""}` : "";
  const ordered = [...referrals.filter((r) => r.active), ...referrals.filter((r) => !r.active)];
  people.replaceChildren(
    ...ordered.map((r) =>
      h(
        "li",
        {},
        h("span", { class: "who" }, r.name),
        h("span", { class: "status", "data-status": r.active ? "active" : "passive" }, r.active ? "Active" : "Passive"),
        h("span", { class: "when" }, date(r.at)),
      ),
    ),
  );
  people.hidden = !referrals.length;
  empty.hidden = referrals.length > 0;
}

async function shopPage() {
  void api<Account>("/api/account").then(showIdentityNotice, () => {});
  const balanceValue = $("[data-balance]");
  const ordersList = $("ul[data-orders]");
  const empty = $("[data-empty]");
  const zeroNotice = $("[data-zero]");
  const regionNotice = $("[data-region]");
  const grid = $("ul[data-prizes]");
  type Tile = {
    prize: Prize;
    price: HTMLElement | null;
    qty: HTMLSelectElement | null;
    button: HTMLButtonElement | null;
    blocked: string;
  };
  let tiles: Tile[] = [];
  let prizes = new Map<string, Prize>();
  let orders: Order[] = [];
  let available = 0;
  let orderingPhysical = false;
  let region: string | null = null;
  let rate: RateInfo = { rate: 5, baseRate: 5 };

  const quantityLabel = (prize: Prize, q: number) => {
    if (prize.per === "month") return plural(q, "month");
    return prize.per ? `$${Number(prize.per.slice(1)) * q}` : String(q);
  };
  const unitShells = (tile: Tile) => tile.prize.shells ?? 0;
  const quantity = (tile: Tile) => Number(tile.qty?.value ?? 1);
  const cost = (tile: Tile) => round(unitShells(tile) * quantity(tile));
  const remaining = (prize: Prize) => (prize.personLimit === null ? prize.maxQuantity : Math.max(0, Math.min(prize.maxQuantity, prize.personLimit - (prize.ordered ?? 0))));

  function refreshTile(tile: Tile) {
    if (!tile.button) return;
    const short = round(cost(tile) - available);
    tile.button.disabled = Boolean(tile.blocked) || short > 0 || tile.button.hasAttribute("aria-busy");
    if (tile.blocked) tile.button.title = tile.blocked;
    else if (short > 0) tile.button.title = `You need ${formatShells(short)} more`;
    else tile.button.removeAttribute("title");
  }

  function setBalance(balance: Balance) {
    available = balance.available;
    balanceValue.textContent = formatShells(available);
    tiles.forEach(refreshTile);
  }

  function priceLabel(tile: Tile) {
    return `${formatShells(unitShells(tile))}${perLabel(tile.prize.per)}`;
  }

  function showPrices() {
    for (const tile of tiles) {
      if (!tile.price) continue;
      tile.price.textContent = priceLabel(tile);
      for (const option of tile.qty?.options ?? []) {
        option.textContent = option.textContent!.replace(/\([^)]*\)$/, `(${formatShells(round(unitShells(tile) * Number(option.value)))})`);
      }
      refreshTile(tile);
    }
  }

  function applyRate(next: RateInfo) {
    rate = next;
    showPrices();
  }

  function prizeTile(prize: Prize): { li: HTMLElement; tile: Tile } {
    const tile: Tile = { prize, price: null, qty: null, button: null, blocked: "" };
    const left = remaining(prize);
    const children: Node[] = [
      h("div", { class: prize.category === "game" ? "pic cover" : "pic" }, h("img", { src: prize.image, alt: "", loading: "lazy", decoding: "async" })),
      h("h3", {}, prize.name),
    ];
    if (prize.available) {
      tile.price = h("span", {});
      children.push(h("p", { class: "cost" }, tile.price));
    } else {
      children.push(h("p", { class: "cost unavailable" }, "Not available in your region"));
    }
    children.push(h("p", { class: "desc" }, prize.description));
    if (prize.personLimit !== null) {
      children.push(h("p", { class: "limit" }, prize.ordered ? `Limit ${prize.personLimit} per person, you've ordered ${prize.ordered}` : `Limit ${prize.personLimit} per person`));
    }
    if (prize.available) {
      const buy = h("div", { class: "buy" });
      if (left > 1) {
        tile.qty = h("select", { "aria-label": `How much ${prize.name}`, "data-qty": "" });
        for (let q = 1; q <= left; q++) tile.qty.append(h("option", { value: String(q) }, `${quantityLabel(prize, q)} ()`));
        buy.append(tile.qty);
      }
      tile.button = h("button", { class: "btn", type: "button" }, left ? "Order" : "Limit reached");
      tile.blocked = !left ? "You've ordered the most you can" : prize.physical && !region ? "Log in again to share your address first" : "";
      buy.append(tile.button);
      children.push(buy);
    }
    return { li: h("li", { class: "prize", id: `prize-${prize.slug}` }, ...children), tile };
  }

  function renderPrizes() {
    const built = prizes.size ? [...prizes.values()].map(prizeTile) : [];
    tiles = built.map((b) => b.tile);
    grid.replaceChildren(...built.map((b) => b.li));
    for (const tile of tiles) wire(tile);
    showPrices();
  }

  function renderRegion(regions: RegionInfo[]) {
    const label = regions.find((r) => r.code === region)?.label;
    regionNotice.textContent = label
      ? `Prices and availability shown for ${label}, based on your Hack Club address.`
      : "tty doesn't know your country yet, so you're seeing standard prices and can't order physical prizes. Log in again to share your address.";
    regionNotice.hidden = false;
  }

  function orderLabel(order: Order) {
    const per = prizes.get(order.prize)?.per;
    if (per === "month") return `${order.prizeName}, ${plural(order.quantity, "month")}`;
    if (per?.startsWith("$")) return `${order.prizeName}, $${Number(per.slice(1)) * order.quantity}`;
    return order.quantity > 1 ? `${order.prizeName} x${order.quantity}` : order.prizeName;
  }

  function settle(result: OrderResult) {
    orders = orders.some((o) => o.id === result.order.id) ? orders.map((o) => (o.id === result.order.id ? result.order : o)) : [result.order, ...orders];
    setBalance(result.balance);
    renderOrders();
  }

  function orderRow(order: Order) {
    const end = h(
      "div",
      { class: "end" },
      h("span", { class: "hours" }, formatShells(order.shells ?? order.hours)),
      h("span", { class: "status", "data-status": order.status }, ORDER_STATUS[order.status] ?? order.status),
    );
    if (order.status === "pending") {
      const cancel = h("button", { class: "btn quiet", type: "button" }, "Cancel");
      confirmable(cancel, "Confirm cancel", () =>
        resyncOnConflict(async () => {
          const result = await api<OrderResult>(`/api/orders/cancel?id=${encodeURIComponent(order.id)}`, "POST");
          settle(result);
          flash("ok", `Cancelled ${orderLabel(result.order)}. The shells are back in your balance.`);
        }),
      );
      end.append(cancel);
    }
    const reason = order.statusNote?.trim();
    return h(
      "li",
      { class: "order" },
      h("span", { class: "what" }, orderLabel(order)),
      h("span", { class: "when" }, date(order.createdAt)),
      end,
      order.fulfilmentNote && h("div", { class: "order-note" }, h("p", { class: "review-label" }, "Note from Hack Club"), h("p", {}, order.fulfilmentNote)),
      reason && (order.status === "rejected" || order.status === "cancelled") && h("div", { class: "order-note" }, h("p", { class: "review-label" }, "Reason"), h("p", {}, reason)),
    );
  }

  function renderAdjustments(list: Adjustment[]) {
    const section = $("[data-adjustments-section]");
    $("[data-adjustment-list]").replaceChildren(
      ...list.map((a) =>
        h(
          "li",
          { class: "order adjustment" },
          h("span", { class: "reason" }, a.reason),
          h("span", { class: "when" }, date(a.createdAt)),
          h("span", { class: "hours" }, `${a.amount > 0 ? "+" : "−"}${formatShells(Math.abs(a.amount))}`),
        ),
      ),
    );
    section.hidden = list.length === 0;
  }

  function renderOrders() {
    ordersList.replaceChildren(...orders.map(orderRow));
    ordersList.hidden = !orders.length;
    empty.hidden = orders.length > 0;
  }

  async function load() {
    const shop = await api<Shop>("/api/shop");
    prizes = new Map(shop.prizes.map((prize) => [prize.slug, prize]));
    orders = shop.orders;
    region = shop.region;
    renderRegion(shop.regions);
    renderPrizes();
    if (shop.rate) applyRate(shop.rate);
    setBalance(shop.balance);
    renderOrders();
    renderAdjustments(shop.adjustments ?? []);
    zeroNotice.hidden = shop.balance.approved > 0 || shop.balance.available > 0;
  }

  async function chooseShippingAddress(prize: Prize, qty: number, quoted: number): Promise<ShippingAddress | null> {
    const { addresses } = await api<{ addresses: ShippingAddress[] }>("/api/shop/addresses");
    const select = h("select", { "aria-label": "Shipping address", required: "" });
    const preview = h("div", { class: "shipping-preview", "aria-live": "polite" });
    for (const address of addresses) {
      const name = `${address.firstName} ${address.lastName}`;
      const primary = address.primary ? " (primary)" : "";
      select.append(h("option", { value: address.id }, `${name} - ${address.addressLine1}, ${address.city}${primary}`));
    }
    const primary = addresses.find((address) => address.primary);
    if (primary) select.value = primary.id;
    const selected = () => addresses.find((address) => address.id === select.value);
    function showAddress() {
      const address = selected();
      preview.replaceChildren();
      if (!address) return;
      preview.append(
        h("strong", {}, `${address.firstName} ${address.lastName}`),
        h("p", {}, address.addressLine1),
      );
      if (address.addressLine2) preview.append(h("p", {}, address.addressLine2));
      preview.append(
        h("p", {}, `${address.city}, ${address.state} ${address.postalCode}`),
        h("p", {}, address.country),
      );
    }
    select.addEventListener("change", showAddress);
    showAddress();
    const cancel = h("button", { class: "btn quiet", type: "button" }, "Cancel");
    const confirm = h("button", { class: "btn primary", type: "submit" }, "Confirm order");
    confirm.disabled = addresses.length === 0;
    const form = h(
      "form",
      { class: "shipping-form" },
      h("h2", { id: "shipping-title" }, "Confirm order"),
      h("p", { class: "shipping-summary" }, `${prize.name} x${qty}`),
      addresses.length
        ? h("label", { class: "field" }, "Shipping address", select)
        : h("p", { class: "shipping-summary" }, "No eligible shipping address found. Check your Hack Club Auth addresses and log in again."),
      preview,
      safeLink("https://auth.hackclub.com/", "Manage addresses in Hack Club Auth"),
      h("a", { href: loginHref(location.pathname) }, "Log in again to refresh addresses"),
      h(
        "div",
        { class: "shipping-total" },
        h("span", {}, "Total"),
        h("strong", {}, formatShells(quoted)),
      ),
      h("div", { class: "actions" }, cancel, confirm),
    );
    const dialog = h("dialog", {
      class: "shipping-dialog",
      "aria-labelledby": "shipping-title",
    }, form);
    return new Promise((resolve) => {
      let address: ShippingAddress | null = null;
      cancel.addEventListener("click", () => dialog.close());
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const choice = selected();
        if (!choice) return;
        address = choice;
        dialog.close();
      });
      dialog.addEventListener("close", () => {
        dialog.remove();
        resolve(address);
      }, { once: true });
      document.body.append(dialog);
      dialog.showModal();
    });
  }

  async function resyncOnConflict(action: () => Promise<void>) {
    try {
      await action();
    } catch (err) {
      if (err instanceof ApiError && [0, 402, 409].includes(err.status)) await load().catch(() => {});
      throw err;
    }
  }

  function wire(tile: Tile) {
    const orderButton = tile.button;
    if (!orderButton) return;

    if (tile.prize.physical) {
      orderButton.addEventListener("click", async () => {
        if (orderingPhysical) return;
        orderingPhysical = true;

        try {
          await busy(orderButton, async () => {
            const qty = quantity(tile);
            const quoted = cost(tile);
            const address = await chooseShippingAddress(tile.prize, qty, quoted);

            if (!address) return;

            await resyncOnConflict(async () => {
              const result = await api<OrderResult>("/api/orders", "POST", {
                prize: tile.prize.slug,
                quantity: qty,
                quoted,
                addressId: address.id,
                addressVersion: address.version,
              });

              settle(result);
              flash("ok", `Ordered ${orderLabel(result.order)}. It stays pending until Hack Club sends it.`);
              await load().catch(() => {});
            });
          });
        } finally {
          orderingPhysical = false;
          refreshTile(tile);
        }
      });

      tile.qty?.addEventListener("change", () => refreshTile(tile));
      return;
    }

    const disarm = confirmable(
      orderButton,
      () => `Confirm ${formatShells(cost(tile))}`,
      () =>
        resyncOnConflict(async () => {
          const result = await api<OrderResult>("/api/orders", "POST", {
            prize: tile.prize.slug,
            quantity: quantity(tile),
            quoted: cost(tile),
          });

          settle(result);
          flash("ok", `Ordered ${orderLabel(result.order)}. It stays pending until Hack Club sends it.`);
          await load().catch(() => {});
        }),
      () => refreshTile(tile),
    );

    tile.qty?.addEventListener("change", () => {
      disarm();
      refreshTile(tile);
    });
  }

  await load();
}

const pages: Record<string, () => Promise<void>> = { me: mePage, projects: projectsPage, refer: referPage, shop: shopPage };

setUpSite();
const page = pages[document.body.dataset.page ?? ""];
if (page) page().catch(fail);
