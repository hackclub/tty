import { hmacHex } from "../keys.mjs";
import { identityFor } from "../identity-store.mjs";
import { hackatimeStore } from "../hackatime-store.mjs";

const TIMEOUT_MS = 10_000;
const MAX_BODY = 256 * 1024;

export class IngestError extends Error {
  constructor(message, { transient = true, status = 0, code = "", field = "" } = {}) {
    super(message);
    this.transient = transient;
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

export function ingestConfig(env = process.env) {
  const url = (env.THESIS_INGEST_URL ?? "").trim().replace(/\/+$/, "");
  const secret = (env.THESIS_INGEST_SECRET ?? "").trim();
  const missing = [];
  if (!url) missing.push("THESIS_INGEST_URL");
  if (!secret) missing.push("THESIS_INGEST_SECRET");
  return { url, secret, missing };
}

export const signIngest = (secret, timestamp, body) => hmacHex(secret, `${timestamp}.${body}`);

let lastTimestamp = 0;

export function freshTimestamp(now = Date.now()) {
  lastTimestamp = Math.max(Math.floor(now / 1000), lastTimestamp + 1);
  return lastTimestamp;
}

export function signedHeaders(secret, body, now = Date.now()) {
  const timestamp = String(freshTimestamp(now));
  return { "x-ari-timestamp": timestamp, "x-ari-signature": signIngest(secret, timestamp, body) };
}

const clean = (value) => (typeof value === "string" ? value.trim() : "");
const isoSeconds = (value) => (value instanceof Date ? value : new Date(value)).toISOString().replace(/\.\d{3}Z$/, "Z");

export function makerName(identity) {
  const legal = [clean(identity?.legalFirstName), clean(identity?.legalLastName)].filter(Boolean).join(" ");
  if (clean(identity?.legalName)) return clean(identity.legalName);
  if (legal) return legal;
  return [clean(identity?.firstName), clean(identity?.lastName)].filter(Boolean).join(" ");
}

export function buildShipPayload({ project, identity, hackatimeId = null }) {
  const number = (value) => (value === null || value === undefined ? null : Number(value));
  return {
    external_id: String(project.id),
    title: project.name,
    description: project.description,
    repo_url: project.code_url,
    demo_url: project.demo_url,
    thumbnail_url: project.screenshot_url,
    track: "software",
    hackatime_projects: [...(project.hackatime_projects ?? [])],
    maker: {
      email: clean(identity?.email),
      name: makerName(identity),
      slack_id: project.slack_id,
      hackatime_id: hackatimeId === null || hackatimeId === undefined ? null : String(hackatimeId),
    },
    is_update: project.is_update === true,
    update_message: project.is_update === true ? clean(project.update_note) : "",
    shipped_at: isoSeconds(project.submitted_at ?? new Date()),
    meta: {
      project_id: String(project.id),
      tty_project_id: String(project.id),
      claimed_hours: number(project.claimed_hours),
      used_ai: typeof project.used_ai === "boolean" ? project.used_ai : null,
      ai_usage: project.ai_usage ?? "",
      challenge_slug: project.challenge_slug ?? null,
      challenge_multiplier: number(project.challenge_multiplier),
      shell_rate: number(project.shell_rate),
      pinned_sha: project.pinned_sha ?? null,
      pinned_url: project.pinned_url ?? null,
    },
  };
}

export function shipPayloadProblem(payload) {
  const required = [
    ["external_id", payload.external_id],
    ["maker.email", payload.maker.email],
    ["maker.name", payload.maker.name],
    ["maker.slack_id", payload.maker.slack_id],
    ["title", payload.title],
    ["description", payload.description],
    ["repo_url", payload.repo_url],
    ["thumbnail_url", payload.thumbnail_url],
    ["demo_url", payload.demo_url],
  ];
  const missing = required.filter(([, value]) => !clean(value)).map(([field]) => field);
  if (missing.length) return `missing ${missing.join(", ")}`;
  if (!payload.hackatime_projects.length) return "missing hackatime_projects";
  return "";
}

export async function loadShipPayload(project) {
  const identity = await identityFor(project.slack_id).catch(() => {
    throw new IngestError("couldn't read the maker's identity", { transient: true });
  });
  const stored = await hackatimeStore.get(project.slack_id).catch(() => null);
  return buildShipPayload({ project, identity, hackatimeId: stored?.hackatimeUserId ?? null });
}

async function post(config, path, body) {
  let res;
  try {
    res = await fetch(`${config.url}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...signedHeaders(config.secret, body) },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new IngestError(err?.name === "TimeoutError" ? "Thesis took too long to answer" : "couldn't reach Thesis");
  }
  const data = await res.json().catch(() => null);
  return { status: res.status, data: data && typeof data === "object" ? data : {} };
}

const errorCode = (data) => (typeof data.error === "string" ? data.error : typeof data.error?.code === "string" ? data.error.code : "");

export async function sendShip(payload, config = ingestConfig()) {
  if (config.missing.length) throw new IngestError(`not sent: ${config.missing.join(", ")} not set`);
  const body = JSON.stringify(payload);
  if (Buffer.byteLength(body) > MAX_BODY) throw new IngestError("the ship payload is too large", { transient: false });
  const { status, data } = await post(config, "", body);
  const id = typeof data.id === "string" ? data.id : null;
  if (status === 200 || status === 201 || status === 202) return { outcome: data.status === "duplicate" ? "duplicate" : "accepted", shipId: id };
  const code = errorCode(data);
  if (status === 409 && code === "already_queued") return { outcome: "already_queued", shipId: id };
  if (status === 409 && code === "permanently_rejected") return { outcome: "permanently_rejected", shipId: id };
  if (status === 422) {
    const field = typeof data.field === "string" ? data.field.replace(/[^\w.[\]-]/g, "").slice(0, 60) : "";
    throw new IngestError(`Thesis refused the ship${field ? ` (field: ${field})` : ""}`, { transient: false, status, code, field });
  }
  if (status === 401 || status === 404) throw new IngestError(`Thesis answered ${status}${code ? ` ${code.replace(/[^\w-]/g, "").slice(0, 40)}` : ""}, check THESIS_INGEST_URL and THESIS_INGEST_SECRET`, { transient: true, status, code });
  throw new IngestError(`Thesis answered ${status}`, { transient: status >= 500 || status === 429, status, code });
}

export async function withdrawShip(externalId, config = ingestConfig()) {
  if (config.missing.length) throw new IngestError(`not sent: ${config.missing.join(", ")} not set`);
  const { status, data } = await post(config, "/withdraw", JSON.stringify({ external_id: String(externalId) }));
  if (status === 200 || status === 202) return { status: "withdrawn", shipId: typeof data.id === "string" ? data.id : null };
  if (status === 404) return { status: "not_queued", shipId: null };
  throw new IngestError(`Thesis answered ${status}`, { status });
}

export async function readStatus({ shipId = null, externalId = null }, config = ingestConfig()) {
  if (config.missing.length) throw new IngestError(`not read: ${config.missing.join(", ")} not set`);
  const query = shipId ? `id=${encodeURIComponent(shipId)}` : `external_id=${encodeURIComponent(externalId)}`;
  let res;
  try {
    res = await fetch(`${config.url}/status?${query}&v=2`, {
      headers: { authorization: `Bearer ${config.secret}` },
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new IngestError("couldn't reach Thesis");
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new IngestError(`Thesis answered ${res.status}`, { status: res.status });
  const data = await res.json().catch(() => null);
  return data && typeof data === "object" ? data : null;
}
