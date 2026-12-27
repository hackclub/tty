export const UTM_VALUE = /^[a-z0-9._-]{1,40}$/;
const HOSTNAME = /^[a-z0-9.-]{1,60}$/;

export function utmValue(value) {
  const text = typeof value === "string" ? value.toLowerCase() : "";
  return UTM_VALUE.test(text) ? text : null;
}

export function sourceHost(value) {
  if (typeof value !== "string") return null;
  const host = value.toLowerCase().replace(/^www\./, "");
  return HOSTNAME.test(host) ? host : null;
}

export function hostOf(address) {
  if (typeof address !== "string" || !address) return null;
  try {
    return sourceHost(new URL(address).hostname);
  } catch {
    return null;
  }
}
