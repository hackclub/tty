import { hostOf, utmValue } from "./visit-source.mjs";

type EventName = "view" | "login_started" | "referral_link_copied" | "terminal_command" | "guide_viewed" | "gallery_viewed" | "shop_region_changed";

type Signals = Navigator & { globalPrivacyControl?: boolean };

function optedOut() {
  const nav = navigator as Signals;
  return nav.doNotTrack === "1" || (window as { doNotTrack?: string }).doNotTrack === "1" || nav.globalPrivacyControl === true;
}

const SOURCE_KEY = "tty_source";

function rememberSource() {
  try {
    if (sessionStorage.getItem(SOURCE_KEY) !== null) return;
    const query = new URLSearchParams(location.search);
    const source = new URLSearchParams();
    for (const name of ["utm_source", "utm_medium", "utm_campaign"]) {
      const value = utmValue(query.get(name));
      if (value) source.set(name, value);
    }
    const host = hostOf(document.referrer);
    if (host && host !== location.hostname.replace(/^www\./, "")) source.set("from", host);
    else if (!document.referrer) source.set("from", "direct");
    sessionStorage.setItem(SOURCE_KEY, source.toString());
  } catch {}
}

export function loginHref(next?: string) {
  const params = new URLSearchParams();
  if (next) params.set("next", next);
  if (!optedOut()) {
    try {
      for (const [name, value] of new URLSearchParams(sessionStorage.getItem(SOURCE_KEY) ?? "")) params.set(name, value);
    } catch {}
  }
  return params.size ? `/api/auth/login?${params}` : "/api/auth/login";
}

export function track(name: EventName, arg?: string) {
  if (optedOut()) return;
  if (name === "view") rememberSource();
  const body = JSON.stringify({ e: name, a: arg, p: location.pathname, q: location.search, r: name === "view" ? document.referrer : "" });
  try {
    if (navigator.sendBeacon("/api/t", new Blob([body], { type: "application/json" }))) return;
  } catch {}
  fetch("/api/t", { method: "POST", body, keepalive: true, credentials: "same-origin", headers: { "content-type": "application/json" } }).catch(() => {});
}
