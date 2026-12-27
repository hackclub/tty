import { hostOf, sourceHost, utmValue } from "../src/lib/visit-source.mjs";
import { ownHosts, returnHosts, trackingRefused } from "./traffic.mjs";

const MAX_COOKIE = 200;
const DIRECT = "direct";
const PARTS = 4;

const outsideHost = (host, req) => (host && host.includes(".") && ![...ownHosts(req), ...returnHosts()].includes(host) ? host : null);

export function sourceFromLogin(req, params) {
  if (trackingRefused(req)) return null;
  const from = params.get("from");
  const utm = ["utm_source", "utm_medium", "utm_campaign"].map((name) => utmValue(params.get(name)) ?? "");
  const host = outsideHost(sourceHost(from), req);
  if (from !== DIRECT && !host && !utm.some(Boolean)) return null;
  return [...utm, host ?? ""].join("|");
}

export function sourceFromCookie(req, value, usedReferral) {
  if (typeof value !== "string" || !value || value.length > MAX_COOKIE || trackingRefused(req)) return null;
  const parts = value.split("|");
  if (parts.length !== PARTS) return null;
  const utm = parts.slice(0, 3).map(utmValue);
  const host = outsideHost(sourceHost(parts[3]), req);
  if (parts.some((part, i) => part && part !== [...utm, host][i])) return null;
  return { utmSource: utm[0], utmMedium: utm[1], utmCampaign: utm[2], referrer: host, withReferral: Boolean(usedReferral) };
}

export function gatedLogin(req, search, next) {
  const params = new URLSearchParams({ next });
  if (trackingRefused(req)) return `/api/auth/login?${params}`;
  for (const name of ["utm_source", "utm_medium", "utm_campaign"]) {
    const value = utmValue(search.get(name));
    if (value) params.set(name, value);
  }
  const referer = req.headers.referer;
  const host = outsideHost(hostOf(referer), req);
  if (host) params.set("from", host);
  else if (!referer) params.set("from", DIRECT);
  return `/api/auth/login?${params}`;
}
