import { allows, roleFor } from "../server/roles.mjs";
import { createPersonalToken, listTokens, revokeToken } from "../server/mcp/tokens.mjs";

const [command, ...rest] = process.argv.slice(2);
const flags = Object.fromEntries(rest.filter((a) => a.startsWith("--")).map((a) => a.slice(2).split("=")));
const positional = rest.filter((a) => !a.startsWith("--"));

function usage() {
  console.error(`usage:
  mcp-token create <slackId> --name=<label> [--days=30] [--read-only] [--sensitive]
  mcp-token list [--all]
  mcp-token revoke <id>`);
  process.exit(2);
}

async function main() {
  if (command === "create") {
    const [slackId] = positional;
    if (!slackId || !flags.name) usage();
    if (!allows(await roleFor(slackId), "reviewer")) throw new Error(`${slackId} has no reviewer or admin role`);
    const sensitive = "sensitive" in flags;
    if (sensitive && "read-only" in flags) usage();
    if (sensitive && (await roleFor(slackId)) !== "admin") throw new Error(`${slackId} is not an admin, sensitive access is for admins only`);
    const scopes = "read-only" in flags ? ["tty:read"] : ["tty:read", "tty:write", ...(sensitive ? ["tty:sensitive"] : [])];
    const { token, record } = await createPersonalToken(slackId, { name: flags.name, scopes, days: flags.days ? Number(flags.days) : undefined });
    console.log(`created token ${record.id} (${record.scopes.join(" ")}), expires ${record.expiresAt}`);
    console.log(token);
  } else if (command === "list") {
    for (const t of await listTokens({ all: "all" in flags })) console.log(`${t.id}\t${t.kind}\t${t.slackId}\t${t.name}\t${t.scopes.join(",")}\t${t.active ? "active" : "inactive"}\texpires ${t.expiresAt}`);
  } else if (command === "revoke") {
    if (!positional[0]) usage();
    console.log(`revoked ${JSON.stringify(await revokeToken(positional[0], { any: true }))}`);
  } else usage();
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(`error: ${err.message}`);
    process.exit(1);
  },
);
