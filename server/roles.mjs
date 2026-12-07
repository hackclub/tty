import { StoreError } from "./app-store.mjs";
import { adminStore } from "./admin-store.mjs";
import { isBanned } from "./session.mjs";
import { isSlackId } from "./slack-invite.mjs";

export const ROLES = ["reviewer", "admin"];
const RANK = { reviewer: 1, admin: 2 };
const CACHE_MS = 3000;
const cache = new Map();

const SCHEMA = `
CREATE TABLE IF NOT EXISTS roles (
  slack_id text PRIMARY KEY,
  role text NOT NULL CHECK (role IN ('admin', 'reviewer')),
  granted_by text NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now()
);`;

let ready = null;
async function db() {
  ready ??= (async () => {
    const pool = await adminStore.db();
    await pool.query(SCHEMA);
    return pool;
  })().catch((err) => {
    ready = null;
    throw err;
  });
  return ready;
}

export function bootstrapAdmins() {
  return new Set(
    (process.env.ADMIN_SLACK_IDS ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );
}

export function allows(role, minRole = "admin") {
  return Boolean(role) && Object.hasOwn(RANK, role) && Object.hasOwn(RANK, minRole) && RANK[role] >= RANK[minRole];
}

export async function roleFor(slackId) {
  if (!slackId || isBanned(slackId)) return null;
  if (bootstrapAdmins().has(slackId)) return "admin";
  if (!process.env.DATABASE_URL) return null;
  const hit = cache.get(slackId);
  if (hit && hit.until > Date.now()) return hit.role;
  const { rows } = await (await db()).query("SELECT role FROM roles WHERE slack_id = $1", [slackId]);
  const role = ROLES.includes(rows[0]?.role) ? rows[0].role : null;
  cache.set(slackId, { role, until: Date.now() + CACHE_MS });
  return role;
}

export async function team() {
  const pool = await db();
  const owners = [...bootstrapAdmins()];
  const { rows } = await pool.query(
    `SELECT r.slack_id, r.role, r.granted_by, r.granted_at, s.name, g.name AS granted_by_name
       FROM roles r LEFT JOIN rsvps s ON s.slack_id = r.slack_id LEFT JOIN rsvps g ON g.slack_id = r.granted_by
      ORDER BY r.role, r.granted_at`,
  );
  const names = owners.length ? (await pool.query("SELECT slack_id, name FROM rsvps WHERE slack_id = ANY($1)", [owners])).rows : [];
  const nameOf = new Map(names.map((r) => [r.slack_id, r.name]));
  return {
    members: [
      ...owners.map((slackId) => ({ slackId, name: nameOf.get(slackId) ?? null, role: "admin", owner: true, grantedBy: null, grantedAt: null, banned: isBanned(slackId) })),
      ...rows
        .filter((r) => !bootstrapAdmins().has(r.slack_id))
        .map((r) => ({
          slackId: r.slack_id,
          name: r.name ?? null,
          role: r.role,
          owner: false,
          grantedBy: r.granted_by_name ?? r.granted_by,
          grantedAt: r.granted_at.toISOString(),
          banned: isBanned(r.slack_id),
        })),
    ],
    roles: ROLES,
  };
}

async function adminCount(client) {
  const { rows } = await client.query("SELECT slack_id FROM roles WHERE role = 'admin'");
  return new Set([...bootstrapAdmins(), ...rows.map((r) => r.slack_id).filter((id) => !isBanned(id))]).size;
}

function target(actor, slackId) {
  const id = String(slackId ?? "").trim();
  if (!isSlackId(id)) throw new StoreError(400, "that isn't a Slack user ID (it looks like U0123ABCD)");
  if (id === actor.slackId) throw new StoreError(409, "you can't change your own role");
  if (bootstrapAdmins().has(id)) throw new StoreError(409, "this person is an owner from ADMIN_SLACK_IDS and can't be changed here");
  return id;
}

const isOwner = (actor) => bootstrapAdmins().has(actor.slackId);
const OWNERS_ONLY = "only owners can grant or remove the admin role";

export async function grantRole(actor, body) {
  const slackId = target(actor, body?.slackId);
  const role = String(body?.role ?? "");
  if (!ROLES.includes(role)) throw new StoreError(400, "pick admin or reviewer");
  if (isBanned(slackId)) throw new StoreError(409, "this person is banned and can't hold a role");
  if (role === "admin" && !isOwner(actor)) throw new StoreError(403, OWNERS_ONLY);
  const pool = await db();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const before = (await client.query("SELECT role FROM roles WHERE slack_id = $1 FOR UPDATE", [slackId])).rows[0]?.role ?? null;
    if (before === role) {
      await client.query("ROLLBACK");
      return team();
    }
    if (before === "admin" && !isOwner(actor)) throw new StoreError(403, OWNERS_ONLY);
    await client.query(
      `INSERT INTO roles (slack_id, role, granted_by) VALUES ($1, $2, $3)
       ON CONFLICT (slack_id) DO UPDATE SET role = EXCLUDED.role, granted_by = EXCLUDED.granted_by, granted_at = now()`,
      [slackId, role, actor.slackId],
    );
    if (before === "admin" && (await adminCount(client)) < 1) throw new StoreError(409, "there has to be at least one admin");
    await client.query("COMMIT");
    cache.delete(slackId);
    await adminStore.log(actor, before ? "team.change" : "team.add", `user:${slackId}`, slackId, { from: before, to: role });
    return team();
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function removeRole(actor, body) {
  const slackId = target(actor, body?.slackId);
  const pool = await db();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const removed = (await client.query("DELETE FROM roles WHERE slack_id = $1 RETURNING role", [slackId])).rows[0]?.role ?? null;
    if (!removed) throw new StoreError(404, "that person isn't on the team");
    if (removed === "admin" && !isOwner(actor)) throw new StoreError(403, OWNERS_ONLY);
    if (removed === "admin" && (await adminCount(client)) < 1) throw new StoreError(409, "there has to be at least one admin");
    await client.query("COMMIT");
    cache.delete(slackId);
    await adminStore.log(actor, "team.remove", `user:${slackId}`, slackId, { from: removed, to: null });
    return team();
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
