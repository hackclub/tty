import pg from "pg";
import { securityConfigProblems } from "./keys.mjs";
import { isSlackId } from "./slack-invite.mjs";

const BASE64_32 = (value) => /^[A-Za-z0-9+/]+={0,2}$/.test(value) && Buffer.from(value, "base64").length === 32;
const slackList = (value) => (value.split(",").map((id) => id.trim()).filter(Boolean).every((id) => isSlackId(id)) ? "" : "has an entry that isn't a Slack user ID");
const thesisSecrets = (value) =>
  value.split(",").map((part) => part.trim()).filter(Boolean).every((part) => /^[A-Za-z0-9_-]{1,32}:.{16,}$/.test(part)) ? "" : "each entry must be keyId:secret with a secret of at least 16 characters";
const flag = (value) => (["on", "off", ""].includes(value.trim().toLowerCase()) ? "" : "should be on or off");

function urlProblem(value, { https = false } = {}) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return "isn't a valid URL";
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "must be an http or https URL";
  if (https && parsed.protocol !== "https:") return "must be https";
  return "";
}

const prefixed = (prefix) => (value) => (value.startsWith(prefix) ? "" : `should start with ${prefix}`);

function variable(name, breaks, { check = () => "", optional = false, security = false } = {}) {
  return { name, breaks, check, optional, security };
}

const production = () => process.env.NODE_ENV === "production";
const hackatimeOn = (env) => Boolean((env.HACKATIME_CLIENT_ID ?? "").trim() && (env.HACKATIME_CLIENT_SECRET ?? "").trim());

