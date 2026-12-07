import { rsvpStore } from "../server/rsvp-store.mjs";

const PREFIX = "UFAKE";
const LIKE = `${PREFIX}%`;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function refuse(message) {
  console.error(`seed: ${message}`);
  process.exit(1);
}

if (process.env.NODE_ENV === "production") refuse("refusing to run with NODE_ENV=production");
if (!process.env.DATABASE_URL) refuse("DATABASE_URL is not set");
let host = "";
try {
  host = new URL(process.env.DATABASE_URL).hostname;
} catch {
  refuse("DATABASE_URL is not a valid URL");
}
if (!LOCAL_HOSTS.has(host)) refuse("refusing to run: DATABASE_URL does not point at localhost or 127.0.0.1");

const pool = await rsvpStore.db();
const { adminStore } = await import("../server/admin-store.mjs");
const { identityStore } = await import("../server/identity-store.mjs");
const { hackatimeStore } = await import("../server/hackatime-store.mjs");
const { getRates, rateAt } = await import("../server/rates.mjs");
const { prizeCatalog } = await import("../src/lib/prizes.mjs");
const { shellsFor } = await import("../src/lib/shells.mjs");
const db = await adminStore.db();

async function exists(table) {
  const { rows } = await db.query("SELECT to_regclass($1) AS t", [table]);
  return Boolean(rows[0].t);
}

async function clear() {
  const fakeProjects = `SELECT id FROM projects WHERE slack_id LIKE $1`;
  const steps = [
    ["project_reviews", `DELETE FROM project_reviews WHERE project_id IN (${fakeProjects}) OR reviewer_slack_id LIKE $1`],
    ["unified_pushes", `DELETE FROM unified_pushes WHERE project_id IN (${fakeProjects})`],
    ["admin_log", "DELETE FROM admin_log WHERE actor_slack_id LIKE $1 OR user_slack_id LIKE $1"],
    ["orders", "DELETE FROM orders WHERE slack_id LIKE $1"],
    ["referrals", "DELETE FROM referrals WHERE referred_slack_id LIKE $1 OR referrer_slack_id LIKE $1"],
    ["referral_codes", "DELETE FROM referral_codes WHERE slack_id LIKE $1"],
    ["identities", "DELETE FROM identities WHERE slack_id LIKE $1"],
    ["hackatime_tokens", "DELETE FROM hackatime_tokens WHERE slack_id LIKE $1"],
    ["roles", "DELETE FROM roles WHERE slack_id LIKE $1"],
    ["projects", "DELETE FROM projects WHERE slack_id LIKE $1"],
    ["rsvps", "DELETE FROM rsvps WHERE slack_id LIKE $1"],
  ];
  const removed = {};
  for (const [table, sql] of steps) {
    if (!(await exists(table))) continue;
    removed[table] = (await db.query(sql, [LIKE])).rowCount;
  }
  return removed;
}

if (process.argv.includes("--clear")) {
  console.log(`seed: removed ${JSON.stringify(await clear())}`);
  await pool.end?.();
  process.exit(0);
}
await clear();

let seed = 20261207;
const rand = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const pick = (list) => list[Math.floor(rand() * list.length)];
const chance = (p) => rand() < p;
const between = (a, b) => a + rand() * (b - a);
const quarter = (n) => Math.round(n * 4) / 4;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = Date.now();
const at = (ms) => new Date(ms);

const FIRST = ["Maya", "Sam", "Lee", "Noor", "Kai", "Ava", "Leo", "Zara", "Eli", "Ivy", "Omar", "Nia", "Theo", "Lina", "Ravi", "Mila", "Jonah", "Aisha", "Felix", "Hana", "Arjun", "Sofia", "Diego", "Yuki", "Ezra", "Priya", "Mateo", "Chloe", "Kofi", "Lucia"];
const LAST = ["Chen", "Rivera", "Park", "Haddad", "Tanaka", "Okafor", "Silva", "Novak", "Kim", "Patel", "Garcia", "Muller", "Rossi", "Nguyen", "Ahmed", "Lopez", "Sato", "Mensah", "Costa", "Singh"];
const TOPICS = ["weather", "pomodoro", "todo", "chess", "sudoku", "snake", "tetris", "markdown", "git", "notes", "rss", "music", "habit", "budget", "kanban", "dice", "wordle", "minesweeper", "pong", "clock", "calendar", "irc", "hex", "json", "regex", "matrix", "typing"];
const KINDS = ["tui", "cli", "term", "viewer", "dash", "game"];
const AI_USAGE = ["Copilot autocomplete for boilerplate.", "Asked ChatGPT to explain ANSI escape codes.", "Claude helped debug the renderer.", "Used AI for the README."];
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ0123456789";

