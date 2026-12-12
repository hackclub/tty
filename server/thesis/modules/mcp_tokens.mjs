import { adminStore } from "../../admin-store.mjs";
import { listTokens, revokeToken } from "../../mcp/tokens.mjs";
import { notFound } from "../fields.mjs";
import { iso, pageBody, person } from "../shape.mjs";

const shape = (t) => ({
  id: t.id,
  name: t.name,
  kind: t.kind,
  owner: person(t.slackId, t.userName),
  scopes: t.scopes,
  display: t.display,
  active: t.active,
  created_at: t.createdAt,
  expires_at: t.expiresAt,
  last_used_at: t.lastUsedAt,
  revoked_at: t.revokedAt,
});

export default [
  {
    method: "GET",
    pattern: "/mcp_tokens",
    module: "mcp_tokens",
    action: "list",
    list: true,
    async handler(ctx) {
      const all = await listTokens({ all: true });
      const page = all.slice(ctx.page.offset, ctx.page.offset + ctx.page.limit);
      return pageBody(page.map(shape), { ...ctx.page, total: all.length });
    },
  },
  {
    method: "DELETE",
    pattern: "/mcp_tokens/:id",
    module: "mcp_tokens",
    action: "revoke",
    async handler(ctx) {
      const id = ctx.params.id;
      if (!/^[1-9]\d{0,17}$/.test(id)) throw notFound("No such token.");
      const revoked = await revokeToken(id, { any: true });
      const { rows } = await (await adminStore.db()).query("SELECT revoked_at FROM mcp_tokens WHERE id = $1", [id]);
      ctx.audit = { target: `mcp-token:${id}`, user: revoked.slackId, details: {} };
      return { token: { id: revoked.id, name: revoked.name, owner: person(revoked.slackId, null), revoked_at: iso(rows[0]?.revoked_at) } };
    },
  },
];
