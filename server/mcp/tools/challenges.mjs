import { z } from "zod";
import { CHALLENGE_LIMITS, createChallenge, listChallenges, updateChallenge } from "../../challenges.mjs";
import { readTool, writeTool } from "../define.mjs";

const slug = z.string().min(1).max(60).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "lowercase letters and digits separated by dashes");
const when = z.string().max(40).describe("an ISO date and time, like 2026-12-14T00:00:00Z");

const fields = {
  title: z.string().max(CHALLENGE_LIMITS.title),
  description: z.string().max(CHALLENGE_LIMITS.description),
  multiplier: z.number().min(CHALLENGE_LIMITS.minMultiplier).max(CHALLENGE_LIMITS.maxMultiplier).describe("times the base earn rate for hours tracked in the challenge, like 1.4 (at most 2 decimals)"),
  shellsPerHour: z.number().positive().describe("alternative to multiplier: the shells an hour in the challenge earns, multiplier becomes this divided by the base rate (2 decimals)"),
  startsAt: when,
  endsAt: when.describe("projects shipped at or after this moment don't get the multiplier; it is never extended automatically"),
  active: z.boolean(),
};

const optional = (omit = []) => Object.fromEntries(Object.entries(fields).filter(([key]) => !omit.includes(key)).map(([key, schema]) => [key, schema.optional()]));
const defined = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));

export function challengeTools() {
  return [
    readTool({
      name: "list_challenges",
      makerText: true,
      title: "List challenges",
      description: "Every challenge with its multiplier and the shells per hour it earns at the current base rate, window, whether it is running right now, and how many projects entered it and shipped before the deadline. Read only.",
      minRole: "admin",
      input: {},
      run: () => listChallenges(),
    }),
    writeTool({
      name: "create_challenge",
      title: "Create a challenge",
      description:
        "Adds a challenge makers can enter from the project form before shipping. A project shipped before endsAt gets its approved hours times the multiplier credited as shells at T2 approval, recorded as a separate ledger entry; Unified always receives the real approved hours. title, startsAt, endsAt and either multiplier or shellsPerHour are required; the slug derives from the title unless given.",
      minRole: "admin",
      input: { slug: slug.optional(), ...optional() },
      target: (a) => `challenge:${a.slug ?? a.title ?? ""}`,
      run: (actor, a) => createChallenge(actor, defined(a)),
    }),
    writeTool({
      name: "update_challenge",
      title: "Update a challenge",
      description:
        "Changes only the fields you give. A multiplier change affects projects shipped afterwards, not ones that already shipped. Deadlines are never extended automatically, so moving endsAt is a deliberate decision that is logged. Set active false to close a challenge to new entries.",
      minRole: "admin",
      input: { slug, ...optional() },
      target: (a) => `challenge:${a.slug}`,
      run: (actor, { slug: which, ...rest }) => updateChallenge(actor, which, defined(rest)),
    }),
  ];
}