const ids = new Set();
const fakeId = () => {
  for (;;) {
    const id = `${PREFIX}${Array.from({ length: 6 }, () => ALPHABET[Math.floor(rand() * ALPHABET.length)]).join("")}`;
    if (!ids.has(id)) return ids.add(id), id;
  }
};

const REVIEWERS = [
  ["UFAKEREV001", "Test Reviewer Ada"],
  ["UFAKEREV002", "Test Reviewer Bo"],
];
const users = REVIEWERS.map(([id, name]) => ({ id, name, at: now - 50 * DAY, reviewer: true }));
for (let i = 0; i < 240; i++) {
  const days = i > 200 ? between(0, 3) : 56 * Math.pow(rand(), 0.8);
  users.push({ id: fakeId(), name: `${pick(FIRST)} ${pick(LAST)}`, at: now - days * DAY });
}
const spammer = { id: "UFAKESPAM01", name: "Promo Pete", at: now - 20 * DAY };
users.push(spammer);
for (let i = 0; i < 10; i++) users.push({ id: fakeId(), name: i % 3 === 0 ? "Alex Smith" : `${pick(FIRST)} ${pick(LAST)}`, at: now - 11 * DAY + i * 3 * 60_000, referrer: spammer.id, idle: true });
users.sort((a, b) => a.at - b.at);
for (const u of users) await db.query("INSERT INTO rsvps (slack_id, name, sub, at) VALUES ($1, $2, $3, $4)", [u.id, u.name, `fake!${u.id}`, at(u.at)]);

