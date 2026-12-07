import { origin } from "../http.mjs";

export const SCOPES = ["tty:read", "tty:write", "tty:sensitive"];
export const DEFAULT_SCOPES = ["tty:read", "tty:write"];
export const ACCESS_TTL_S = 60 * 60;
export const REFRESH_TTL_DAYS = 30;
export const REFRESH_FAMILY_DAYS = 90;
export const PERSONAL_MAX_DAYS = 365;
export const PERSONAL_DEFAULT_DAYS = 30;
export const PERSONAL_MAX_PER_USER = 20;
export const SENSITIVE_MAX_DAYS = 7;

export function issuer(req) {
  const configured = (process.env.APP_URL ?? "").trim();
  if (configured) {
    try {
      return new URL(configured).origin;
    } catch {}
  }
  return origin(req);
}

export const resourceUrl = (req) => `${issuer(req)}/mcp`;
export const metadataUrl = (req) => `${issuer(req)}/.well-known/oauth-protected-resource/mcp`;

export function parseScopes(value) {
  const asked = String(value ?? "")
    .split(/\s+/)
    .filter((scope) => SCOPES.includes(scope));
  const unique = [...new Set(asked)];
  if (!unique.length) return [...DEFAULT_SCOPES];
  if ((unique.includes("tty:write") || unique.includes("tty:sensitive")) && !unique.includes("tty:read")) unique.unshift("tty:read");
  return unique;
}

export function authorizationServerMetadata(req) {
  const base = issuer(req);
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    scopes_supported: SCOPES,
    resource_indicators_supported: true,
  };
}

export function protectedResourceMetadata(req) {
  return {
    resource: resourceUrl(req),
    authorization_servers: [issuer(req)],
    scopes_supported: SCOPES,
    bearer_methods_supported: ["header"],
    resource_name: "tty admin MCP",
  };
}
