import { z } from "zod";
import { ACTIVE_REFERRAL_HOURS } from "../../app-store.mjs";
import { getReferralRewards } from "../../settings.mjs";
import { PAGE_SIZE, adminStore } from "../../admin-store.mjs";
import { idSchema, offsetSchema, pick, readTool, slackIdSchema } from "../define.mjs";

const iso = (value) => (value ? new Date(value).toISOString() : null);
const num = (value) => Number(value);
const person = (slackId, name) => ({ slackId, name: name ?? null });

const page = async (sql, params, offset) => {
  const db = await adminStore.db();
  const { rows } = await db.query(`${sql} LIMIT ${PAGE_SIZE + 1} OFFSET ${Number(offset) || 0}`, params);
  return { rows: rows.slice(0, PAGE_SIZE), more: rows.length > PAGE_SIZE };
};

export function moderationTools() {
  return [
    readTool({
      name: "list_shell_adjustments",
      title: "List shell adjustments",
      description: "The history of manual shell grants and deductions, referral rewards, corrections and challenge awards across all users, newest first, filterable by user and kind. Includes who made each one and why. Read only.",
      minRole: "admin",
      input: { slackId: slackIdSchema.optional(), kind: z.enum(["manual", "referral_reward", "correction", "challenge"]).optional(), offset: offsetSchema },
      run: async (_actor, a) => {
        const { rows, more } = await page(
          `SELECT a.*, u.name AS user_name, g.name AS by_name FROM shell_adjustments a
           LEFT JOIN rsvps u ON u.slack_id = a.slack_id LEFT JOIN rsvps g ON g.slack_id = a.created_by
           WHERE ($1::text IS NULL OR a.slack_id = $1) AND ($2::text IS NULL OR a.kind = $2)
           ORDER BY a.created_at DESC, a.id DESC`,
          [a.slackId ?? null, a.kind ?? null],
          a.offset,
        );
        return {
          adjustments: rows.map((r) => ({ id: String(r.id), user: person(r.slack_id, r.user_name), amount: num(r.amount), kind: r.kind, reason: r.reason, ref: r.ref, by: person(r.created_by, r.by_name), at: iso(r.created_at) })),
          more,
        };
      },
    }),
    readTool({
      name: "list_bans",
      title: "List bans",
      description: "Bans, newest first: who, why, who banned them, and when it was lifted. Active bans only by default. Read only.",
      minRole: "admin",
      input: { includeLifted: z.boolean().optional().describe("also show lifted bans"), offset: offsetSchema },
      run: async (_actor, a) => {
        const { rows, more } = await page(
          `SELECT b.*, u.name AS user_name, g.name AS by_name, l.name AS lifted_by_name FROM bans b
           LEFT JOIN rsvps u ON u.slack_id = b.slack_id LEFT JOIN rsvps g ON g.slack_id = b.banned_by LEFT JOIN rsvps l ON l.slack_id = b.lifted_by
           WHERE $1::boolean OR b.lifted_at IS NULL ORDER BY b.at DESC, b.id DESC`,
          [a.includeLifted === true],
          a.offset,
        );
        return {
          bans: rows.map((r) => ({ id: String(r.id), user: person(r.slack_id, r.user_name), reason: r.reason, by: person(r.banned_by, r.by_name), at: iso(r.at), liftedAt: iso(r.lifted_at), liftedBy: r.lifted_by ? person(r.lifted_by, r.lifted_by_name) : null })),
          more,
        };
      },
    }),
    readTool({
      name: "list_user_flags",
      makerText: true,
      title: "List user flags",
      description: "Internal admin flags across all users, newest first. Open flags only by default; clear one with clear_user_flag. Read only.",
      minRole: "admin",
      input: { includeCleared: z.boolean().optional(), slackId: slackIdSchema.optional(), offset: offsetSchema },
      run: async (_actor, a) => {
        const { rows, more } = await page(
          `SELECT f.*, u.name AS user_name, g.name AS by_name FROM user_flags f
           LEFT JOIN rsvps u ON u.slack_id = f.slack_id LEFT JOIN rsvps g ON g.slack_id = f.created_by
           WHERE ($1::boolean OR f.cleared_at IS NULL) AND ($2::text IS NULL OR f.slack_id = $2)
           ORDER BY f.created_at DESC, f.id DESC`,
          [a.includeCleared === true, a.slackId ?? null],
          a.offset,
        );
        return {
          flags: rows.map((r) => ({ id: String(r.id), user: person(r.slack_id, r.user_name), note: r.note, by: person(r.created_by, r.by_name), at: iso(r.created_at), clearedAt: iso(r.cleared_at) })),
          more,
        };
      },
    }),
    readTool({
      name: "list_project_updates",
      makerText: true,
      title: "List project updates",
      description: "Projects that are in an update cycle (an approved project the maker shipped again for more hours): the hours already approved, the maker's update note and the current status, oldest first. Read only.",
      minRole: "admin",
      input: { offset: offsetSchema },
      run: async (_actor, a) => {
        const { rows, more } = await page(
          `SELECT p.id, p.slack_id, p.name, p.status, p.baseline_hours, p.baseline_shells, p.approved_hours, p.approved_shells, p.update_note, p.cycle, p.updated_at, u.name AS user_name
           FROM projects p LEFT JOIN rsvps u ON u.slack_id = p.slack_id WHERE p.is_update ORDER BY p.updated_at ASC, p.id ASC`,
          [],
          a.offset,
        );
        return {
          updates: rows.map((r) => ({ projectId: String(r.id), user: person(r.slack_id, r.user_name), name: r.name, status: r.status, baselineHours: num(r.baseline_hours), baselineShells: num(r.baseline_shells), approvedShells: num(r.approved_shells), cycle: r.cycle, updateNote: r.update_note, updatedAt: iso(r.updated_at) })),
          more,
        };
      },
    }),
    readTool({
      name: "list_gallery_optouts",
      makerText: true,
      title: "List gallery opt-outs",
      description: "Approved projects whose maker turned off 'show in gallery', with counts of approved projects shown and hidden. Read only.",
      minRole: "admin",
      input: { offset: offsetSchema },
      run: async (_actor, a) => {
        const db = await adminStore.db();
        const counts = await db.query("SELECT count(*) FILTER (WHERE show_in_gallery)::int AS shown, count(*) FILTER (WHERE NOT show_in_gallery)::int AS hidden FROM projects WHERE status = 'approved'");
        const { rows, more } = await page(
          `SELECT p.id, p.slack_id, p.name, p.updated_at, u.name AS user_name FROM projects p LEFT JOIN rsvps u ON u.slack_id = p.slack_id
           WHERE p.status = 'approved' AND NOT p.show_in_gallery ORDER BY p.updated_at DESC, p.id DESC`,
          [],
          a.offset,
        );
        return { shown: counts.rows[0].shown, hidden: counts.rows[0].hidden, projects: rows.map((r) => ({ projectId: String(r.id), user: person(r.slack_id, r.user_name), name: r.name, updatedAt: iso(r.updated_at) })), more };
      },
    }),
    readTool({
      name: "get_referral_settings",
      title: "Get the referral settings",
      description: "The referral rules in force: how many approved hours make a referred person active, plus the shells paid so far in referral rewards. Includes the current passive and active reward amounts. Change them with set_referral_reward. Read only.",
      minRole: "admin",
      input: {},
      run: async () => {
        const db = await adminStore.db();
        const paid = await db.query("SELECT count(*)::int AS rewards, coalesce(sum(amount), 0) AS shells FROM shell_adjustments WHERE kind = 'referral_reward'");
        const passive = await db.query("SELECT count(*)::int AS rewards, coalesce(sum(amount), 0) AS shells FROM shell_adjustments WHERE kind = 'referral_reward' AND ref LIKE 'referral-passive:%'");
        return {
          activeAfterApprovedHours: ACTIVE_REFERRAL_HOURS,
          rewards: await getReferralRewards(),
          rewardsPaid: paid.rows[0].rewards,
          shellsPaid: num(paid.rows[0].shells),
          passivePaid: { rewards: passive.rows[0].rewards, shells: num(passive.rows[0].shells) },
          activePaid: { rewards: paid.rows[0].rewards - passive.rows[0].rewards, shells: num(paid.rows[0].shells) - num(passive.rows[0].shells) },
        };
      },
    }),
    readTool({
      name: "get_order_fulfilment_note",
      sensitive: true,
      title: "Read an order's fulfilment note (secret)",
      description:
        "SECRET. Needs the tty:sensitive scope. Decrypts and returns the internal fulfilment note for one order (a code, key or tracking number). Every call is recorded in the activity log with your name before it runs. Call it only when you need that note, and don't repeat it in summaries.",
      minRole: "admin",
      input: { id: idSchema.describe("order id") },
      target: (a) => `order:${a.id}`,
      run: async (_actor, a) => {
        const { order } = await adminStore.orderDetail(a.id, { withSecret: true });
        return { orderId: order.id, hasNote: Boolean(order.fulfilmentNote), note: order.fulfilmentNote || "" };
      },
      output: (result) => pick(result, ["orderId", "hasNote", "note"]),
    }),
  ];
}
