import { createHash } from "node:crypto";
import { PLACEHOLDER_NAME } from "../rsvp-store.mjs";
import { identityFor } from "../identity-store.mjs";
import { isSlackId } from "../slack-invite.mjs";
import { encodeCursor } from "./fields.mjs";
import { grantCents } from "./grant-export.mjs";

export const iso = (value) => (value ? new Date(value).toISOString().replace(/\.\d{3}Z$/, "Z") : null);
export const EPOCH = "1970-01-01T00:00:00Z";
export const shells = (n) => ({ amount: (Math.round(Number(n ?? 0) * 100) / 100).toFixed(2), unit: "shells" });
export const hash16 = (value) => createHash("sha256").update(String(value).toLowerCase()).digest("hex").slice(0, 16);

export function person(slackId, name) {
  const real = typeof slackId === "string" && isSlackId(slackId);
  return { id: String(slackId ?? ""), slack_id: real ? slackId : null, display_name: name || (real ? PLACEHOLDER_NAME : "Thesis"), avatar_url: null };
}

export function pageBody(data, { offset, limit, total }) {
  const next = typeof total === "number" ? offset + limit < total : data.length === limit;
  return { data, next_cursor: next && data.length ? encodeCursor(offset + data.length) : null, total: typeof total === "number" ? total : null };
}

function ageInYears(birthday) {
  const born = new Date(`${birthday}T00:00:00Z`);
  if (typeof birthday !== "string" || Number.isNaN(born.getTime())) return null;
  const now = new Date();
  let years = now.getUTCFullYear() - born.getUTCFullYear();
  if (now.getUTCMonth() < born.getUTCMonth() || (now.getUTCMonth() === born.getUTCMonth() && now.getUTCDate() < born.getUTCDate())) years--;
  return years;
}

const clean = (value) => (typeof value === "string" && value.trim() ? value.trim() : null);

export async function piiFor(slackId) {
  const identity = await identityFor(slackId);
  if (!identity) return { name: null, preferred_name: null, email: null, phone: null, address: null, age_years: null };
  const first = clean(identity.legalFirstName) ?? clean(identity.firstName);
  const last = clean(identity.legalLastName) ?? clean(identity.lastName);
  const address = {
    line1: clean(identity.addressLine1),
    line2: clean(identity.addressLine2),
    city: clean(identity.city),
    state: clean(identity.state),
    postal_code: clean(identity.postalCode),
    country: clean(identity.country),
  };
  return {
    name: [first, last].filter(Boolean).join(" ") || null,
    preferred_name: clean(identity.firstName),
    email: clean(identity.email),
    phone: clean(identity.phone),
    address: Object.values(address).some(Boolean) ? address : null,
    age_years: ageInYears(identity.birthday),
  };
}

export async function balanceParts(db, slackId) {
  const { rows } = await db.query(
    `SELECT
      (SELECT coalesce(sum(approved_shells), 0) FROM projects WHERE slack_id = $1 AND (status = 'approved' OR is_update)) AS earned,
      (SELECT coalesce(sum(amount), 0) FROM shell_adjustments WHERE slack_id = $1) AS adjustments,
      (SELECT coalesce(sum(hours), 0) FROM orders WHERE slack_id = $1 AND status = 'fulfilled') AS spent,
      (SELECT coalesce(sum(hours), 0) FROM orders WHERE slack_id = $1 AND status = 'pending') AS reserved`,
    [slackId],
  );
  const r = rows[0];
  const available = Number(r.earned) + Number(r.adjustments) - Number(r.spent) - Number(r.reserved);
  return { earned: shells(r.earned), adjustments: shells(r.adjustments), spent: shells(r.spent), reserved: shells(r.reserved), available: shells(available) };
}

let columnCheck = { at: 0, columns: new Set() };

export async function projectExtras(db, ids) {
  if (Date.now() - columnCheck.at > 30_000) {
    const { rows } = await db.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'projects' AND column_name IN ('thesis_ship_id', 'permanently_rejected')");
    columnCheck = { at: Date.now(), columns: new Set(rows.map((r) => r.column_name)) };
  }
  const has = columnCheck.columns;
  const out = new Map();
  if (!ids.length) return out;
  const select = [`id`, has.has("thesis_ship_id") ? "thesis_ship_id AS ship_id" : "NULL::text AS ship_id", has.has("permanently_rejected") ? "permanently_rejected AS permanent" : "false AS permanent"];
  const { rows } = await db.query(`SELECT ${select.join(", ")} FROM projects WHERE id = ANY($1::bigint[])`, [ids]);
  for (const r of rows) out.set(String(r.id), { shipId: r.ship_id ?? null, permanent: r.permanent === true });
  return out;
}

