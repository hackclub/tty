import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { AirtableError, airtableRequest } from "./airtable.mjs";
import { appStore } from "./app-store.mjs";
import { HackatimeError, hackatimeProjectRanges } from "./hackatime.mjs";
import { json, sameOrigin } from "./http.mjs";
import { identityFor } from "./identity-store.mjs";
import { unifiedStore } from "./unified-store.mjs";

export const IDENTITY_FIELDS = {
  firstName: "First Name",
  lastName: "Last Name",
  email: "Email",
  birthday: "Birthday",
  addressLine1: "Address (Line 1)",
  addressLine2: "Address (Line 2)",
  city: "City",
  state: "State / Province",
  postalCode: "ZIP / Postal Code",
  country: "Country",
};

export const UNIFIED_FIELDS = {
  projectName: "Project Name",
  codeUrl: "Code URL",
  playableUrl: "Playable URL",
  description: "Description",
  screenshot: "Screenshot",
  submittedProjects: "Submitted Hackatime Projects",
  submittedHours: "Submitted Hackatime Hours",
  hackatimeRanges: "Justification - Hackatime Project Name(s) + Date Range(s)",
  hackatimeId: "Justification - Submitter Hackatime ID",
  technicalFeatures: "Justification - Specific Technical Features",
  deflation: "Justification - Deflation Justification",
  additional: "Justification - Additional Justification",
  hours: "Optional - Override Hours Spent",
  ageJustification: "Optional - Override Age Justification",
  duplicateJustification: "Optional - Override Duplicate Justification",
};

export const REVIEW_COLUMNS = {
  approvedHours: ["approved_hours"],
  trackedHours: ["tracked_hours", "claimed_hours"],
  deflationReason: ["deflation_reason"],
  justification: ["hours_justification", "justification", "hours_reasoning"],
  technicalNotes: ["technical_notes", "technical_features"],
  hackatimeRanges: ["hackatime_ranges"],
  hackatimeUserId: ["hackatime_user_id"],
  duplicateJustification: ["duplicate_justification"],
  ageJustification: ["age_justification"],
  additionalJustification: ["additional_justification"],
};

const MAX_ATTEMPTS = 6;
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 3 * 60 * 60_000];
const TICK_MS = 30_000;
const BATCH = 20;
const HOURS_EPSILON = 0.05;
const STILL_IMAGE = new Set(["png", "jpg", "jpeg", "webp", "avif", "heic", "heif"]);
const NOT_STILL = new Set(["gif", "mp4", "mov", "webm", "avi", "m4v", "mkv", "apng", "svg", "html", "htm", "pdf"]);

class PushError extends Error {
  constructor(message, { transient = false, cancel = false } = {}) {
    super(message);
    this.transient = transient;
    this.cancel = cancel;
  }
}

const flagOn = (value) => (value ?? "").trim().toLowerCase() === "on";
const blank = (value) => value === null || value === undefined || String(value).trim() === "";
const clean = (value) => (blank(value) ? "" : String(value).trim());
const roundHours = (value) => Math.round(Number(value) * 100) / 100;
const unifiedHours = (value) => Math.floor(roundHours(value) * 10 + 1e-9) / 10;
const formatHours = (value) => String(roundHours(value));
const toNumber = (value) => (blank(value) ? null : Number.isFinite(Number(value)) ? Number(value) : null);

export function unifiedConfig() {
  const sync = flagOn(process.env.UNIFIED_SYNC);
  const dryRun = flagOn(process.env.UNIFIED_DRY_RUN);
  const apiKey = process.env.UNIFIED_AIRTABLE_API_KEY ?? "";
  const baseId = (process.env.UNIFIED_AIRTABLE_BASE_ID ?? "").trim();
  const tableId = (process.env.UNIFIED_SUBMISSIONS_TABLE_ID ?? "").trim();
  const missing = dryRun
    ? []
    : [
        ["UNIFIED_AIRTABLE_API_KEY", apiKey],
        ["UNIFIED_AIRTABLE_BASE_ID", baseId],
        ["UNIFIED_SUBMISSIONS_TABLE_ID", tableId],
      ]
        .filter(([, value]) => !value)
        .map(([name]) => name);
  return { sync, dryRun, apiKey, baseId, tableId, missing };
}

