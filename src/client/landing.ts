import { initial, loadMe, setUpSite, type Slack } from "./site";
import { dollars, loadRate, promoText } from "../lib/shop-rate";

const NAMES = ["ghos", "alacri", "ki", ""];
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function widthInEm(sizer: HTMLElement, text: string) {
  sizer.textContent = text;
  const width = sizer.getBoundingClientRect().width / parseFloat(getComputedStyle(sizer).fontSize);
  sizer.textContent = "";
  return width;
}

async function cycleNames(prefix: HTMLElement, sizer: HTMLElement) {
  await document.fonts.ready;
  await wait(2200);
  for (let i = 0; ; i = (i + 1) % NAMES.length) {
    const next = NAMES[i];
    prefix.classList.add("out");
    await wait(400);
    prefix.textContent = next;
    prefix.style.width = `${widthInEm(sizer, next)}em`;
    await wait(180);
    prefix.classList.remove("out");
    await wait(next ? 1900 : 3000);
  }
}

function slackNote(note: HTMLElement, slack: Slack, channelUrl: string | null | undefined) {
  const channel = document.createElement(channelUrl ? "a" : "span");
  channel.textContent = "#tty";
  if (channel instanceof HTMLAnchorElement && channelUrl) channel.href = channelUrl;
  const lead = slack.ok ? (slack.already ? "You're already in " : "Added you to ") : "Couldn't add you to ";
  const tail = slack.ok ? " on the Hack Club Slack." : `: ${slack.reason ?? "unknown error"}.`;
  note.replaceChildren(lead, channel, tail);
  note.hidden = false;
}

async function setUpAccount(root: HTMLElement) {
  const login = root.querySelector<HTMLElement>(".login")!;
  const account = root.querySelector<HTMLElement>(".account")!;
  const note = root.querySelector<HTMLElement>(".note")!;
  const me = await loadMe();
  if (!me.user) return;
  const name = me.user.name.trim();
  account.querySelector(".name")!.textContent = name;
  account.querySelector(".avatar")!.textContent = initial(name);
  if (me.user.dev) account.querySelector(".via")!.textContent = "Signed in with DEV_USER";
  login.hidden = true;
  account.hidden = false;
  if (me.slack) slackNote(note, me.slack, me.channelUrl);
  account.querySelector(".logout")!.addEventListener("click", async () => {
    const res = await fetch("/api/auth/logout", { method: "POST" }).catch(() => null);
    if (!res?.ok) {
      note.textContent = "could not log out, try again in a moment";
      note.hidden = false;
      return;
    }
    if (me.user?.dev) return location.assign("/");
    account.hidden = true;
    note.hidden = true;
    login.hidden = false;
    document.querySelector<HTMLElement>(".me-chip")?.setAttribute("hidden", "");
  });
}

setUpSite();

const auth = document.querySelector<HTMLElement>("[data-auth]");
if (auth) void setUpAccount(auth);

const prefix = document.querySelector<HTMLElement>("h1 .pre");
const sizer = document.querySelector<HTMLElement>("h1 .sizer");
if (prefix && sizer && !matchMedia("(prefers-reduced-motion: reduce)").matches) void cycleNames(prefix, sizer);

void loadRate().then((rate) => {
  if (!rate) return;
  const rateText = document.querySelector<HTMLElement>("[data-rate]");
  if (rateText) rateText.textContent = dollars(rate.rate);
  const promo = document.querySelector<HTMLElement>("[data-promo]");
  if (promo) {
    promo.textContent = promoText(rate);
    promo.hidden = !rate.promo;
  }
});

void fetch("/api/challenges")
  .then((res) => (res.ok ? res.json() : null))
  .then((data: { challenges?: { title: string; multiplier: number; endsAt: string }[] } | null) => {
    const challenge = data?.challenges?.[0];
    const line = document.querySelector<HTMLElement>("[data-challenge]");
    if (!challenge || !line) return;
    const ends = new Date(challenge.endsAt).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    line.textContent = `${challenge.title}: ship by ${ends} and the hours you track during it earn ${challenge.multiplier.toFixed(2).replace(/0$/, "")}x shells.`;
    line.hidden = false;
  })
  .catch(() => {});
