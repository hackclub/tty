import { loginHref, track } from "../lib/track";

export type Slack = { ok: boolean; already?: boolean; reason?: string };
export type User = { name: string; slackId: string; dev?: boolean };
export type Me = { user: User | null; slack?: Slack; channelUrl?: string | null };

let mePromise: Promise<Me> | null = null;
let loggedOut = false;

export function loadMe(): Promise<Me> {
  mePromise ??= fetch("/api/auth/me", { cache: "no-store" })
    .then((res) => {
      loggedOut = res.status === 401;
      return res.json().then((me: Me) => (res.ok ? me : { user: null }));
    })
    .catch(() => ({ user: null }));
  return mePromise;
}

export function showAvatar(target: Element, name: string) {
  target.textContent = initial(name);
  const image = new Image();
  image.alt = "";
  image.decoding = "async";
  image.onload = () => target.replaceChildren(image);
  image.src = "/api/me/avatar";
}

export const initial = (name: string) => [...name.trim()][0]?.toUpperCase() ?? "?";

function closeTab(tab: HTMLElement) {
  if (!tab.hasAttribute("data-current")) return tab.remove();
  const neighbor = (tab.nextElementSibling?.matches(".tab") ? tab.nextElementSibling : tab.previousElementSibling) as HTMLElement | null;
  const link = neighbor?.querySelector("a");
  if (link) location.href = link.href;
}

function revealCurrentTab() {
  const tabs = document.querySelector<HTMLElement>(".tabs");
  const current = tabs?.querySelector<HTMLElement>(".tab[data-current]");
  if (!tabs || !current) return;
  const box = tabs.getBoundingClientRect();
  const tab = current.getBoundingClientRect();
  if (tab.left >= box.left && tab.right <= box.right - 32) return;
  tabs.scrollLeft += tab.left - box.left - (box.width - tab.width) / 2;
}

async function showChip(chip: HTMLElement) {
  const { user } = await loadMe();
  if (!user) return;
  showAvatar(chip.querySelector(".avatar")!, user.name);
  chip.querySelector(".me-name")!.textContent = user.name.trim();
  chip.setAttribute("aria-label", `Your account, ${user.name.trim()}`);
  chip.hidden = false;
  revealCurrentTab();
}

function startLogin(link: HTMLAnchorElement) {
  const target = new URL(link.href, location.href);
  if (target.origin !== location.origin) return;
  if (target.pathname === "/api/auth/login") link.href = loginHref(target.searchParams.get("next") ?? undefined);
  else if (loggedOut && /^\/me(\/|$)/.test(target.pathname)) link.href = loginHref(target.pathname);
  else return;
  track("login_started");
}

export function setUpSite() {
  track("view");
  document.addEventListener("click", (event) => {
    const link = (event.target as Element | null)?.closest("a");
    if (link) startLogin(link);
  });
  for (const button of document.querySelectorAll<HTMLButtonElement>(".tab .close")) {
    button.addEventListener("click", () => closeTab(button.closest<HTMLElement>(".tab")!));
  }
  revealCurrentTab();
  const chip = document.querySelector<HTMLElement>(".me-chip");
  if (chip) void showChip(chip);
}