export function waitingReason(config = unifiedConfig()) {
  if (!config.sync) return "not sent: UNIFIED_SYNC is off, so approved projects wait here";
  if (config.missing.length) return `not sent: ${config.missing.join(", ")} not set`;
  return "";
}

const blockList = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4],
]) blockList.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["2001:db8::", 32], ["64:ff9b::", 96]]) {
  blockList.addSubnet(net, prefix, "ipv6");
}

function isPublicAddress(address) {
  const family = isIP(address);
  if (!family) return false;
  const mapped = family === 6 && /^::ffff:/i.test(address) ? address.slice(7) : null;
  if (mapped && isIP(mapped) === 4) return !blockList.check(mapped, "ipv4");
  return !blockList.check(address, family === 4 ? "ipv4" : "ipv6");
}

function hostIsPublic(hostname) {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isIP(host)) return isPublicAddress(host);
  if (!host.includes(".") || host === "localhost" || /\.(localhost|local|internal|lan|home|test|invalid|example)$/.test(host)) return false;
  return true;
}

export function publicUrlProblem(raw, label) {
  const value = clean(raw);
  if (!value) return `${label} is missing`;
  let url;
  try {
    url = new URL(value);
  } catch {
    return `${label} is not a valid URL`;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return `${label} must be an http(s) URL`;
  if (url.username || url.password) return `${label} must not contain a login (user:password@)`;
  if (!hostIsPublic(url.hostname)) return `${label} must point at a public host, not ${url.hostname}`;
  return null;
}

function extensionOf(url) {
  const last = url.pathname.split("/").filter(Boolean).at(-1) ?? "";
  const dot = last.lastIndexOf(".");
  return dot > 0 ? last.slice(dot + 1).toLowerCase() : "";
}

export function screenshotUrlProblem(raw) {
  const value = clean(raw);
  if (!value) return "screenshot is missing";
  let url;
  try {
    url = new URL(value);
  } catch {
    return "screenshot must be a full https URL to an image";
  }
  if (url.protocol !== "https:") return "screenshot must be an https URL";
  const problem = publicUrlProblem(value, "screenshot");
  if (problem) return problem;
  const ext = extensionOf(url);
  if (ext === "gif") return "screenshot can't be a GIF, use a still image (png, jpg or webp)";
  if (NOT_STILL.has(ext)) return `screenshot must be a still image (png, jpg or webp), not .${ext}`;
  return null;
}

async function resolvesPublic(hostname) {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return isPublicAddress(host);
  const addresses = await lookup(host, { all: true });
  return addresses.length > 0 && addresses.every((entry) => isPublicAddress(entry.address));
}

export async function probeScreenshot(raw, { fetchImpl = fetch, resolve = resolvesPublic } = {}) {
  const problem = screenshotUrlProblem(raw);
  if (problem) return problem;
  let url = new URL(clean(raw));
  if (STILL_IMAGE.has(extensionOf(url))) return null;
  for (let hop = 0; hop < 4; hop++) {
    let ok;
    try {
      ok = await resolve(url.hostname);
    } catch {
      return `screenshot host ${url.hostname} doesn't resolve`;
    }
    if (!ok) return `screenshot must be on a public host, ${url.hostname} isn't`;
    let res;
    try {
      res = await fetchImpl(url, { method: "GET", redirect: "manual", headers: { "user-agent": "tty-unified-check", range: "bytes=0-0" }, signal: AbortSignal.timeout(5000) });
    } catch {
      return "screenshot URL couldn't be fetched";
    }
    await res.body?.cancel().catch(() => {});
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      url = new URL(res.headers.get("location"), url);
      if (url.protocol !== "https:") return "screenshot redirects to a non-https URL";
      continue;
    }
    if (!res.ok) return `screenshot URL answered ${res.status}`;
    const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (type === "image/gif") return "screenshot can't be a GIF, use a still image";
    if (!type.startsWith("image/") || type === "image/svg+xml") return `screenshot must be an image, the URL serves ${type || "an unknown type"}`;
    return null;
  }
  return "screenshot URL redirects too many times";
}

