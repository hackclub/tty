type EventName = "view" | "login_started" | "referral_link_copied" | "terminal_command" | "guide_viewed" | "gallery_viewed" | "shop_region_changed";

type Signals = Navigator & { globalPrivacyControl?: boolean };

function optedOut() {
  const nav = navigator as Signals;
  return nav.doNotTrack === "1" || (window as { doNotTrack?: string }).doNotTrack === "1" || nav.globalPrivacyControl === true;
}

export function track(name: EventName, arg?: string) {
  if (optedOut()) return;
  const body = JSON.stringify({ e: name, a: arg, p: location.pathname, q: location.search, r: name === "view" ? document.referrer : "" });
  try {
    if (navigator.sendBeacon("/api/t", new Blob([body], { type: "application/json" }))) return;
  } catch {}
  fetch("/api/t", { method: "POST", body, keepalive: true, credentials: "same-origin", headers: { "content-type": "application/json" } }).catch(() => {});
}