export function projectSummary(p, extra) {
  return {
    id: p.id,
    title: p.name,
    owner: person(p.user.slackId, p.user.name),
    status: p.status,
    stage: p.queueStage ?? null,
    approved_hours: p.approvedHours,
    tracked_hours: p.trackedHours ?? null,
    code_url: p.codeUrl,
    demo_url: p.demoUrl ?? "",
    screenshot_url: p.screenshotUrl ?? "",
    submitted_at: iso(p.submittedAt),
    reviewed_at: iso(p.reviewedAt),
    updated_at: iso(p.updatedAt),
    ship_id: extra?.shipId ?? null,
    permanently_rejected: extra?.permanent === true,
  };
}

export function orderSummary(o, extra) {
  return {
    id: o.id,
    item: { id: o.prize, name: o.prizeName },
    quantity: o.quantity,
    cost: shells(o.shells),
    value_cents: grantCents({ valueCents: o.valueCents ?? null, quantity: o.quantity, perKind: extra?.perKind, perDollars: extra?.perDollars }),
    region: extra?.region ?? null,
    status: o.status,
    status_note: o.statusNote ?? "",
    user: person(o.user.slackId, o.user.name),
    created_at: iso(o.createdAt),
    updated_at: iso(extra?.updatedAt ?? o.createdAt),
    has_fulfilment_note: o.hasFulfilmentNote === true,
    fulfilled_at: o.status === "fulfilled" && extra?.fulfilledAt ? iso(extra.fulfilledAt) : null,
    fulfilled_by: o.status === "fulfilled" && extra?.fulfilledBy ? person(extra.fulfilledBy, extra.fulfilledByName) : null,
    category: extra?.category ?? null,
  };
}

export async function orderExtras(db, ids) {
  const out = new Map();
  if (!ids.length) return out;
  const { rows } = await db.query(
    `SELECT o.id, o.region, o.ship_country, p.category, p.per_kind, p.per_dollars, f.at AS fulfilled_at, f.actor_slack_id AS fulfilled_by, a.name AS fulfilled_by_name,
       greatest(o.created_at, coalesce((SELECT max(l.at) FROM admin_log l WHERE l.target = 'order:' || o.id), o.created_at)) AS updated_at
     FROM orders o
     LEFT JOIN prizes p ON p.slug = o.prize
     LEFT JOIN LATERAL (SELECT l.at, l.actor_slack_id FROM admin_log l WHERE l.target = 'order:' || o.id AND l.action = 'order.fulfil' ORDER BY l.at DESC, l.id DESC LIMIT 1) f ON true
     LEFT JOIN rsvps a ON a.slack_id = f.actor_slack_id
     WHERE o.id = ANY($1::bigint[])`,
    [ids],
  );
  for (const r of rows) {
    out.set(String(r.id), {
      region: r.region ?? null,
      shipCountry: r.ship_country ?? null,
      updatedAt: r.updated_at,
      category: r.category ?? null,
      perKind: r.per_kind ?? null,
      perDollars: r.per_dollars ?? null,
      fulfilledAt: r.fulfilled_at ?? null,
      fulfilledBy: r.fulfilled_by ?? null,
      fulfilledByName: r.fulfilled_by_name ?? null,
    });
  }
  return out;
}

export function activityEntry(l) {
  const slack = l.actor.slackId;
  const placeholder = String(slack).startsWith("thesis:");
  const via = placeholder || l.action.startsWith("thesis.") ? "thesis" : l.action.startsWith("mcp.") ? "mcp" : "app";
  return {
    id: l.id,
    actor: placeholder ? { id: slack, slack_id: null, display_name: "Thesis", avatar_url: null } : person(slack, l.actor.name),
    via,
    action: l.action,
    target: l.target,
    user: l.user ? person(l.user.slackId, l.user.name) : null,
    details: l.details ?? {},
    at: iso(l.at),
  };
}

export async function revertShortfall(db, projectId) {
  const { rows } = await db.query("SELECT slack_id, status, is_update, approved_shells FROM projects WHERE id = $1", [projectId]);
  const project = rows[0];
  if (!project || !(project.status === "approved" || project.is_update)) return null;
  const bonus = await db.query(
    "SELECT coalesce(sum(amount), 0) AS n FROM shell_adjustments WHERE (kind = 'challenge' AND ref LIKE $1) OR (kind = 'correction' AND ref LIKE $2)",
    [`${projectId}:%`, `challenge-revert:${projectId}:%`],
  );
  const takeBack = Number(project.approved_shells ?? 0) + Math.max(0, Number(bonus.rows[0].n));
  const balance = await db.query(
    `SELECT
      (SELECT coalesce(sum(approved_shells), 0) FROM projects WHERE slack_id = $1 AND (status = 'approved' OR is_update))
      + (SELECT coalesce(sum(amount), 0) FROM shell_adjustments WHERE slack_id = $1)
      - (SELECT coalesce(sum(hours), 0) FROM orders WHERE slack_id = $1 AND status IN ('pending', 'fulfilled')) AS available`,
    [project.slack_id],
  );
  const short = Math.round((takeBack - Number(balance.rows[0].available)) * 100) / 100;
  return short > 0 ? shells(short) : null;
}