function screenshotAttachment(raw) {
  const url = new URL(clean(raw));
  const name = url.pathname.split("/").filter(Boolean).at(-1) ?? "";
  const ext = extensionOf(url);
  return [{ url: url.href, filename: STILL_IMAGE.has(ext) ? decodeURIComponent(name) : "screenshot.png" }];
}

export function normalizeRepoUrl(raw) {
  const value = clean(raw).toLowerCase();
  if (!value) return "";
  try {
    const url = new URL(value);
    return `${url.hostname.replace(/^www\./, "")}${url.pathname}`.replace(/\/+$/, "").replace(/\.git$/, "");
  } catch {
    return value.replace(/\/+$/, "").replace(/\.git$/, "");
  }
}

export function calculateAge(birthday, now = new Date()) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(clean(birthday));
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  let age = now.getUTCFullYear() - year;
  const m = now.getUTCMonth() + 1 - month;
  if (m < 0 || (m === 0 && now.getUTCDate() < day)) age -= 1;
  return age;
}

const usDate = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : `${d.getUTCMonth() + 1}/${d.getUTCDate()}/${d.getUTCFullYear()}`;
};

export async function hackatimeEvidence(slackId, names, { load = hackatimeProjectRanges } = {}) {
  let evidence;
  try {
    evidence = await load(slackId, names);
  } catch (err) {
    if (err instanceof HackatimeError) {
      throw new PushError(`Hackatime: ${err.message}; reconnect it, or write the ranges and Hackatime ID into the final review`, { transient: err.status >= 500 });
    }
    throw err;
  }
  const parts = [];
  const gaps = [];
  for (const range of evidence.ranges) {
    const first = range.first && usDate(range.first);
    const last = range.last && usDate(range.last);
    if (first && last) parts.push(`${range.name} ${first}-${last}`);
    else gaps.push(range.name);
  }
  if (gaps.length) {
    throw new PushError(
      `Hackatime gave no first and last heartbeat for ${gaps.join(", ")} since ${evidence.since ?? "the start"}, so no date range was guessed; write the ranges into the final review (name M/D/YYYY-M/D/YYYY, ...) and retry`,
    );
  }
  return { ranges: parts.join(", "), hackatimeUserId: evidence.hackatimeUserId ? String(evidence.hackatimeUserId) : "" };
}

function pick(row, columns) {
  for (const column of columns) if (row && Object.hasOwn(row, column) && !blank(row[column])) return row[column];
  return null;
}

function isFinalStage(row) {
  if (!Object.hasOwn(row, "stage")) return true;
  return ["t2", "2", "final"].includes(String(row.stage).trim().toLowerCase());
}

export async function loadFinalReview(db, projectId) {
  let rows;
  try {
    ({ rows } = await db.query(
      "SELECT * FROM project_reviews WHERE project_id = $1 AND decision = 'approved' ORDER BY created_at DESC, id DESC LIMIT 20",
      [projectId],
    ));
  } catch (err) {
    if (err?.code === "42P01" || err?.code === "42703") return null;
    throw err;
  }
  const row = rows.find(isFinalStage);
  if (!row) return null;
  const review = Object.fromEntries(Object.entries(REVIEW_COLUMNS).map(([key, columns]) => [key, pick(row, columns)]));
  return {
    ...review,
    approvedHours: toNumber(review.approvedHours),
    trackedHours: toNumber(review.trackedHours),
    reviewedAt: row.created_at instanceof Date ? row.created_at : new Date(),
  };
}

const marker = (projectId) => `(tty project #${projectId})`;

export function aiDeclaration(project) {
  if (!Object.hasOwn(project, "used_ai") && !Object.hasOwn(project, "ai_usage")) return "";
  const details = clean(project.ai_usage).replace(/\s+/g, " ").slice(0, 500);
  if (project.used_ai === false && !details) return "The maker declared that they did not use AI.";
  if (project.used_ai === true && !details) return "The maker declared AI use without details.";
  return details;
}

