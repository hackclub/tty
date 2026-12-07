const DEFAULT_API = "https://api.airtable.com";
const RETRYABLE = new Set([429, 500, 502, 503, 504]);
const MAX_WAIT_MS = 30_000;

export class AirtableError extends Error {
  constructor(status, type, message) {
    super(message);
    this.status = status;
    this.type = type;
  }

  get transient() {
    return this.status === 0 || RETRYABLE.has(this.status);
  }

  get missingRecord() {
    return this.status === 404 || (this.status === 422 && /does not exist|ROW_DOES_NOT_EXIST|NOT_FOUND/i.test(`${this.type} ${this.message}`));
  }
}

export const airtableApiUrl = () => (process.env.AIRTABLE_API_URL || DEFAULT_API).replace(/\/+$/, "");

export const formulaString = (value) => `'${String(value).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function waitFor(res, attempt) {
  const retryAfter = Number(res?.headers.get("retry-after"));
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(retryAfter * 1000, MAX_WAIT_MS);
  return Math.min(250 * 2 ** (attempt - 1), MAX_WAIT_MS);
}

export async function airtableRequest({ apiKey, baseId, table, recordId, method = "GET", query, body, attempts = 5, timeoutMs = 15_000, sleep = delay }) {
  const path = [baseId, table, recordId].filter(Boolean).map(encodeURIComponent).join("/");
  const url = new URL(`${airtableApiUrl()}/v0/${path}`);
  for (const [key, value] of Object.entries(query ?? {})) {
    for (const item of Array.isArray(value) ? value : [value]) url.searchParams.append(key, String(item));
  }
  const idempotent = method !== "POST";
  for (let attempt = 1; ; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (!idempotent || attempt >= attempts) throw new AirtableError(0, "NETWORK", `couldn't reach Airtable (${err?.name ?? "error"})`);
      await sleep(waitFor(null, attempt));
      continue;
    }
    if (res.ok) return res.json();
    const detail = await res.json().catch(() => null);
    const type = typeof detail?.error === "string" ? detail.error : (detail?.error?.type ?? "");
    const message = typeof detail?.error?.message === "string" ? detail.error.message : "";
    const retry = res.status === 429 || (idempotent && RETRYABLE.has(res.status));
    if (!retry || attempt >= attempts) {
      throw new AirtableError(res.status, type, `Airtable ${res.status}${type ? ` ${type}` : ""}${message ? `: ${message}` : ""}`);
    }
    await sleep(waitFor(res, attempt));
  }
}
