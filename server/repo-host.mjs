const USER_AGENT = "tty-ship-check (+https://tty.hackclub.com)";
const TIMEOUT_MS = 8_000;
const MAX_README_READ = 64 * 1024;
const MAX_JSON_BYTES = 1024 * 1024;

export const MIN_README_BYTES = 200;

const TEST_ORIGINS = { "https://api.github.com": "github", "https://gitlab.com": "gitlab", "https://codeberg.org": "codeberg" };

export function testRewrite(url, base = process.env.NODE_ENV === "production" ? undefined : process.env.REPO_HOST_TEST_URL) {
  if (!base) return url;
  for (const [origin, name] of Object.entries(TEST_ORIGINS)) {
    if (url.startsWith(origin)) return `${base.replace(/\/+$/, "")}/${name}${url.slice(origin.length)}`;
  }
  return url;
}

export function githubAuth(url, headers) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) return headers;
  try {
    if (new URL(testRewrite(url)).origin === "https://api.github.com") return { ...headers, authorization: `Bearer ${token}` };
  } catch {
    return headers;
  }
  return headers;
}

export const repoHost = { fetch: (url, init) => fetch(testRewrite(url), init) };

const DOMAINS = { "github.com": "github", "gitlab.com": "gitlab", "codeberg.org": "codeberg" };
const WEB = { github: "https://github.com", gitlab: "https://gitlab.com", codeberg: "https://codeberg.org" };
const HOST_NAMES = { github: "GitHub", gitlab: "GitLab", codeberg: "Codeberg" };
const SEGMENT = /^[A-Za-z0-9._-]{1,100}$/;
const LICENSE_FILE = /^(licen[cs]e|copying|unlicen[cs]e)([.-][\w.-]+)?$/i;
const README_FILE = /^readme(\.[\w]+)?$/i;

export function parseRepoUrl(raw) {
  let url;
  try {
    url = new URL(String(raw ?? "").trim());
  } catch {
    return null;
  }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) return null;
  const host = DOMAINS[url.hostname.toLowerCase().replace(/^www\./, "")];
  if (!host) return null;
  let parts = url.pathname.split("/").filter(Boolean);
  const dash = parts.indexOf("-");
  if (dash >= 0) parts = parts.slice(0, dash);
  if (host !== "gitlab") parts = parts.slice(0, 2);
  if (parts.length < 2) return null;
  parts[parts.length - 1] = parts[parts.length - 1].replace(/\.git$/, "");
  if (parts.some((part) => part === "." || part === ".." || !SEGMENT.test(part))) return null;
  const path = parts.join("/");
  return { host, path, owner: parts[0], repo: parts.at(-1), web: `${WEB[host]}/${path}` };
}

export function repoKey(raw) {
  const ref = parseRepoUrl(raw);
  if (ref) return `${ref.host}:${ref.path.toLowerCase().replace(/\.git$/, "")}`;
  const value = String(raw ?? "").trim().toLowerCase();
  if (!value) return "";
  try {
    const url = new URL(value);
    return `${url.hostname.replace(/^www\./, "")}${url.pathname}`.replace(/\/+$/, "").replace(/\.git$/, "");
  } catch {
    return value.replace(/\/+$/, "").replace(/\.git$/, "");
  }
}

export function rawFileUrl(raw) {
  const value = String(raw ?? "").trim();
  let url;
  try {
    url = new URL(value);
  } catch {
    return value;
  }
  const host = DOMAINS[url.hostname.toLowerCase().replace(/^www\./, "")];
  if (!host || url.protocol !== "https:" || url.username || url.password || url.port) return value;
  const github = host === "github" && /^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/([^/]+\/.+)$/.exec(url.pathname);
  if (github) return `https://raw.githubusercontent.com/${github[1]}/${github[2]}/${github[3]}`;
  const path = host === "gitlab" ? url.pathname.replace("/-/blob/", "/-/raw/") : host === "codeberg" ? url.pathname.replace(/^(\/[^/]+\/[^/]+)\/src\/(branch|tag|commit)\//, "$1/raw/$2/") : url.pathname;
  return path === url.pathname ? value : `${url.origin}${path}`;
}

export const hostName = (host) => HOST_NAMES[host] ?? host;

export function commitUrl(ref, sha) {
  if (!ref || !sha) return null;
  return ref.host === "gitlab" ? `${ref.web}/-/commit/${sha}` : `${ref.web}/commit/${sha}`;
}

async function readCapped(res, max) {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => {});
    return { text: "", bytes: declared, truncated: true };
  }
  if (!res.body) return { text: "", bytes: 0, truncated: false };
  const reader = res.body.getReader();
  const chunks = [];
  let bytes = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > max) {
      chunks.push(value.subarray(0, value.length - (bytes - max)));
      bytes = max;
      truncated = true;
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
  }
  return { text: Buffer.concat(chunks).toString("utf8"), bytes, truncated };
}