export function additionalJustification(input) {
  const approved = `${formatHours(input.approvedHours)} hours approved.`;
  const sections = [`Hours: ${input.trackedHours === null ? approved : `Hackatime tracked ${formatHours(input.trackedHours)} hours; ${approved}`}`];
  if (input.aiDeclaration) sections.push(`AI usage (declared by the maker): ${input.aiDeclaration}`);
  if (input.justification) sections.push(`Hours reasoning: ${input.justification}`);
  if (input.additionalJustification) sections.push(input.additionalJustification);
  sections.push(
    `Reviewed in two stages (triage, then a final review that set the hours) in tty's own review panel ${marker(input.projectId)}, approved on ${input.reviewedAt.toISOString().slice(0, 10)}. AI-assisted time counts at one third per the YSWS guidelines.`,
  );
  return sections.join("\n\n");
}

export function buildUnifiedFields({ project, review, identity, hackatimeRanges: ranges, hackatimeUserId: fetchedHackatimeId = "", duplicateOf = [], now = new Date() }) {
  const errors = [];
  for (const problem of [publicUrlProblem(project.code_url, "code URL"), publicUrlProblem(project.demo_url, "playable URL"), screenshotUrlProblem(project.screenshot_url)]) {
    if (problem) errors.push(problem);
  }
  if (blank(project.description)) errors.push("description is missing");
  if (!review) errors.push("no approved final (T2) review found for this project");
  if (!identity) errors.push("tty has no Hack Club identity for this maker; they need to log out and log in again");
  if (!review || !identity) return { errors };
  const person = { ...identity, firstName: clean(identity.firstName) || clean(identity.legalFirstName), lastName: clean(identity.lastName) || clean(identity.legalLastName) };
  const missingIdentity = Object.entries(IDENTITY_FIELDS)
    .filter(([key]) => key !== "addressLine2" && blank(person[key]))
    .map(([, name]) => name);
  if (missingIdentity.length) errors.push(`the maker's Hack Club identity is missing ${missingIdentity.join(", ")}`);
  if (person.yswsEligible === false) errors.push("Hack Club Auth says the maker is not YSWS eligible");
  else if (person.verificationStatus !== "verified") errors.push(`the maker's Hack Club identity is not verified (${person.verificationStatus || "unknown"}); they verify at auth.hackclub.com, then log in to tty again`);
  const age = calculateAge(person.birthday, now);
  const ageJustification = clean(review.ageJustification);
  if (!missingIdentity.includes(IDENTITY_FIELDS.birthday)) {
    if (age === null) errors.push("the maker's birthday isn't a date");
    else if (age < 13) errors.push("the maker is under 13, which Unified never accepts");
    else if (age > 18 && !ageJustification) errors.push("the maker is over 18 at review, so the final review needs an age justification");
  }
  const approvedHours = review.approvedHours === null ? null : unifiedHours(review.approvedHours);
  if (approvedHours === null || approvedHours <= 0) errors.push("the final review has no approved hours of at least 0.1");
  const technicalNotes = clean(review.technicalNotes);
  if (!technicalNotes) errors.push("the final review has no technical notes (Specific Technical Features is required)");
  else if (technicalNotes.toLowerCase() === clean(project.description).toLowerCase()) errors.push("the technical notes repeat the description; they must name specific technical features");
  const trackedHours = review.trackedHours;
  const deflated = trackedHours !== null && approvedHours !== null && trackedHours - approvedHours >= HOURS_EPSILON;
  const deflationReason = clean(review.deflationReason);
  if (deflated && !deflationReason) errors.push(`hours were deflated from ${formatHours(trackedHours)} to ${formatHours(approvedHours)} without a deflation reason`);
  const hackatimeUserId = clean(review.hackatimeUserId) || clean(fetchedHackatimeId);
  if (!hackatimeUserId) errors.push("no Hackatime user ID");
  if (!clean(ranges)) errors.push("no Hackatime project names and date ranges");
  const duplicateJustification = clean(review.duplicateJustification);
  if (duplicateOf.length && !duplicateJustification) {
    errors.push(`tty already approved this code URL for the same maker (project ${duplicateOf.join(", ")}), so the final review needs a duplicate/update justification`);
  }
  if (errors.length) return { errors };

  const names = [...new Set((project.hackatime_projects ?? []).map((name) => clean(name)).filter(Boolean))];
  const deflation = deflated ? `Deflated from ${formatHours(trackedHours)} hours to ${formatHours(approvedHours)} hours. ${deflationReason}` : "";
  const fields = {
    [IDENTITY_FIELDS.firstName]: person.firstName,
    [IDENTITY_FIELDS.lastName]: person.lastName,
    [IDENTITY_FIELDS.email]: clean(person.email),
    [IDENTITY_FIELDS.birthday]: clean(person.birthday).slice(0, 10),
    [IDENTITY_FIELDS.addressLine1]: clean(person.addressLine1),
    ...(clean(person.addressLine2) && { [IDENTITY_FIELDS.addressLine2]: clean(person.addressLine2) }),
    [IDENTITY_FIELDS.city]: clean(person.city),
    [IDENTITY_FIELDS.state]: clean(person.state),
    [IDENTITY_FIELDS.postalCode]: clean(person.postalCode),
    [IDENTITY_FIELDS.country]: clean(person.country),
    ...(clean(project.name) && { [UNIFIED_FIELDS.projectName]: clean(project.name) }),
    [UNIFIED_FIELDS.codeUrl]: new URL(clean(project.code_url)).href,
    [UNIFIED_FIELDS.playableUrl]: new URL(clean(project.demo_url)).href,
    [UNIFIED_FIELDS.description]: clean(project.description),
    [UNIFIED_FIELDS.screenshot]: screenshotAttachment(project.screenshot_url),
    ...(names.length && { [UNIFIED_FIELDS.submittedProjects]: names.join(", ") }),
    ...(trackedHours !== null && { [UNIFIED_FIELDS.submittedHours]: roundHours(trackedHours) }),
    [UNIFIED_FIELDS.hackatimeRanges]: clean(ranges),
    [UNIFIED_FIELDS.hackatimeId]: hackatimeUserId,
    [UNIFIED_FIELDS.technicalFeatures]: technicalNotes,
    ...(deflation && { [UNIFIED_FIELDS.deflation]: deflation }),
    [UNIFIED_FIELDS.hours]: approvedHours,
    [UNIFIED_FIELDS.additional]: additionalJustification({
      projectId: String(project.id),
      approvedHours,
      trackedHours,
      aiDeclaration: aiDeclaration(project),
      justification: clean(review.justification),
      additionalJustification: clean(review.additionalJustification),
      reviewedAt: review.reviewedAt,
    }),
    ...(age > 18 && { [UNIFIED_FIELDS.ageJustification]: ageJustification }),
    ...(duplicateJustification && { [UNIFIED_FIELDS.duplicateJustification]: duplicateJustification }),
  };
  for (const name of Object.keys(fields)) if (name.startsWith("Automation - ")) delete fields[name];
  return { fields, errors };
}

