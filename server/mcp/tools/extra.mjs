import { z } from "zod";
import { adminStore } from "../../admin-store.mjs";
import { note } from "../../admin-api.mjs";
import * as prizes from "../../admin-prizes.mjs";
import { requireOwner } from "../../owner.mjs";
import { MAX_REFERRAL_REWARD, getReferralReward, setReferralReward } from "../../settings.mjs";
import { REGIONS } from "../../../src/lib/regions.mjs";
import { idSchema, orderOutput, pick, readTool, slackIdSchema, writeTool } from "../define.mjs";

const slug = z.string().min(1).max(60).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "lowercase letters and digits separated by dashes");
const region = z.enum(REGIONS.map((r) => r.code));

const prizeFields = {
  name: z.string().max(80),
  description: z.string().max(500),
  imageUrl: z.string().max(500).describe("https URL or a site path"),
  externalUrl: z.string().max(500).nullable(),
  category: z.string().max(24).describe("lowercase letters, digits and dashes"),
  valueCents: z.number().int().min(1).describe("what the prize is worth in US cents, the shell price derives from it"),
  perKind: z.enum(["none", "dollar", "month"]),
  perDollars: z.number().int().min(1).nullable().describe("dollars per unit when perKind is dollar"),
  maxQuantity: z.number().int().min(1).max(100),
  personLimit: z.number().int().min(1).max(1000).nullable(),
  physical: z.boolean().describe("needs a shipping address"),
  active: z.boolean(),
  sortOrder: z.number().int().min(0).max(1_000_000),
};

const regionEntry = z.object({
  available: z.boolean().optional().describe("default true"),
  priceCents: z.number().int().min(1).nullable().optional().describe("override the price in this region, null for the base price"),
});

const defined = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));

