import { z } from "zod";
import { adminStore } from "../../admin-store.mjs";
import { note } from "../../review-input.mjs";
import * as prizes from "../../admin-prizes.mjs";
import { MAX_REFERRAL_REWARD, getReferralRewards, setReferralRewards } from "../../settings.mjs";
import { REGIONS } from "../../../src/lib/regions.mjs";
import { idSchema, orderOutput, pick, readTool, slackIdSchema, writeTool } from "../define.mjs";

const slug = z.string().min(1).max(60).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "lowercase letters and digits separated by dashes");
const region = z.enum(REGIONS.map((r) => r.code));

const prizeFields = {
  name: z.string().max(80),
  description: z.string().max(500),
  imageUrl: z.string().max(500).describe("a cdn.hackclub.com URL (use upload_prize_image or the admin upload) or a legacy /prizes/ path"),
  externalUrl: z.string().max(500).nullable(),
  category: z.string().max(24).describe("lowercase letters, digits and dashes"),
  valueCents: z.number().int().min(1).describe("what the prize is worth in US cents, the shell price derives from it"),
  perKind: z.enum(["none", "dollar", "month"]),
  perDollars: z.number().int().min(1).nullable().describe("dollars per unit when perKind is dollar"),
  maxQuantity: z.number().int().min(1).max(100),
  personLimit: z.number().int().min(1).max(1000).nullable(),
  physical: z.boolean().describe("needs a shipping address"),
  active: z.boolean(),
  pinned: z.boolean().describe("listed first in every shop; makers never see that it is pinned"),
  sortOrder: z.number().int().min(0).max(1_000_000),
};

const regionEntry = z.object({
  available: z.boolean().optional().describe("default true"),
  priceCents: z.number().int().min(1).nullable().optional().describe("override the price in this region, null for the base price"),
});

const imageUrlInput = z.string().max(2000).optional().describe("public https URL of a png, jpeg, webp or gif image");
const imageDataInput = z.string().max(7_200_000).optional().describe("base64 of a png, jpeg, webp or gif image, at most 5 MB decoded");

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
      name: "upload_prize_image",
      title: "Upload a prize image to the Hack Club CDN",
      description: "Puts an image on the Hack Club CDN and returns the cdn.hackclub.com URL. Give either url (a public https image) or data (base64 of a png, jpeg, webp or gif, at most 5 MB) and an optional filename. It doesn't change any prize; use set_prize_image to upload and set in one call, or pass the returned url as imageUrl to create_prize or update_prize.",
      minRole: "admin",
      input: { url: imageUrlInput, data: imageDataInput, filename: z.string().max(100).optional() },
      target: () => "prize:image",
      auditArgs: (a) => ({ url: a.url, filename: a.filename, dataBytes: a.data ? a.data.length : undefined }),
      run: (actor, a) => prizes.uploadPrizeImageFrom(actor, defined(a)),
    }),
    writeTool({
      name: "set_prize_image",
      title: "Set a prize's image",
      description: "Uploads an image and makes it the prize's image in one call. Give one of: url (a public https image, or an existing cdn.hackclub.com URL used as is) or data (base64 png, jpeg, webp or gif, at most 5 MB) with an optional filename. Logged as a prize update.",
      minRole: "admin",
      input: { slug, url: imageUrlInput, data: imageDataInput, filename: z.string().max(100).optional() },
      target: (a) => `prize:${a.slug}`,
      auditArgs: (a) => ({ slug: a.slug, url: a.url, filename: a.filename, dataBytes: a.data ? a.data.length : undefined }),
      run: (actor, { slug: which, ...input }) => prizes.setPrizeImage(actor, which, defined(input)),
    }),
    writeTool({
      name: "set_region_prices",
      title: "Set regional prices for many prizes",
      description: "Bulk regional pricing in one transaction (all rows apply or none). rows is a list of either { slug, region, priceUsd, available } (priceUsd null or omitted uses the base value, available defaults to true) or { slug, regions: { <region>: { available, priceCents } } }. Returns the updated prize for each slug. Regions: " + REGIONS.map((r) => r.code).join(", ") + ".",
      minRole: "admin",
      input: {
        rows: z
          .array(
            z.union([
              z.object({ slug, region, priceUsd: z.number().positive().max(100000).nullable().optional(), available: z.boolean().optional() }),
              z.object({ slug, regions: z.record(region, regionEntry) }),
            ]),
          )
          .min(1)
          .max(500),
      },
      target: () => "prize:regions",
      run: async (actor, a) => ({ results: await prizes.setRegionPrices(actor, a.rows) }),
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
      description: "Sets or clears (empty note) the fulfilment note on a fulfilled order, such as a tracking number. A note can only be set once the order is fulfilled, so fulfil it with decide_order first; clearing works on any order. Refuses your own order. The note is stored encrypted and never returned by the MCP; only whether one exists.",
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
      title: "Get the referral rewards",
      description: "How many shells a referrer earns for a verified signup through their link (passive) and when the referred person reaches the active hours (active). Read only.",
      minRole: "admin",
      input: {},
      run: async () => ({ ...(await getReferralRewards()), max: MAX_REFERRAL_REWARD }),
    }),
    writeTool({
      name: "set_referral_reward",
      title: "Set the referral rewards",
      description: `Sets the shells paid to a referrer: passive when a referred person signs up through the link with a verified Hack Club identity, active when they reach the approved hours (each 0 to ${MAX_REFERRAL_REWARD}, at most 2 decimals; 0 turns that reward off). Give active, passive or both; the other stays as it is. Applies to future grants. Owners only.`,
      minRole: "admin",
      input: { active: z.number().optional(), passive: z.number().optional() },
      target: () => "shop:referral_reward",
      run: async (actor, a) => {
        const before = await getReferralRewards();
        const after = await setReferralRewards(actor, { active: a.active, passive: a.passive });
        await adminStore.log(actor, "shop.referral_reward", "shop:referral_reward", null, { before, after });
        return { ...after, max: MAX_REFERRAL_REWARD };
      },
    }),
  ];
}