const IDENTITY_NAMES = new Set(Object.values(IDENTITY_FIELDS));

export function redactFields(fields) {
  return Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, IDENTITY_NAMES.has(name) ? "[redacted]" : value]));
}

function scrub(message, identity) {
  let out = String(message ?? "");
  for (const value of Object.values(identity ?? {})) {
    const secret = typeof value === "string" ? value.trim() : "";
    if (secret.length >= 3) out = out.split(secret).join("[redacted]");
  }
  return out;
}

async function loadProject(db, projectId) {
  const { rows } = await db.query("SELECT * FROM projects WHERE id = $1", [projectId]);
  return rows[0] ?? null;
}

async function earlierApprovals(db, project) {
  const target = normalizeRepoUrl(project.code_url);
  if (!target) return [];
  const { rows } = await db.query("SELECT id, code_url FROM projects WHERE slack_id = $1 AND id <> $2 AND status = 'approved'", [project.slack_id, project.id]);
  return rows.filter((row) => normalizeRepoUrl(row.code_url) === target).map((row) => String(row.id));
}

export async function preparePush(projectId, { now = new Date() } = {}) {
  const db = await appStore.db();
  const project = await loadProject(db, projectId);
  if (!project) throw new PushError("the project no longer exists", { cancel: true });
  if (project.status !== "approved") throw new PushError(`the project is no longer approved (status ${project.status})`, { cancel: true });
  const review = await loadFinalReview(db, projectId);
  const identity = await identityFor(project.slack_id);
  const names = [...new Set((project.hackatime_projects ?? []).map((name) => clean(name)).filter(Boolean))];
  let ranges = clean(review?.hackatimeRanges);
  let hackatimeUserId = clean(review?.hackatimeUserId);
  if (review && identity) {
    if (!ranges && !names.length) throw new PushError("the project has no Hackatime projects, and tty only sends Hackatime-tracked hours");
    if (!ranges || !hackatimeUserId) {
      const evidence = await hackatimeEvidence(project.slack_id, names);
      ranges ||= evidence.ranges;
      hackatimeUserId ||= evidence.hackatimeUserId;
    }
  }
  const duplicateOf = await earlierApprovals(db, project);
  const built = buildUnifiedFields({ project, review, identity, hackatimeRanges: ranges, hackatimeUserId, duplicateOf, now });
  if (built.errors.length) throw new PushError(scrub(`not ready for Unified: ${built.errors.join("; ")}`, identity));
  const screenshot = await probeScreenshot(project.screenshot_url);
  if (screenshot) throw new PushError(`not ready for Unified: ${screenshot}`);
  return { project, identity, fields: built.fields };
}