const referrers = users.filter((u) => !u.idle && !u.reviewer && u.id !== spammer.id).slice(0, 90).filter(() => chance(0.25));
const heavy = referrers.slice(0, 4);
for (const u of users) {
  if (u.reviewer || u.referrer || u.id === spammer.id || !chance(0.33)) continue;
  const options = (chance(0.5) ? heavy : referrers).filter((r) => r.at < u.at - HOUR);
  if (options.length) u.referrer = pick(options).id;
}
const owners = new Set(users.filter((u) => u.referrer).map((u) => u.referrer));
let codeN = 0;
for (const owner of owners) await db.query("INSERT INTO referral_codes (code, slack_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [`fake${String(++codeN).padStart(4, "0")}`, owner]);
for (const u of users) if (u.referrer) await db.query("INSERT INTO referrals (referred_slack_id, referrer_slack_id, at) VALUES ($1, $2, $3)", [u.id, u.referrer, at(u.at + 60_000)]);

async function log(actor, action, target, user, details, when) {
  await db.query("INSERT INTO admin_log (actor_slack_id, actor_name, action, target, user_slack_id, details, at) VALUES ($1, $2, $3, $4, $5, $6, $7)", [actor[0], actor[1], action, target, user, JSON.stringify(details), at(when)]);
}

const SCREENSHOTS = ["8bitdo-controller.jpg", "aseprite.jpg", "balatro.jpg"].map((name) => `https://tty.hackclub.com/prizes/${name}`);
let screenshotCount = 0;

async function insertProject(u, p) {
  const { rows } = await db.query(
    `INSERT INTO projects (slack_id, name, description, code_url, demo_url, hackatime_projects, status, approved_hours, used_ai, ai_usage,
       submitted_at, review_stage, reviewed_at, reviewer_slack_id, maker_note, tracked_hours, created_at, updated_at, screenshot_url)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) RETURNING id`,
    [u.id, p.name, p.description, p.code, p.demo, p.hackatime, p.status, p.hours ?? 0, p.usedAi, p.aiUsage ?? "", p.submittedAt ? at(p.submittedAt) : null, p.stage ?? null, p.reviewedAt ? at(p.reviewedAt) : null, p.reviewer ?? null, p.note ?? "", p.tracked ?? null, at(p.createdAt), at(p.updatedAt ?? p.createdAt), SCREENSHOTS[screenshotCount++ % SCREENSHOTS.length]],
  );
  return String(rows[0].id);
}

async function review(projectId, u, project, r) {
  const final = r.approved != null;
  const { rows } = await db.query(
    `INSERT INTO project_reviews (project_id, stage, reviewer_slack_id, decision, tracked_hours, approved_hours, checklist, hackatime_ranges, hackatime_user_id, technical_notes,
       justification, deflation_reason, note_to_maker, internal_note, snapshot, dm_status, dm_detail, queued_since, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) RETURNING id`,
    [
      projectId,
      r.stage,
      r.reviewer[0],
      r.decision,
      r.tracked ?? null,
      r.approved ?? null,
      JSON.stringify(r.stage === "t1" && r.decision === "approved" ? Object.fromEntries(Array.from({ length: 14 }, (_, i) => [i + 1, true])) : {}),
      final ? `${project.hackatime.join(", ")} 10/3/2026-11/28/2026` : "",
      final ? String(1000 + Math.floor(rand() * 9000)) : "",
      final ? `${project.description} Custom renderer, keyboard navigation, config loading and saved state.` : "",
      final ? "Matches the tracked time and the commit history." : "",
      final && r.tracked - r.approved >= 0.05 ? "Part of the tracked time was setup and AI-assisted boilerplate." : "",
      r.note ?? "",
      r.internal ?? "",
      JSON.stringify({ name: project.name, flags: [], dismissedFlags: [] }),
      r.dm ?? null,
      r.dm === "failed" ? "conversations.open: user_not_found" : r.dm === "skipped" ? "seeded test account" : "",
      at(r.since),
      at(r.when),
    ],
  );
  await log(r.reviewer, `review.${r.stage}.${r.decision}`, `project:${projectId}`, u.id, { project: project.name, review: String(rows[0].id), ...(final && { trackedHours: r.tracked, approvedHours: r.approved }), ...(r.note && { noteToMaker: r.note }) }, r.when);
}

const balances = new Map();
const dm = () => (chance(0.08) ? "failed" : "skipped");

async function generatedProject(u, n) {
  const topic = pick(TOPICS);
  const slug = `${topic}-${pick(KINDS)}${n ? `-${n + 1}` : ""}`;
  const handle = `fake-${u.name.split(" ")[0].toLowerCase()}${Math.floor(rand() * 90 + 10)}`;
  const createdAt = Math.min(now - HOUR, u.at + between(0.2, 6) * DAY);
  const usedAi = chance(0.3);
  const p = {
    name: slug,
    description: `A ${topic} ${pick(["app", "tool", "game", "dashboard"])} for the terminal with ${pick(["vim keys", "mouse support", "themes", "live updates"])}.`,
    code: `https://github.com/${handle}/${slug}`,
    demo: `https://github.com/${handle}/${slug}/releases/tag/v1.0.0`,
    hackatime: chance(0.9) ? [slug] : [],
    usedAi,
    aiUsage: usedAi ? pick(AI_USAGE) : "",
    createdAt,
  };
  const age = now - createdAt;
  const roll = rand();
  const status = age < 1.5 * DAY ? (roll < 0.5 ? "building" : "t1") : roll < 0.3 ? "building" : roll < 0.42 ? "t1" : roll < 0.52 ? "t2" : roll < 0.6 ? "changes" : roll < 0.93 ? "approved" : "rejected";
  const submittedAt = createdAt + Math.min(age * 0.6, between(0.5, 10) * DAY);
  const t1At = submittedAt + between(2, 60) * HOUR;
  const t2At = t1At + between(3, 72) * HOUR;
  const r1 = pick(REVIEWERS);
  const r2 = pick(REVIEWERS);
  if (status === "building") return insertProject(u, { ...p, status: "building" });
  if (status === "t1" || t1At > now) return insertProject(u, { ...p, status: "submitted", stage: "t1", submittedAt: Math.min(submittedAt, now - between(0.5, 90) * HOUR), updatedAt: submittedAt });
  if (status === "t2" || t2At > now) {
    const id = await insertProject(u, { ...p, status: "submitted", stage: "t2", submittedAt, reviewedAt: t1At, reviewer: r1[0], updatedAt: t1At });
    await review(id, u, p, { stage: "t1", decision: "approved", reviewer: r1, since: submittedAt, when: t1At });
    return id;
  }
  if (status === "changes" || status === "rejected") {
    const note = status === "changes" ? pick(["Add a README with install steps.", "The playable link 404s. Publish a release with binaries."]) : pick(["This is a tutorial copy.", "The repo predates the event."]);
    const id = await insertProject(u, { ...p, status, submittedAt, reviewedAt: t1At, reviewer: r1[0], note, updatedAt: t1At });
    await review(id, u, p, { stage: "t1", decision: status, reviewer: r1, since: submittedAt, when: t1At, note, dm: dm() });
    return id;
  }
  const tracked = quarter(between(2, 30));
  const approved = quarter(chance(0.6) ? tracked : tracked * between(0.4, 0.95));
  const id = await insertProject(u, { ...p, status: "approved", hours: approved, tracked, submittedAt, reviewedAt: t2At, reviewer: r2[0], updatedAt: t2At });
  await review(id, u, p, { stage: "t1", decision: "approved", reviewer: r1, since: submittedAt, when: t1At });
  await review(id, u, p, { stage: "t2", decision: "approved", reviewer: r2, since: t1At, when: t2At, tracked, approved, dm: dm() });
  balances.set(u.id, (balances.get(u.id) ?? 0) + approved);
  return id;
}

for (const u of users) {
  if (u.reviewer || u.idle || u.id === spammer.id || !chance(0.58)) continue;
  await generatedProject(u, 0);
  if (chance(0.25)) await generatedProject(u, 1);
}

const makers = (await db.query("SELECT DISTINCT slack_id FROM projects WHERE slack_id LIKE $1", [LIKE])).rows.map((r) => r.slack_id);
for (const id of makers) {
  if (!chance(0.8)) continue;
  await hackatimeStore.save(id, { accessToken: `fake-token-${id}`, refreshToken: null, expiresAt: null, scope: "profile read", hackatimeUserId: 1000 + Math.floor(rand() * 9000) });
}
for (const u of users) {
  if (u.idle || !chance(0.6)) continue;
  const [first, last = "Test"] = u.name.split(" ");
  const complete = chance(0.85);
  await identityStore.save(u.id, {
    firstName: first,
    lastName: last,
    legalFirstName: "",
    legalLastName: "",
    email: `${first.toLowerCase()}.${last.toLowerCase()}.${u.id.toLowerCase()}@example.com`,
    phone: chance(0.6) ? "+1 555 0100" : "",
    birthday: `2010-0${Math.floor(between(1, 9))}-1${Math.floor(between(0, 9))}`,
    addressLine1: complete ? "123 Example Street" : "",
    addressLine2: "",
    city: complete ? "Testville" : "",
    state: complete ? "TS" : "",
    postalCode: complete ? "00000" : "",
    country: complete ? "US" : "",
    verificationStatus: chance(0.8) ? "verified" : "pending",
    yswsEligible: true,
  });
}

const rates = await getRates();
const catalog = prizeCatalog({ rate: rates.baseRate, baseRate: rates.baseRate });
const spent = new Map();
let orders = 0;
const approvedRows = (await db.query("SELECT slack_id, max(reviewed_at) AS last FROM projects WHERE status = 'approved' AND slack_id LIKE $1 GROUP BY slack_id", [LIKE])).rows;
for (const row of approvedRows) {
  for (let i = 0, tries = Math.floor(between(0, 4)); i < tries; i++) {
    const prize = pick(catalog);
    const when = Math.min(now - HOUR, row.last.getTime() + between(0.1, 12) * DAY);
    const rate = rateAt(rates, at(when));
    const shells = shellsFor(prize.valueCents, rate);
    if (shells > (balances.get(row.slack_id) ?? 0) - (spent.get(row.slack_id) ?? 0)) continue;
    const status = now - when < 2 * DAY ? "pending" : chance(0.8) ? "fulfilled" : chance(0.5) ? "cancelled" : "rejected";
    const { rows } = await db.query(
      "INSERT INTO orders (slack_id, prize, prize_name, quantity, hours, rate, value_cents, status, created_at) VALUES ($1, $2, $3, 1, $4, $5, $6, $7, $8) RETURNING id",
      [row.slack_id, prize.slug, prize.name, shells, rate, prize.valueCents, status, at(when)],
    );
    orders++;
    if (status === "pending" || status === "fulfilled") spent.set(row.slack_id, (spent.get(row.slack_id) ?? 0) + shells);
    if (status === "fulfilled" || status === "rejected") {
      await log(pick(REVIEWERS), status === "fulfilled" ? "order.fulfil" : "order.reject", `order:${rows[0].id}`, row.slack_id, { prize: prize.name, quantity: 1, shells, from: "pending", to: status }, when + between(2, 40) * HOUR);
    }
  }
}

await (await import("../server/roles.mjs")).team();
if (await exists("roles")) {
  await db.query("INSERT INTO roles (slack_id, role, granted_by) VALUES ($1, 'reviewer', 'seed'), ($2, 'reviewer', 'seed') ON CONFLICT (slack_id) DO NOTHING", [REVIEWERS[0][0], REVIEWERS[1][0]]);
}

const counts = (await db.query(
  `SELECT (SELECT count(*) FROM rsvps WHERE slack_id LIKE $1) AS users, (SELECT count(*) FROM projects WHERE slack_id LIKE $1) AS projects,
     (SELECT count(*) FROM project_reviews WHERE reviewer_slack_id LIKE $1) AS reviews, (SELECT count(*) FROM referrals WHERE referred_slack_id LIKE $1) AS referrals`,
  [LIKE],
)).rows[0];
console.log(`seed: added ${JSON.stringify({ ...counts, orders })}, all with Slack IDs starting ${PREFIX}. Remove with npm run seed -- --clear`);
process.exit(0);