export function extraTools() {
  return [
    readTool({
      name: "list_prizes",
      title: "List prizes",
      description: "Every prize in the shop including archived ones, with price inputs, limits, stock rules and per-region availability and price overrides, plus the region list and field limits. Read only.",
      minRole: "admin",
      input: {},
      run: () => prizes.listAdminPrizes(),
    }),
    readTool({
      name: "get_prize",
      title: "Get a prize",
      description: "One prize by slug with its order counts (orders, units, pending). Read only.",
      minRole: "admin",
      input: { slug },
      target: (a) => `prize:${a.slug}`,
      run: (_actor, a) => prizes.getAdminPrize(a.slug),
    }),
    writeTool({
      name: "create_prize",
      title: "Create a prize",
      description: "Adds a prize to the shop (visible immediately when active). name, category, valueCents and imageUrl are required; the slug derives from the name unless given and can't change later.",
      minRole: "admin",
      input: { slug: slug.optional(), ...Object.fromEntries(Object.entries(prizeFields).map(([key, schema]) => [key, schema.optional()])) },
      target: (a) => `prize:${a.slug ?? a.name ?? ""}`,
      run: (actor, a) => prizes.createPrize(actor, defined(a)),
    }),
    writeTool({
      name: "update_prize",
      title: "Update a prize",
      description: "Changes only the fields you give on an existing prize (price inputs, limits, text, image, order). Changing valueCents changes the shell price for new orders. Archive with archive_prize instead of setting active.",
      minRole: "admin",
      input: { slug, ...Object.fromEntries(Object.entries(prizeFields).filter(([key]) => key !== "active").map(([key, schema]) => [key, schema.optional()])) },
      target: (a) => `prize:${a.slug}`,
      run: (actor, { slug: which, ...fields }) => prizes.updatePrize(actor, which, defined(fields)),
    }),
    writeTool({
      name: "archive_prize",
      title: "Archive or restore a prize",
      description: "Hides a prize from the shop (archived true) or shows it again (archived false). Existing orders are untouched.",
      minRole: "admin",
      input: { slug, archived: z.boolean().default(true) },
      target: (a) => `prize:${a.slug}`,
      run: (actor, a) => prizes.setPrizeActive(actor, a.slug, a.archived === false),
    }),
    writeTool({
      name: "set_prize_regions",
      title: "Set prize region availability and prices",
      description: "Sets availability and price overrides per region for one prize. Give a map of region code to { available, priceCents }; available true with priceCents null removes the override. Regions: " + REGIONS.map((r) => r.code).join(", ") + ".",
      minRole: "admin",
      input: { slug, regions: z.record(region, regionEntry).describe("e.g. { \"in\": { \"available\": true, \"priceCents\": 1500 }, \"au\": { \"available\": false } }") },
      target: (a) => `prize:${a.slug}`,
      run: (actor, a) => prizes.setPrizeRegions(actor, a.slug, a.regions),
    }),
    writeTool({
      name: "reorder_prizes",
      title: "Reorder prizes",
      description: "Sets the shop order. Pass every prize slug exactly once, first to last.",
      minRole: "admin",
      input: { slugs: z.array(slug).max(500) },
      target: () => "prize:order",
      run: (actor, a) => prizes.reorderPrizes(actor, a.slugs),
    }),
    writeTool({
      name: "adjust_shells",
      title: "Adjust a user's shell balance",
      description: "Adds (positive) or removes (negative) shells on a user's balance with a required reason, as a manual adjustment or a correction. Logged. Fails for unknown users and non-zero amounts only.",
      minRole: "admin",
      input: { slackId: slackIdSchema, amount: z.number().describe("non-zero shells, at most 2 decimals"), reason: z.string().min(3).max(500), kind: z.enum(["manual", "correction"]).default("manual") },
      target: (a) => `user:${a.slackId}`,
      userOf: (a) => a.slackId,
      run: (actor, a) => adminStore.adjustShells(actor, a.slackId, { amount: a.amount, reason: note(a.reason), kind: a.kind }),
    }),
    writeTool({
      name: "ban_user",
      title: "Ban a user",
      description: "Bans a Slack user: they can't log in or use chat and lose any role. A reason is required. You can't ban yourself or an owner. Reverse with unban_user.",
      minRole: "admin",
      input: { slackId: slackIdSchema, reason: z.string().min(3).max(500) },
      target: (a) => `user:${a.slackId}`,
      userOf: (a) => a.slackId,
      run: (actor, a) => adminStore.banUser(actor, a.slackId, note(a.reason)),
    }),
    writeTool({
      name: "unban_user",
      title: "Lift a ban",
      description: "Lifts an active ban. Their role is not restored.",
      minRole: "admin",
      input: { slackId: slackIdSchema },
      target: (a) => `user:${a.slackId}`,
      userOf: (a) => a.slackId,
      run: (actor, a) => adminStore.unbanUser(actor, a.slackId),
    }),
    writeTool({
      name: "flag_user",
      title: "Flag a user",
      description: "Adds an internal note flag to a user for other admins to see. Doesn't affect the user.",
      minRole: "admin",
      input: { slackId: slackIdSchema, note: z.string().min(3).max(500) },
      target: (a) => `user:${a.slackId}`,
      userOf: (a) => a.slackId,
      run: (actor, a) => adminStore.flagUser(actor, a.slackId, note(a.note)),
    }),
    writeTool({
      name: "clear_user_flag",
      title: "Clear a user flag",
      description: "Clears one flag on a user by flag id (see get_user).",
      minRole: "admin",
      input: { slackId: slackIdSchema, flagId: idSchema },
      target: (a) => `user:${a.slackId}`,
      userOf: (a) => a.slackId,
      run: (actor, a) => adminStore.clearFlag(actor, a.slackId, a.flagId),
    }),
    writeTool({
      name: "set_order_fulfilment_note",
      title: "Set an order's fulfilment note",
      description: "Sets or clears (empty note) the internal fulfilment note on an order, such as a tracking number. The note is stored encrypted and never returned by the MCP; only whether one exists.",
      minRole: "admin",
      input: { id: idSchema.describe("order id"), note: z.string().max(4000) },
      target: (a) => `order:${a.id}`,
      auditArgs: (a) => ({ id: a.id, noteLength: a.note.length }),
      run: async (actor, a) => {
        const { order } = await adminStore.setFulfilmentNote(actor, a.id, note(a.note));
        return { order };
      },
      output: (result) => ({ order: orderOutput(result.order) }),
    }),
    readTool({
      name: "get_referral_reward",
      title: "Get the referral reward",
      description: "How many shells a referrer earns when a referred person becomes active. Read only.",
      minRole: "admin",
      input: {},
      run: async () => ({ shells: await getReferralReward(), max: MAX_REFERRAL_REWARD }),
    }),
    writeTool({
      name: "set_referral_reward",
      title: "Set the referral reward",
      description: `Sets the shells paid to a referrer when a referral becomes active (0 to ${MAX_REFERRAL_REWARD}, at most 2 decimals; 0 turns the reward off). Applies to future activations.`,
      minRole: "admin",
      input: { shells: z.number() },
      target: () => "shop:referral_reward",
      run: async (actor, a) => {
        requireOwner(actor, "set the referral reward");
        const before = await getReferralReward();
        const shells = await setReferralReward(a.shells);
        await adminStore.log(actor, "shop.referral_reward", "shop:referral_reward", null, { before, after: shells });
        return { shells, max: MAX_REFERRAL_REWARD };
      },
    }),
  ];
}