async function findOwnRecord(config, projectId) {
  const data = await airtableRequest({
    apiKey: config.apiKey,
    baseId: config.baseId,
    table: config.tableId,
    query: {
      filterByFormula: `FIND('${marker(projectId)}', {${UNIFIED_FIELDS.additional}})`,
      maxRecords: 2,
      "fields[]": UNIFIED_FIELDS.hours,
    },
  });
  const records = Array.isArray(data?.records) ? data.records : [];
  if (records.length > 1) throw new PushError(`the Unified table has more than one record marked ${marker(projectId)}; delete the extra one, then retry`);
  return records[0]?.id ?? null;
}

async function writeRecord(config, claim, fields) {
  const request = { apiKey: config.apiKey, baseId: config.baseId, table: config.tableId };
  let recordId = claim.recordId;
  if (recordId) {
    try {
      await airtableRequest({ ...request, method: "PATCH", body: { records: [{ id: recordId, fields }], typecast: true } });
      return { recordId, updated: true };
    } catch (err) {
      if (!(err instanceof AirtableError && err.missingRecord)) throw err;
      recordId = null;
    }
  }
  recordId = await findOwnRecord(config, claim.projectId);
  if (recordId) {
    await airtableRequest({ ...request, method: "PATCH", body: { records: [{ id: recordId, fields }], typecast: true } });
  } else {
    const created = await airtableRequest({ ...request, method: "POST", body: { records: [{ fields }], typecast: true } });
    recordId = created?.records?.[0]?.id ?? null;
    if (!recordId) throw new PushError("Airtable created no record id; retry once Airtable is healthy", { transient: true });
  }
  if (!(await unifiedStore.setRecordId(claim, recordId))) console.error(`unified: wrote record ${recordId} for project ${claim.projectId} but lost the claim; link it by hand`);
  return { recordId, updated: false };
}

function classify(err, identity) {
  if (err instanceof PushError) return { message: err.message, transient: err.transient, cancel: err.cancel };
  if (err instanceof AirtableError) return { message: scrub(err.message, identity), transient: err.transient, cancel: false };
  return { message: "unexpected error while pushing (see server logs)", transient: true, cancel: false };
}

export async function processClaim(claim, config = unifiedConfig()) {
  let identity = null;
  try {
    const prepared = await preparePush(claim.projectId);
    identity = prepared.identity;
    const payload = redactFields(prepared.fields);
    if (config.dryRun) {
      await unifiedStore.finish(claim, { status: "dry_run", error: "dry run: validated, nothing sent", payload });
      return { ok: true, dryRun: true };
    }
    if (config.missing.length) throw new PushError(`not sent: ${config.missing.join(", ")} not set`);
    const result = await writeRecord(config, claim, prepared.fields);
    await unifiedStore.finish(claim, { status: "sent", recordId: result.recordId, payload });
    return { ok: true, ...result };
  } catch (err) {
    const { message, transient, cancel } = classify(err, identity);
    if (!(err instanceof PushError) && !(err instanceof AirtableError)) console.error(`unified: push for project ${claim.projectId} failed:`, scrub(err?.stack ?? err, identity));
    if (cancel) {
      await unifiedStore.finish(claim, { status: "cancelled", error: message });
      return { ok: false, error: message };
    }
    const attempt = claim.attempts + 1;
    if (transient && attempt < MAX_ATTEMPTS) {
      const retryInMs = RETRY_DELAYS_MS[Math.min(attempt - 1, RETRY_DELAYS_MS.length - 1)];
      await unifiedStore.finish(claim, { status: "pending", error: `attempt ${attempt} failed, retrying: ${message}`, retryInMs });
    } else {
      await unifiedStore.finish(claim, { status: "failed", error: transient ? `gave up after ${attempt} attempts: ${message}` : message });
    }
    console.warn(`unified: project ${claim.projectId} push attempt ${attempt} failed`);
    return { ok: false, error: message };
  }
}