function isRateLimited(res) {
  if (res.status === 429) return true;
  if (res.status !== 403) return false;
  return res.headers.get("x-ratelimit-remaining") === "0" || res.headers.has("retry-after");
}

async function call(url, { accept = "application/json", raw = false } = {}) {
  const headers = githubAuth(url, { "user-agent": USER_AGENT, accept });
  try {
    const res = await repoHost.fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status === 404 || (res.status === 401 && url.startsWith("https://api.github.com"))) {
      await res.body?.cancel().catch(() => {});
      return { state: "missing" };
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      if (isRateLimited(res)) return { state: "rate_limited", status: res.status };
      return { state: "unavailable", status: res.status };
    }
    const read = await readCapped(res, raw ? MAX_README_READ : MAX_JSON_BYTES);
    if (raw) return { state: "ok", text: read.text, bytes: read.bytes, truncated: read.truncated };
    if (read.truncated) return { state: "unavailable" };
    return { state: "ok", body: JSON.parse(read.text) };
  } catch {
    return { state: "unavailable" };
  }
}

const enc = encodeURIComponent;

const ADAPTERS = {
  github: {
    info: (ref) => `https://api.github.com/repos/${ref.owner}/${ref.repo}`,
    read: (body) => ({ isPrivate: body.private === true || body.visibility === "private", branch: body.default_branch, license: body.license?.spdx_id && body.license.spdx_id !== "NOASSERTION" ? body.license.spdx_id : body.license?.name ?? null }),
    branch: (ref, branch) => `https://api.github.com/repos/${ref.owner}/${ref.repo}/branches/${enc(branch)}`,
    sha: (body) => body.commit?.sha,
    root: (ref, branch) => `https://api.github.com/repos/${ref.owner}/${ref.repo}/contents?ref=${enc(branch)}`,
    files: (body) => (Array.isArray(body) ? body.filter((e) => e.type === "file").map((e) => ({ name: e.name, size: e.size })) : null),
    rawFile: () => null,
  },
  gitlab: {
    info: (ref) => `https://gitlab.com/api/v4/projects/${enc(ref.path)}?license=true`,
    read: (body) => ({ isPrivate: body.visibility !== undefined && body.visibility !== "public", branch: body.default_branch, license: body.license?.name ?? body.license?.nickname ?? null }),
    branch: (ref, branch) => `https://gitlab.com/api/v4/projects/${enc(ref.path)}/repository/branches/${enc(branch)}`,
    sha: (body) => body.commit?.id,
    root: (ref, branch) => `https://gitlab.com/api/v4/projects/${enc(ref.path)}/repository/tree?ref=${enc(branch)}&per_page=100`,
    files: (body) => (Array.isArray(body) ? body.filter((e) => e.type === "blob").map((e) => ({ name: e.name, size: undefined })) : null),
    rawFile: (ref, branch, name) => `https://gitlab.com/api/v4/projects/${enc(ref.path)}/repository/files/${enc(name)}/raw?ref=${enc(branch)}`,
  },
  codeberg: {
    info: (ref) => `https://codeberg.org/api/v1/repos/${ref.owner}/${ref.repo}`,
    read: (body) => ({ isPrivate: body.private === true, branch: body.default_branch, license: null }),
    branch: (ref, branch) => `https://codeberg.org/api/v1/repos/${ref.owner}/${ref.repo}/branches/${enc(branch)}`,
    sha: (body) => body.commit?.id,
    root: (ref, branch) => `https://codeberg.org/api/v1/repos/${ref.owner}/${ref.repo}/contents?ref=${enc(branch)}`,
    files: (body) => (Array.isArray(body) ? body.filter((e) => e.type === "file").map((e) => ({ name: e.name, size: e.size })) : null),
    rawFile: () => null,
    licenses: (ref) => `https://codeberg.org/api/v1/repos/${ref.owner}/${ref.repo}/licenses`,
  },
};

async function readmeBytes(adapter, ref, branch, entry) {
  if (Number.isFinite(entry.size)) return entry.size;
  const url = adapter.rawFile(ref, branch, entry.name);
  if (!url) return null;
  const file = await call(url, { accept: "text/plain", raw: true });
  return file.state === "ok" ? file.bytes : null;
}

const INSPECT_TTL_MS = 60_000;
const INSPECT_MAX_ENTRIES = 500;
const inspected = new Map();

