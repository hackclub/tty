export const HCA = (process.env.HCA_URL || "https://auth.hackclub.com").replace(/\/+$/, "");
const DEFAULT_SCOPES = "openid profile email name slack_id verification_status basic_info birthdate address";
const REQUIRED_SCOPES = ["openid", "slack_id"];

export function resolveScopes(override = process.env.HCA_SCOPES) {
  const requested = (override ?? "").split(/\s+/).filter(Boolean);
  return [...new Set([...REQUIRED_SCOPES, ...(requested.length ? requested : DEFAULT_SCOPES.split(" "))])].join(" ");
}

export const SCOPES = resolveScopes();
export const STATE_COOKIE = "tty_oauth_state";

export function hcaConfig() {
  const clientId = process.env.HCA_CLIENT_ID;
  const clientSecret = process.env.HCA_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new Error("HCA_CLIENT_ID and HCA_CLIENT_SECRET must be set");
  return { clientId, clientSecret };
}

export function redirectUri(origin) {
  const base = process.env.NODE_ENV === "production" ? process.env.APP_URL : (process.env.APP_URL ?? origin);
  return `${base}/api/auth/callback`;
}

export async function exchangeCode(code, redirect) {
  const { clientId, clientSecret } = hcaConfig();
  const res = await fetch(`${HCA}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirect,
      client_id: clientId,
      client_secret: clientSecret,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`token exchange failed (${res.status})`);
  const data = await res.json();
  if (!data.access_token) throw new Error("token exchange returned no access token");
  return data.access_token;
}

export async function userInfo(accessToken) {
  const res = await fetch(`${HCA}/oauth/userinfo`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`userinfo failed (${res.status})`);
  return res.json();
}

export async function hcaIdentity(accessToken) {
  const res = await fetch(`${HCA}/api/v1/me`, {
    headers: { Authorization: `Bearer ${accessToken}`, accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`identity request failed (${res.status})`);
  const data = await res.json();
  return data?.identity && typeof data.identity === "object" ? data.identity : {};
}

export async function slackDisplayName(slackId) {
  try {
    const res = await fetch(`${(process.env.CACHET_URL || "https://cachet.dunkirk.sh").replace(/\/+$/, "")}/users/${encodeURIComponent(slackId)}`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data.displayName || data.realName || null;
  } catch {
    return null;
  }
}
