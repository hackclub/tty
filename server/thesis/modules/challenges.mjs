import { createChallenge, listChallenges, updateChallenge } from "../../challenges.mjs";
import { invalid, notFound, rfc3339, text } from "../fields.mjs";
import { boolean, defined, number } from "../spec.mjs";
import { iso } from "../shape.mjs";

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const shape = (c) => ({
  slug: c.slug,
  title: c.title,
  description: c.description,
  multiplier: c.multiplier,
  starts_at: iso(c.startsAt),
  ends_at: iso(c.endsAt),
  active: c.active,
  running: c.running,
  entries: c.entries ?? 0,
  shipped: c.shipped ?? 0,
  shells_per_hour: c.shellsPerHour,
  base_rate: c.baseRate,
});

const fields = (create) => ({
  ...(create && { slug: text({ min: 1, max: 60, required: false }) }),
  title: text({ min: 1, max: 80, required: create }),
  description: text({ max: 500, required: false }),
  multiplier: number({ required: false }),
  shells_per_hour: number({ required: false }),
  starts_at: rfc3339({ required: create, nullable: false }),
  ends_at: rfc3339({ required: create, nullable: false }),
  active: boolean(),
});

const storeBody = (body) => {
  if (body.multiplier !== undefined && body.shells_per_hour !== undefined) throw invalid("Send multiplier or shells_per_hour, not both.", "multiplier");
  return defined({ slug: body.slug, title: body.title, description: body.description, multiplier: body.multiplier, shellsPerHour: body.shells_per_hour, startsAt: body.starts_at, endsAt: body.ends_at, active: body.active });
};

export default [
  {
    method: "GET",
    pattern: "/challenges",
    module: "challenges",
    action: "list",
    async handler() {
      const { challenges } = await listChallenges();
      return { data: challenges.map(shape) };
    },
  },
  {
    method: "POST",
    pattern: "/challenges",
    module: "challenges",
    action: "create",
    superadmin: true,
    body: fields(true),
    async handler(ctx) {
      const { challenge } = await createChallenge(ctx.actor, storeBody(ctx.body));
      ctx.audit = { target: `challenge:${challenge.slug}`, details: { title: challenge.title } };
      return { challenge: shape(challenge) };
    },
  },
  {
    method: "PATCH",
    pattern: "/challenges/:slug",
    module: "challenges",
    action: "update",
    superadmin: true,
    body: fields(false),
    async handler(ctx) {
      const slug = ctx.params.slug;
      if (slug.length > 60 || !SLUG.test(slug)) throw notFound("No such challenge.");
      const { challenge } = await updateChallenge(ctx.actor, slug, storeBody(ctx.body));
      ctx.audit = { target: `challenge:${slug}`, details: { fields: Object.keys(ctx.body) } };
      return { challenge: shape(challenge) };
    },
  },
];