export const FEATURES = [
  {
    name: "Authentication",
    variables: [
      variable("HCA_CLIENT_ID", "nobody can log in"),
      variable("HCA_CLIENT_SECRET", "nobody can log in"),
      variable("HCA_SCOPES", "login falls back to the default scopes", { optional: true }),
      variable("SESSION_SECRET", "sessions can't be signed, so login fails and chat is closed", {
        security: true,
        check: (v) => (v.length >= 32 ? "" : "must be at least 32 characters"),
      }),
      variable("APP_URL", "the OAuth redirect and links in DMs are wrong, and production refuses to start", {
        security: true,
        optional: !production(),
        check: (v) => urlProblem(v, { https: production() }),
      }),
      variable("BANNED_SLACK_IDS", "nobody is blocked", { optional: true, security: true, check: slackList }),
    ],
  },
  {
    name: "Database",
    variables: [variable("DATABASE_URL", "signups, projects, orders and the admin API don't work", { check: (v) => (/^postgres(ql)?:\/\//.test(v) ? "" : "must start with postgres:// or postgresql://") })],
  },
  {
    name: "Admin",
    variables: [variable("ADMIN_SLACK_IDS", "nobody is an owner until a role is granted in the database", { optional: true, security: true, check: slackList })],
  },
  {
    name: "Thesis admin API",
    variables: [
      variable("THESIS_ADMIN_SECRETS", "the Thesis admin API at /api/thesis/v1 answers 404", { optional: true, security: true, check: thesisSecrets }),
      variable("THESIS_ADMIN_URL", "/admin answers 404 instead of redirecting to Thesis", { optional: true, check: (v) => urlProblem(v, { https: production() }) }),
    ],
  },
  {
    name: "Hackatime",
    variables: [
      variable("HACKATIME_CLIENT_ID", "makers can't connect Hackatime, so hours can't be checked"),
      variable("HACKATIME_CLIENT_SECRET", "makers can't connect Hackatime, so hours can't be checked"),
      variable("HACKATIME_URL", "uses the default Hackatime host", { optional: true, check: (v) => urlProblem(v, { https: production() }) }),
      variable("HACKATIME_TOKEN_KEY", "Hackatime tokens are encrypted with a key derived from SESSION_SECRET", {
        optional: true,
        security: true,
        check: (v) => (BASE64_32(v) ? "" : "must be 32 bytes, base64 encoded"),
      }),
    ],
  },
  {
    name: "Prize images",
    variables: [
      variable("HACKCLUB_CDN_API_KEY", "admins can't upload prize images", {
        optional: true,
        check: (v) => (/^sk_cdn_[A-Za-z0-9_-]{8,}$/.test(v) ? "" : "doesn't look like a Hack Club CDN key (sk_cdn_...)"),
      }),
      variable("HACKCLUB_CDN_URL", "uses https://cdn.hackclub.com", { optional: true, check: (v) => urlProblem(v) }),
    ],
  },
  {
    name: "Repo checks",
    variables: [
      variable("GITHUB_TOKEN", "GitHub allows 60 API calls per hour, so under load ship checks are skipped and reviewers get flags instead", {
        optional: true,
        check: (v) => (/^(gh[pousr]_|github_pat_)[A-Za-z0-9_]{20,}$/.test(v) ? "" : "doesn't look like a GitHub token"),
      }),
    ],
  },
  {
    name: "Slack",
    variables: [
      variable("SLACK_BOT_TOKEN", "no channel invites and no review DMs (needs im:write and chat:write)", { check: prefixed("xoxb-") }),
      variable("SLACK_CHANNEL_ID", "no channel invites", { check: prefixed("C") }),
      variable("SLACK_BULLETIN_CHANNEL_ID", "logins aren't added to #tty-bulletin", { optional: true, check: prefixed("C") }),
      variable("SLACK_API_URL", "uses slack.com", { optional: true, check: (v) => urlProblem(v) }),
      variable("SLACK_SYNC", "the Slack bridge stays off", { optional: true, check: flag }),
      variable("SLACK_APP_TOKEN", "the Slack bridge can't connect", { optional: true, check: prefixed("xapp-") }),
    ],
  },
  {
    name: "Unified",
    variables: [
      variable("UNIFIED_SYNC", "approved projects wait and nothing is sent", { optional: true, check: flag }),
      variable("UNIFIED_DRY_RUN", "pushes are real when sync is on", { optional: true, check: flag }),
      variable("UNIFIED_AIRTABLE_API_KEY", "approvals can't be pushed to Unified"),
      variable("UNIFIED_AIRTABLE_BASE_ID", "approvals can't be pushed to Unified", { check: prefixed("app") }),
      variable("UNIFIED_SUBMISSIONS_TABLE_ID", "approvals can't be pushed to Unified", { check: prefixed("tbl") }),
      variable("AIRTABLE_API_URL", "uses airtable.com", { optional: true, check: (v) => urlProblem(v) }),
    ],
  },
  {
    name: "Mailing list",
    variables: [
      variable("SIGNUPS_TABLE_ID", "signups aren't added to the TTY mailing list", { optional: true, check: prefixed("tbl") }),
      variable("LOOPS_LIST_ID", "signups aren't added to the TTY mailing list", { optional: true }),
    ],
  },
  {
    name: "Review through Thesis",
    variables: [
      variable("REVIEW_PROVIDER", "projects are reviewed in tty's own review queue, through MCP", { optional: true, check: (v) => (["tty", "thesis"].includes(v.trim().toLowerCase()) ? "" : "should be tty or thesis") }),
      variable("THESIS_INGEST_URL", "ships can't be sent to Thesis", { optional: (env) => (env.REVIEW_PROVIDER ?? "").trim().toLowerCase() !== "thesis", security: true, check: (v) => urlProblem(v, { https: production() }) }),
      variable("THESIS_INGEST_SECRET", "ships can't be signed for Thesis", { optional: (env) => (env.REVIEW_PROVIDER ?? "").trim().toLowerCase() !== "thesis", security: true }),
      variable("THESIS_WEBHOOK_SECRET", "review results from Thesis are refused", { optional: (env) => (env.REVIEW_PROVIDER ?? "").trim().toLowerCase() !== "thesis", security: true }),
    ],
  },
  {
    name: "Identity encryption",
    variables: [
      variable("IDENTITY_ENCRYPTION_KEY", "addresses and emails are encrypted with a key derived from SESSION_SECRET; required in production", {
        security: true,
        optional: !production(),
        check: (v) => (BASE64_32(v) ? "" : "must be 32 bytes, base64 encoded"),
      }),
    ],
  },
  {
    name: "Thesis",
    variables: [
      variable("THESIS_SIGNING_SECRET", "the Thesis hours endpoint answers 404", {
        optional: true,
        security: true,
        check: (v) => (v.trim().length >= 32 ? "" : "must be at least 32 characters"),
      }),
    ],
  },
  {
    name: "Event dates",
    variables: [
      variable("EVENT_START_DATE", "Hackatime hours count from the start of time, and production refuses to start while Hackatime is configured", {
        optional: (env) => !hackatimeOn(env),
        check: (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v ? "" : "must be a YYYY-MM-DD date"),
      }),
    ],
  },
  {
    name: "Dev bypass",
    variables: [
      variable("DEV_USER", "nothing, it is a development login", {
        optional: true,
        security: true,
        check: () => (production() ? "must not be set in production" : ""),
      }),
      variable("HOST", "listens on loopback in development and all interfaces in production", { optional: true }),
    ],
  },
];

export function inspect(env = process.env) {
  const configProblems = securityConfigProblems(env);
  return FEATURES.map((feature) => ({
    name: feature.name,
    variables: feature.variables.map((definition) => {
      const v = { ...definition, optional: typeof definition.optional === "function" ? definition.optional(env) : definition.optional };
      const value = env[v.name] ?? "";
      if (!value.trim()) {
        const required = v.optional && v.security ? configProblems.find((problem) => problem.startsWith(`${v.name} `)) : "";
        if (required) return { name: v.name, state: "missing", optional: false, security: v.security, breaks: required, problem: "" };
        return { name: v.name, state: v.optional ? "unset" : "missing", optional: v.optional, security: v.security, breaks: v.breaks, problem: "" };
      }
      let problem = "";
      try {
        problem = v.check(value.trim());
      } catch {
        problem = "couldn't be checked";
      }
      return { name: v.name, state: problem ? "invalid" : "set", optional: v.optional, security: v.security, breaks: v.breaks, problem };
    }),
  }));
}

export async function checkDatabase(url = process.env.DATABASE_URL) {
  if (!url) return { ok: false, detail: "DATABASE_URL isn't set" };
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 2000 });
  client.on("error", () => {});
  try {
    await Promise.race([client.connect(), new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 2000))]);
    return { ok: true, detail: "reachable" };
  } catch (err) {
    return { ok: false, detail: err?.message === "timeout" ? "didn't answer within 2s" : `couldn't connect (${err?.code ?? err?.name ?? "error"})` };
  } finally {
    client.end().catch(() => {});
  }
}

