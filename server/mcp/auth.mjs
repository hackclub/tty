import { allows, roleFor } from "../roles.mjs";
import { metadataUrl } from "./config.mjs";
import { lookupAccess } from "./tokens.mjs";

const TOKEN_SHAPE = /^tty_(mcp|pat)_[A-Za-z0-9_-]{43}$/;

export function challenge(req, status, message) {
  const parts = [`realm="tty-mcp"`, `resource_metadata="${metadataUrl(req)}"`];
  if (status === 401 && message !== "missing bearer token") parts.push(`error="invalid_token"`);
  if (status === 403) parts.push(`error="insufficient_scope"`);
  return { status, headers: { "www-authenticate": `Bearer ${parts.join(", ")}` }, body: { error: message } };
}

export async function authenticate(req) {
  const match = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization ?? "").trim());
  if (!match) return challenge(req, 401, "missing bearer token");
  const bearer = match[1];
  if (!TOKEN_SHAPE.test(bearer)) return challenge(req, 401, "invalid bearer token");
  const found = await lookupAccess(bearer);
  if (found.error) return challenge(req, 401, `this token is ${found.error === "invalid" ? "not valid" : found.error}`);
  const { token } = found;
  const role = await roleFor(token.slackId);
  if (!allows(role, "reviewer")) return challenge(req, 403, "this account no longer has access to the admin panel");
  return {
    actor: {
      slackId: token.slackId,
      name: token.userName ?? token.slackId,
      role,
      scopes: token.scopes,
      tokenId: token.id,
      tokenName: token.name,
    },
  };
}
