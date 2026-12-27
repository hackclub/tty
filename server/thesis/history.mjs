import { NAME_RULE } from "../rsvp-store.mjs";
import { buildShipPayload, ingestConfig, signedHeaders } from "./ingest.mjs";

export const MAX_IMPORT_LINES = 1000;
export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;

export const CHECKLIST_LABELS = [
  "Works as described",
  "Public repo with real history",
  "README explains install and run",
  "Playable URL works for anyone",
  "Screenshot is a still image",
  "Description is present and accurate",
  "Required fields are present",
  "Hackatime matches this repo",
  "Hours fit the features",
  "Justification is specific",
  "Maker was 13 to 18",
  "Not a duplicate",
  "Not excluded work",
  "No signs of fraud",
  "Open-source licence",
  "README written by the maker",
];

const PLACEHOLDER_NAME = "Hack Clubber";
const FINAL_DECISIONS = new Set(["approved", "changes", "rejected"]);

const text = (value) => (typeof value === "string" ? value.trim() : "");
const number = (value) => (value === null || value === undefined ? null : Number(value));
const iso = (value) => (value instanceof Date ? value : new Date(value)).toISOString().replace(/\.\d{3}Z$/, "Z");
const seconds = (hoursValue) => Math.max(0, Math.round(Number(hoursValue ?? 0) * 3600));

export const isSeededSlackId = (slackId) => /^UFAKE/.test(slackId ?? "");

function reviewer(row, names) {
  const slackId = text(row.reviewer_slack_id);
  return { email: "", slack_id: slackId || null, name: text(names.get(slackId)) || PLACEHOLDER_NAME };
}

export function checklistFor(stored, decision) {
  const values = stored && typeof stored === "object" ? stored : {};
  const anyTicked = CHECKLIST_LABELS.some((_, i) => values[i + 1] === true);
  return CHECKLIST_LABELS.map((label, i) => ({
    key: `item_${i + 1}`,
    label,
    result: values[i + 1] === true ? "pass" : decision === "approved" || anyTicked ? "fail" : "na",
    note: "",
    waiver: null,
  }));
}