export const clearInspectCache = () => inspected.clear();

export async function cachedInspectRepo(codeUrl) {
  const key = repoKey(codeUrl);
  const now = Date.now();
  const hit = key ? inspected.get(key) : null;
  if (hit && hit.expires > now) return hit.result;
  const result = await inspectRepo(codeUrl);
  if (key && (result.state === "ok" || result.state === "missing")) {
    if (inspected.size >= INSPECT_MAX_ENTRIES) {
      for (const [k, v] of inspected) if (v.expires <= now) inspected.delete(k);
      if (inspected.size >= INSPECT_MAX_ENTRIES) inspected.delete(inspected.keys().next().value);
    }
    inspected.set(key, { result, expires: now + INSPECT_TTL_MS });
  }
  return result;
}

export async function inspectRepo(codeUrl) {
  const ref = parseRepoUrl(codeUrl);
  if (!ref) return { state: "unsupported", ref: null };
  const adapter = ADAPTERS[ref.host];
  const info = await call(adapter.info(ref));
  if (info.state !== "ok") return { state: info.state, ref };
  const meta = adapter.read(info.body);
  if (meta.isPrivate) return { state: "missing", ref };
  const branch = typeof meta.branch === "string" && meta.branch ? meta.branch : null;
  const result = { state: "ok", ref, branch, sha: null, url: null, license: { ok: meta.license ? true : null, name: meta.license }, readme: { ok: null, bytes: null } };
  if (!branch) return result;
  const [head, root, licenses] = await Promise.all([
    call(adapter.branch(ref, branch)),
    call(adapter.root(ref, branch)),
    adapter.licenses && !meta.license ? call(adapter.licenses(ref)) : null,
  ]);
  if ([head, root, licenses].some((part) => part?.state === "rate_limited")) return { state: "rate_limited", ref };
  const sha = head.state === "ok" ? adapter.sha(head.body) : null;
  if (typeof sha === "string" && /^[0-9a-f]{7,64}$/i.test(sha)) {
    result.sha = sha.toLowerCase();
    result.url = commitUrl(ref, result.sha);
  }
  const listed = root.state === "ok" ? adapter.files(root.body) : null;
  const named = licenses?.state === "ok" && Array.isArray(licenses.body) && licenses.body.length ? String(licenses.body[0]) : null;
  if (named) result.license = { ok: true, name: named };
  if (listed) {
    const file = listed.find((entry) => LICENSE_FILE.test(entry.name));
    if (file && !result.license.ok) result.license = { ok: true, name: file.name };
    else if (!file && !result.license.ok) result.license = { ok: false, name: null };
    const readme = listed.find((entry) => README_FILE.test(entry.name));
    if (!readme) result.readme = { ok: false, bytes: 0 };
    else {
      const bytes = await readmeBytes(adapter, ref, branch, readme);
      result.readme = bytes === null ? { ok: null, bytes: null } : { ok: bytes >= MIN_README_BYTES, bytes };
    }
  }
  return result;
}

export const BUSY_MESSAGE = "GitHub is busy, try again in a few minutes";

export function shipProblems(result) {
  if (result.state === "rate_limited") return { refuse: [], unavailable: true, busy: true };
  if (result.state === "unsupported") return { refuse: ["a public code repo on GitHub, GitLab or Codeberg"], unavailable: false };
  if (result.state === "missing") return { refuse: [`a public code repo (${hostName(result.ref.host)} says ${result.ref.web} doesn't exist or isn't public)`], unavailable: false };
  if (result.state === "unavailable") return { refuse: [], unavailable: true };
  const refuse = [];
  if (result.license.ok === false) refuse.push("an open-source licence (add a LICENSE file at the root of the repo)");
  if (result.readme.ok === false) {
    refuse.push(result.readme.bytes === 0 ? "a README at the root of the repo" : `a README with real content (yours has ${result.readme.bytes} bytes, at least ${MIN_README_BYTES} are needed)`);
  }
  return { refuse, unavailable: result.sha === null || result.license.ok === null || result.readme.ok === null };
}

export function shipMessage(refuse) {
  return `can't ship yet, it needs ${refuse.join(" and ")}`;
}

export function repoRecord(result, problems) {
  if (result.state !== "ok") return { unavailable: true, state: result.state, host: result.ref?.host ?? null, checkedAt: new Date().toISOString() };
  return {
    unavailable: problems.unavailable,
    state: "ok",
    host: result.ref.host,
    branch: result.branch,
    license: result.license.ok,
    licenseName: result.license.name,
    readmeOk: result.readme.ok,
    readmeBytes: result.readme.bytes,
    checkedAt: new Date().toISOString(),
  };
}
