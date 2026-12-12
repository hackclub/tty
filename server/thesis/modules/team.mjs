import { ROLES, grantRole, removeRole, team } from "../../roles.mjs";
import { isSlackId } from "../../slack-invite.mjs";
import { choice, notFound } from "../fields.mjs";
import { person } from "../shape.mjs";

const shape = (list) => ({
  members: list.members.map((m) => ({
    ...person(m.slackId, m.name),
    role: m.role,
    owner: m.owner,
    banned: m.banned,
    granted_by: m.grantedBy,
    granted_at: m.grantedAt,
  })),
  roles: list.roles,
});

const slackParam = (ctx) => {
  const id = ctx.params.id;
  if (id.length > 32 || !isSlackId(id)) throw notFound("No such team member.");
  return id;
};

export default [
  { method: "GET", pattern: "/team", module: "team", action: "list", superadmin: true, async handler() { return shape(await team()); } },
  {
    method: "PUT",
    pattern: "/team/:id",
    module: "team",
    action: "update",
    superadmin: true,
    body: { role: choice(ROLES) },
    async handler(ctx) {
      const slackId = slackParam(ctx);
      ctx.audit = { target: `user:${slackId}`, user: slackId, details: { role: ctx.body.role } };
      return shape(await grantRole(ctx.actor, { slackId, role: ctx.body.role }));
    },
  },
  {
    method: "DELETE",
    pattern: "/team/:id",
    module: "team",
    action: "remove",
    superadmin: true,
    async handler(ctx) {
      const slackId = slackParam(ctx);
      ctx.audit = { target: `user:${slackId}`, user: slackId, details: {} };
      return shape(await removeRole(ctx.actor, { slackId }));
    },
  },
];