export function parseRanges(value) {
  const pad = (n) => String(n).padStart(2, "0");
  return text(value)
    .split(/,\s*/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const match = part.match(/^(.+?)\s+(\d{1,2})\/(\d{1,2})\/(\d{4})-(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
      if (!match) return { name: part, from: null, to: null, seconds: null };
      const [, name, m1, d1, y1, m2, d2, y2] = match;
      return { name, from: `${y1}-${pad(m1)}-${pad(d1)}`, to: `${y2}-${pad(m2)}-${pad(d2)}`, seconds: null };
    });
}

export function handbookFor(row) {
  const handbook = {};
  const set = (key, value) => {
    if (text(value)) handbook[key] = text(value);
  };
  set("hackatime_projects", row.hackatime_ranges);
  set("hackatime_user_id", row.hackatime_user_id);
  set("technical_features", row.technical_notes);
  set("deflation_reason", row.deflation_reason);
  set("hours_reasoning", row.justification);
  set("additional_justification", row.additional_justification);
  set("lapse_links", row.lapse_links);
  return handbook;
}

export function t1Block(row, names) {
  return {
    stage: "t1",
    decision: row.decision,
    permanent: false,
    reviewer: reviewer(row, names),
    decided_at: iso(row.created_at),
    checklist: checklistFor(row.checklist, row.decision),
    findings_waived: [],
    note_to_maker: text(row.note_to_maker),
    internal_note: text(row.internal_note),
  };
}

export function t2Block(row, names) {
  const approved = seconds(row.approved_hours);
  const tracked = Math.max(approved, row.tracked_hours === null ? approved : seconds(row.tracked_hours));
  const features = text(row.technical_notes);
  const additional = text(row.additional_justification);
  return {
    stage: "t2",
    decision: row.decision,
    permanent: false,
    reviewer: reviewer(row, names),
    decided_at: iso(row.created_at),
    hours: {
      tracked_seconds: tracked,
      approved_seconds: approved,
      seconds_breakdown: { hackatime: approved, journals: 0, lapse: 0, program: 0 },
      ai_seconds: 0,
      ai_over_third_justified: false,
    },
    justification: {
      hackatime: { user_id: text(row.hackatime_user_id) || null, projects: parseRanges(row.hackatime_ranges) },
      lapse_links: text(row.lapse_links).split(/\s+/).filter(Boolean),
      alternate_tracking: [],
      technical_features: features ? [features] : [],
      deflation_reason: text(row.deflation_reason),
      ai_justification: "",
      duplicate_justification: text(row.duplicate_justification),
      update_justification: text(row.update_note),
      age_justification: text(row.age_justification),
      additional: additional ? [additional] : [],
    },
    handbook: handbookFor(row),
    rules: [],
    note_to_maker: text(row.note_to_maker),
    internal_note: text(row.internal_note),
  };
}

export function reviewObject(row, names) {
  const person = reviewer(row, names);
  const review = {
    note_to_maker: text(row.note_to_maker),
    reviewer: { email: person.email, slack_id: person.slack_id },
    audit_note: text(row.internal_note),
  };
  if (row.decision !== "approved") return review;
  const approved = seconds(row.approved_hours);
  const breakdown = { hackatime: approved, journals: 0, lapse: 0, program: 0 };
  return {
    ...review,
    approved_minutes: Math.round(approved / 60),
    approved_hours: Math.round(Number(row.approved_hours ?? 0) * 100) / 100,
    approved_seconds: approved,
    minutes_breakdown: { hackatime: Math.round(approved / 60), journals: 0, lapse: 0, program: 0 },
    seconds_breakdown: breakdown,
    fields: [],
    justification: handbookFor(row),
  };
}

export function shipFor(project) {
  const payload = buildShipPayload({ project, identity: null });
  return {
    title: payload.title,
    description: payload.description,
    track: payload.track,
    thumbnail_url: text(payload.thumbnail_url) || null,
    authors: [],
    repo_url: payload.repo_url,
    demo_url: text(payload.demo_url) || null,
    hackatime_projects: payload.hackatime_projects,
  };
}

export function outcomeOf(rows, project) {
  const last = rows[rows.length - 1];
  if (last.decision === "reverted") return { phase: "reverted", decision: null, permanent: false };
  if (last.stage === "t2" && last.decision === "approved") return { phase: "reviewed", decision: "approved", permanent: false };
  if (FINAL_DECISIONS.has(last.decision) && last.decision !== "approved") {
    return { phase: "reviewed", decision: last.decision, permanent: last.decision === "rejected" && project.permanently_rejected === true };
  }
  return null;
}

export function buildCycleRecord(project, cycle, rows, names) {
  const outcome = outcomeOf(rows, project);
  if (!outcome) return null;
  const last = rows[rows.length - 1];
  const latest = (stage) => [...rows].reverse().find((row) => row.stage === stage && (FINAL_DECISIONS.has(row.decision) || (stage === "t2" && row.decision === "returned")));
  const stages = [];
  const t1 = latest("t1");
  const t2 = latest("t2");
  if (t1) stages.push(t1Block(t1, names));
  if (t2) stages.push(t2Block(t2, names));
  const permanent = outcome.permanent;
  if (permanent) {
    const block = stages.find((stage) => stage.stage === (last.stage === "t1" ? "t1" : "t2"));
    if (block) block.permanent = true;
  }
  const queued = rows.filter((row) => row.stage === "t1" && row.queued_since).map((row) => new Date(row.queued_since).getTime());
  const first = new Date(rows[0].created_at).getTime();
  const submitted = Math.min(queued.length ? Math.min(...queued) : first, first);
  const externalId = String(project.id);
  return {
    external_id: externalId,
    version: cycle,
    submitted_at: iso(submitted),
    ship: shipFor(project),
    status: {
      external_id: externalId,
      version: cycle,
      phase: outcome.phase,
      decision: outcome.decision,
      stage: "final",
      permanent,
      updated_at: iso(last.created_at),
      review: outcome.decision ? reviewObject(outcome.decision === "approved" ? t2 ?? last : last, names) : null,
      stages,
      fraud: null,
    },
  };
}

export function buildProjectRecords(project, reviews, names = new Map()) {
  const byCycle = new Map();
  for (const row of reviews) {
    const cycle = Math.max(1, Number(row.cycle ?? 1));
    if (!byCycle.has(cycle)) byCycle.set(cycle, []);
    byCycle.get(cycle).push(row);
  }
  return [...byCycle.entries()]
    .sort(([a], [b]) => a - b)
    .map(([cycle, rows]) => buildCycleRecord(project, cycle, rows, names))
    .filter(Boolean);
}

export async function* exportHistory(db, { includeFake = false, batch = 200, startAfter = 0 } = {}) {
  let after = startAfter;
  for (;;) {
    const { rows: projects } = await db.query(
      `SELECT * FROM projects p WHERE p.id > $1 AND status <> 'building'
         AND EXISTS (SELECT 1 FROM project_reviews r WHERE r.project_id = p.id)
         AND ($2 OR p.slack_id !~ '^UFAKE')
       ORDER BY p.id LIMIT $3`,
      [after, includeFake, batch],
    );
    if (!projects.length) return;
    const ids = projects.map((project) => project.id);
    const { rows: reviews } = await db.query(
      "SELECT * FROM project_reviews WHERE project_id = ANY($1::bigint[]) ORDER BY project_id, created_at, id",
      [ids],
    );
    const slackIds = [...new Set(reviews.map((row) => row.reviewer_slack_id))];
    const { rows: people } = await db.query(
      "SELECT slack_id, CASE WHEN name_source = 'slack' AND name_rule = $2 THEN name END AS name FROM rsvps WHERE slack_id = ANY($1::text[])",
      [slackIds, NAME_RULE],
    );
    const names = new Map(people.map((row) => [row.slack_id, row.name]));
    const byProject = new Map();
    for (const row of reviews) {
      if (!byProject.has(String(row.project_id))) byProject.set(String(row.project_id), []);
      byProject.get(String(row.project_id)).push(row);
    }
    for (const project of projects) {
      for (const record of buildProjectRecords(project, byProject.get(String(project.id)) ?? [], names)) yield record;
    }
    after = Number(projects[projects.length - 1].id);
  }
}

export function chunkLines(lines, { maxLines = MAX_IMPORT_LINES, maxBytes = MAX_IMPORT_BYTES } = {}) {
  const chunks = [];
  let current = [];
  let size = 0;
  for (const line of lines) {
    const bytes = Buffer.byteLength(line) + 1;
    if (bytes > maxBytes) throw new Error("a record is larger than the import limit");
    if (current.length && (current.length >= maxLines || size + bytes > maxBytes)) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    current.push(line);
    size += bytes;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

export async function postHistory(lines, config = ingestConfig(), { fetchImpl = fetch, limits = {}, onAnswer = () => {} } = {}) {
  if (config.missing.length) throw new Error(`not sent: ${config.missing.join(", ")} not set`);
  const totals = { imported: 0, skipped: 0, failed: 0, errors: [] };
  let offset = 0;
  for (const chunk of chunkLines(lines, limits)) {
    const body = `${chunk.join("\n")}\n`;
    const res = await fetchImpl(`${config.url}/import`, {
      method: "POST",
      headers: { "content-type": "application/x-ndjson", ...signedHeaders(config.secret, body) },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(120_000),
    });
    const answer = await res.json().catch(() => null);
    if (!res.ok || !answer || typeof answer.imported !== "number") {
      const code = typeof answer?.error === "string" ? ` ${answer.error}` : "";
      throw new Error(`Thesis answered ${res.status}${code}`);
    }
    onAnswer(answer);
    totals.imported += answer.imported;
    totals.skipped += answer.skipped;
    totals.failed += answer.failed;
    for (const error of answer.errors ?? []) totals.errors.push({ ...error, line: error.line + offset });
    offset += chunk.length;
  }
  return totals;
}