let running = null;
let again = false;
let timer = null;

async function drain() {
  do {
    again = false;
    const config = unifiedConfig();
    if (!config.sync || !process.env.DATABASE_URL) return;
    const reason = waitingReason(config);
    if (reason && !config.dryRun) {
      await unifiedStore.noteWaiting(reason);
      return;
    }
    for (let i = 0; i < BATCH; i++) {
      const claim = await unifiedStore.claimDue({ dryRun: config.dryRun });
      if (!claim) break;
      await processClaim(claim, config);
    }
  } while (again);
}

export function kickUnifiedWorker() {
  if (running) {
    again = true;
    return running;
  }
  running = drain()
    .catch((err) => console.error("unified worker failed:", err?.message ?? err))
    .finally(() => {
      running = null;
    });
  return running;
}

export function startUnifiedWorker() {
  if (timer) return;
  timer = setInterval(kickUnifiedWorker, TICK_MS);
  timer.unref();
  void kickUnifiedWorker();
}

export function stopUnifiedWorker() {
  clearInterval(timer);
  timer = null;
  return running ?? Promise.resolve();
}

export async function enqueueUnifiedPush(projectId, { client = null } = {}) {
  try {
    const row = await unifiedStore.enqueue(String(projectId), waitingReason(), client);
    if (!client) void kickUnifiedWorker();
    return row;
  } catch (err) {
    console.error(`unified: couldn't queue project ${projectId}:`, err?.message ?? err);
    return null;
  }
}

export async function cancelUnifiedPush(projectId, { client = null, reason = "approval was revoked before the push" } = {}) {
  try {
    return await unifiedStore.cancel(String(projectId), reason, client);
  } catch (err) {
    console.error(`unified: couldn't cancel project ${projectId}:`, err?.message ?? err);
    return null;
  }
}

export async function retryUnifiedPush(projectId) {
  const row = await unifiedStore.retry(String(projectId), waitingReason());
  if (row) void kickUnifiedWorker();
  return row;
}

export async function unifiedOverview() {
  const config = unifiedConfig();
  return {
    config: {
      sync: config.sync,
      dryRun: config.dryRun,
      missing: config.missing,
      waiting: waitingReason(config),
    },
    pushes: await unifiedStore.list(),
  };
}

export const unifiedPushFor = (projectId) => unifiedStore.get(String(projectId));

export function unifiedAdminRoutes({ requireAdmin }) {
  const guard = (method, handler) => async (req, res, url) => {
    if (req.method !== method) return json(res, 405, { error: "method not allowed" });
    if (!(await requireAdmin(req))) return json(res, 403, { error: "forbidden" });
    if (method !== "GET" && !sameOrigin(req)) return json(res, 403, { error: "forbidden" });
    try {
      const [status, body] = await handler(url);
      return json(res, status, body);
    } catch (err) {
      if (/DATABASE_URL/.test(err?.message ?? "")) return json(res, 503, { error: "the database isn't set up on this server" });
      console.error("unified admin api failed:", err?.message ?? err);
      return json(res, 500, { error: "something went wrong" });
    }
  };
  return {
    "/api/admin/unified": guard("GET", async () => [200, await unifiedOverview()]),
    "/api/admin/unified/retry": guard("POST", async (url) => {
      const id = url.searchParams.get("id") ?? "";
      if (!/^\d{1,18}$/.test(id)) return [400, { error: "missing or invalid id" }];
      const push = await retryUnifiedPush(id);
      return push ? [200, { push }] : [409, { error: "nothing to retry: that project has no queued push, or a push is running" }];
    }),
  };
}