export function securityProblems(env = process.env) {
  const problems = [...securityConfigProblems(env)];
  for (const feature of inspect(env)) {
    for (const v of feature.variables) {
      if (v.security && v.state === "invalid" && v.problem && !problems.some((problem) => problem.startsWith(`${v.name} `))) problems.push(`${v.name} ${v.problem}`);
    }
  }
  if (env.NODE_ENV === "production" && !(env.APP_URL ?? "").trim()) problems.push("APP_URL must be set in production");
  return [...new Set(problems)];
}

export async function report({ database = true } = {}) {
  const features = inspect();
  const db = database ? await checkDatabase() : null;
  return { features, database: db, security: securityProblems() };
}

export function summary(result) {
  const all = result.features.flatMap((f) => f.variables);
  const missing = all.filter((v) => v.state === "missing").map((v) => v.name);
  const invalid = all.filter((v) => v.state === "invalid").map((v) => v.name);
  const lines = [`env: ${all.filter((v) => v.state === "set").length} set, ${missing.length} missing, ${invalid.length} invalid (npm run doctor for details)`];
  if (missing.length) lines.push(`env: missing ${missing.join(", ")}`);
  if (invalid.length) lines.push(`env: invalid ${invalid.join(", ")}`);
  if (result.database && !result.database.ok) lines.push(`env: database ${result.database.detail}`);
  for (const problem of result.security) lines.push(`env: security: ${problem}`);
  return lines;
}

export function assertSecureForProduction() {
  if (process.env.NODE_ENV !== "production") return;
  const problems = securityProblems();
  if (process.env.DEV_USER?.trim()) problems.push("DEV_USER must not be set in production");
  if (problems.length) throw new Error(`refusing to start in production:\n- ${[...new Set(problems)].join("\n- ")}`);
}
