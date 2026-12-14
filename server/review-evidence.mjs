import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { HackatimeError, hackatimeHours, hackatimeProjectRanges, hackatimeStartDate, hackatimeWindowSeconds } from "./hackatime.mjs";
import { guardedLookup as pinnedLookup, isPublicAddress } from "./safe-fetch.mjs";
import { githubAuth, inspectRepo, repoKey, testRewrite } from "./repo-host.mjs";

const CACHE_MS = 10 * 60_000;
const CHECK_TIMEOUT_MS = 5_000;
const MAX_BYTES = 64 * 1024;
const MAX_REDIRECTS = 3;
const MAX_COMMITS = 300;
const MAX_README = 200 * 1024;
const USER_AGENT = "tty-admin-review (+https://tty.hackclub.com)";
const SLOW_HOSTS = [".onrender.com", ".streamlit.app"];
const VIDEO_HOSTS = ["youtube.com", "youtu.be", "vimeo.com", "loom.com"];

const guardedLookup = pinnedLookup();

export function publicHttpUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !isPublicAddress(host)) return null;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) return null;
  return url;
}

function requestOnce(url, signal) {
  return new Promise((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    const req = client.request(
      url,
      { method: "GET", agent: false, lookup: guardedLookup, signal, headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml,*/*;q=0.8" } },
      (res) => {
        let size = 0;
        res.on("data", (chunk) => {
          size += chunk.length;
          if (size >= MAX_BYTES) res.destroy();
        });
        const done = () => resolve({ status: res.statusCode ?? 0, headers: res.headers, bytes: size });
        res.on("end", done);
        res.on("close", done);
        res.on("error", done);
      },
    );
    req.on("error", reject);
    req.end();
  });
}

export async function checkUrl(raw) {
  const started = Date.now();
  let url = publicHttpUrl(raw);
  if (!url) return { ok: false, url: raw, error: "not a public http(s) URL", ms: 0, redirects: [] };
  const signal = AbortSignal.timeout(CHECK_TIMEOUT_MS);
  const redirects = [];
  try {
    for (let hop = 0; ; hop++) {
      const res = await requestOnce(url, signal);
      const location = res.headers.location;
      if (res.status >= 300 && res.status < 400 && location) {
        if (hop >= MAX_REDIRECTS) return { ok: false, url: raw, finalUrl: url.href, status: res.status, error: "too many redirects", ms: Date.now() - started, redirects };
        const next = publicHttpUrl(new URL(location, url).href);
        if (!next) return { ok: false, url: raw, finalUrl: url.href, status: res.status, error: "redirects to a private or non-http address", ms: Date.now() - started, redirects };
        redirects.push(next.href);
        url = next;
        continue;
      }
      return {
        ok: res.status >= 200 && res.status < 400,
        url: raw,
        finalUrl: url.href,
        status: res.status,
        contentType: String(res.headers["content-type"] ?? "").split(";")[0].trim() || null,
        ms: Date.now() - started,
        redirects,
      };
    }
  } catch (err) {
    const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
    const error = timedOut ? `no response within ${CHECK_TIMEOUT_MS / 1000}s` : err?.code === "EPRIVATE" ? err.message : err?.code === "ENOTFOUND" ? "domain doesn't resolve" : err?.message || "request failed";
    return { ok: false, url: raw, finalUrl: url.href, error, ms: Date.now() - started, redirects };
  }
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TIMEOUT_MS = 8_000;
const IMAGE_SIGNATURES = {
  "image/png": (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  "image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/webp": (b) => b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP",
  "image/avif": (b) => b.toString("latin1", 4, 12) === "ftypavif",
};

function imageOnce(url, signal) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      { method: "GET", agent: false, lookup: guardedLookup, signal, headers: { "user-agent": USER_AGENT, accept: "image/png,image/jpeg,image/webp,image/avif" } },
      (res) => {
        const status = res.statusCode ?? 0;
        const type = String(res.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
        if (status >= 300 && status < 400) {
          res.resume();
          return resolve({ status, location: res.headers.location ?? null });
        }
        if (status !== 200) {
          res.resume();
          return resolve({ status, error: `the image URL answered ${status}` });
        }
        if (!IMAGE_SIGNATURES[type]) {
          res.resume();
          return resolve({ status, error: `the URL serves ${type || "an unknown type"}, not a png, jpg, webp or avif image` });
        }
        if (Number(res.headers["content-length"]) > MAX_IMAGE_BYTES) {
          res.destroy();
          return resolve({ status, error: "the image is larger than 5 MB" });
        }
        const chunks = [];
        let size = 0;
        res.on("data", (chunk) => {
          size += chunk.length;
          if (size > MAX_IMAGE_BYTES) {
            res.destroy();
            resolve({ status, error: "the image is larger than 5 MB" });
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          const body = Buffer.concat(chunks);
          resolve(IMAGE_SIGNATURES[type](body) ? { status, type, body } : { status, error: "the file isn't the image type it claims to be" });
        });
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end();
  });
}

export async function fetchImage(raw) {
  let url = publicHttpUrl(raw);
  if (!url || url.protocol !== "https:") return { error: "the screenshot isn't a public https URL" };
  const signal = AbortSignal.timeout(IMAGE_TIMEOUT_MS);
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const res = await imageOnce(url, signal);
      if (!res.location) return res;
      const next = publicHttpUrl(new URL(res.location, url).href);
      if (!next || next.protocol !== "https:") return { error: "the screenshot redirects to a private or non-https address" };
      url = next;
    }
    return { error: "the screenshot redirects too many times" };
  } catch (err) {
    const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
    return { error: timedOut ? "the image didn't load within 8s" : err?.code === "EPRIVATE" ? err.message : "couldn't fetch the image" };
  }
}

export function normaliseRepoUrl(raw) {
  return repoKey(raw);
}

function pageKey(raw) {
  if (!raw) return "";
  try {
    const url = new URL(raw.trim());
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    const pathname = url.pathname.toLowerCase().replace(/\/+$/, "").replace(/\.git$/, "");
    return `${host}${pathname}`;
  } catch {
    return raw.trim().toLowerCase().replace(/\/+$/, "").replace(/\.git$/, "");
  }
}

export function githubRepo(raw) {
  try {
    const url = new URL(raw);
    if (url.hostname.toLowerCase().replace(/^www\./, "") !== "github.com") return null;
    const [owner, repo] = url.pathname.split("/").filter(Boolean);
    if (!owner || !repo || !/^[A-Za-z0-9-]{1,39}$/.test(owner) || !/^[A-Za-z0-9._-]{1,100}$/.test(repo)) return null;
    return { owner, repo: repo.replace(/\.git$/, "") };
  } catch {
    return null;
  }
}

async function github(path, { raw = false } = {}) {
  const url = `https://api.github.com${path}`;
  const headers = githubAuth(url, { "user-agent": USER_AGENT, accept: raw ? "application/vnd.github.raw" : "application/vnd.github+json", "x-github-api-version": "2022-11-28" });
  const res = await fetch(testRewrite(url), { headers, signal: AbortSignal.timeout(8_000) });
  const limited = (res.status === 403 || res.status === 429) && res.headers.get("x-ratelimit-remaining") === "0";
  return { res, limited };
}

async function githubEvidence(owner, repo) {
  const base = `/repos/${owner}/${repo}`;
  const meta = await github(base);
  if (meta.limited) return { host: "github", status: "rate_limited", owner, repo };
  if (meta.res.status === 404 || meta.res.status === 401 || meta.res.status === 403) {
    return { host: "github", status: "unreachable", httpStatus: meta.res.status, owner, repo };
  }
  if (!meta.res.ok) return { host: "github", status: "error", httpStatus: meta.res.status, owner, repo };
  const info = await meta.res.json();

  const [readme, release, commits] = await Promise.all([
    github(`${base}/readme`, { raw: true }).then(async ({ res, limited }) => {
      if (limited) return { status: "rate_limited" };
      if (res.status === 404) return { status: "missing" };
      if (!res.ok) return { status: "error" };
      const text = await res.text();
      return { status: "ok", text: text.slice(0, MAX_README), truncated: text.length > MAX_README };
    }),
    github(`${base}/releases/latest`).then(async ({ res }) => {
      if (!res.ok) return null;
      const r = await res.json();
      return {
        tag: r.tag_name ?? "",
        name: r.name ?? "",
        url: r.html_url ?? "",
        publishedAt: r.published_at ?? null,
        assets: (r.assets ?? []).map((a) => ({ name: a.name, size: a.size, downloads: a.download_count })),
      };
    }),
    (async () => {
      const list = [];
      let limited = false;
      for (let page = 1; page <= MAX_COMMITS / 100; page++) {
        const { res, limited: hit } = await github(`${base}/commits?per_page=100&page=${page}`);
        if (hit) {
          limited = true;
          break;
        }
        if (!res.ok) break;
        const batch = await res.json();
        if (!Array.isArray(batch)) break;
        for (const c of batch) {
          list.push({
            sha: String(c.sha ?? "").slice(0, 7),
            date: c.commit?.author?.date ?? c.commit?.committer?.date ?? null,
            message: String(c.commit?.message ?? "").split("\n")[0].slice(0, 200),
            author: c.author?.login ?? c.commit?.author?.name ?? "",
          });
        }
        if (batch.length < 100) break;
      }
      return { list, limited };
    })(),
  ]);

  const dates = commits.list.map((c) => c.date).filter(Boolean).sort();
  const days = {};
  for (const d of dates) days[d.slice(0, 10)] = (days[d.slice(0, 10)] ?? 0) + 1;
  return {
    host: "github",
    status: "ok",
    owner,
    repo,
    url: info.html_url,
    visibility: info.visibility ?? (info.private ? "private" : "public"),
    fork: Boolean(info.fork),
    archived: Boolean(info.archived),
    description: info.description ?? "",
    license: info.license?.spdx_id && info.license.spdx_id !== "NOASSERTION" ? info.license.spdx_id : info.license?.name ?? null,
    createdAt: info.created_at ?? null,
    pushedAt: info.pushed_at ?? null,
    defaultBranch: info.default_branch ?? "main",
    language: info.language ?? null,
    commitCount: commits.list.length,
    commitsTruncated: commits.list.length >= MAX_COMMITS,
    commitsLimited: commits.limited,
    firstCommit: dates[0] ?? null,
    lastCommit: dates.at(-1) ?? null,
    commits: commits.list,
    commitDays: days,
    release,
    readme,
  };
}

function packageRef(raw) {
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    if (host === "npmjs.com" && parts[0] === "package" && parts[1]) {
      const name = parts[1].startsWith("@") && parts[2] ? `${parts[1]}/${parts[2]}` : parts[1];
      return { registry: "npm", name };
    }
    if (host === "pypi.org" && parts[0] === "project" && parts[1]) return { registry: "pypi", name: parts[1] };
    if (host === "crates.io" && parts[0] === "crates" && parts[1]) return { registry: "crates", name: parts[1] };
  } catch {}
  return null;
}

async function packageEvidence(ref) {
  const endpoints = {
    npm: `https://registry.npmjs.org/${encodeURIComponent(ref.name).replace(/^%40/, "@")}`,
    pypi: `https://pypi.org/pypi/${encodeURIComponent(ref.name)}/json`,
    crates: `https://crates.io/api/v1/crates/${encodeURIComponent(ref.name)}`,
  };
  try {
    const res = await fetch(endpoints[ref.registry], {
      headers: { "user-agent": USER_AGENT, accept: ref.registry === "npm" ? "application/vnd.npm.install-v1+json" : "application/json" },
      signal: AbortSignal.timeout(6_000),
    });
    if (res.status === 404) return { ...ref, found: false };
    if (!res.ok) return { ...ref, found: null, error: `registry answered ${res.status}` };
    const body = await res.json();
    if (ref.registry === "npm") return { ...ref, found: true, version: body["dist-tags"]?.latest ?? null, updatedAt: body.modified ?? null };
    if (ref.registry === "pypi") {
      const files = body.urls ?? [];
      return { ...ref, found: true, version: body.info?.version ?? null, updatedAt: files[0]?.upload_time_iso_8601 ?? null };
    }
    return { ...ref, found: true, version: body.crate?.max_version ?? null, updatedAt: body.crate?.updated_at ?? null };
  } catch (err) {
    return { ...ref, found: null, error: err?.name === "TimeoutError" ? "registry timed out" : "registry request failed" };
  }
}

const HACKATIME_PROBLEMS = {
  not_connected: "The maker hasn't connected Hackatime to tty.",
  not_configured: "Hackatime isn't set up on this server (HACKATIME_CLIENT_ID and HACKATIME_CLIENT_SECRET).",
};

async function challengeSeconds(project) {
  const challenge = project.challenge;
  if (!(project.challengeMultiplier > 1) || !challenge?.startsAt || !challenge.endsAt) return null;
  const to = new Date(Math.min(new Date(challenge.endsAt).getTime(), new Date(project.submittedAt ?? Date.now()).getTime()));
  try {
    return await hackatimeWindowSeconds(project.user.slackId, project.hackatimeProjects, { from: new Date(challenge.startsAt), to });
  } catch {
    return null;
  }
}

async function hackatimeEvidence(project) {
  const since = hackatimeStartDate();
  const empty = { since, projects: [], totalSeconds: 0, hackatimeUserId: null };
  if (!project.hackatimeProjects.length) return { status: "none", ...empty };
  if (project.user.slackId.startsWith("UFAKE")) return { status: "unavailable", ...empty, error: "Seeded test account, so Hackatime is not asked." };
  try {
    const found = await hackatimeHours(project.user.slackId, project.hackatimeProjects);
    if (!found.connected) return { status: "not_connected", ...empty, error: HACKATIME_PROBLEMS.not_connected };
    const [ranges, windowSeconds] = await Promise.all([hackatimeProjectRanges(project.user.slackId, project.hackatimeProjects).catch(() => null), challengeSeconds(project)]);
    const span = new Map((ranges?.ranges ?? []).map((r) => [r.name, r]));
    return {
      status: "ok",
      since: found.since,
      totalSeconds: found.totalSeconds,
      challengeSeconds: windowSeconds,
      hackatimeUserId: ranges?.hackatimeUserId === null || ranges?.hackatimeUserId === undefined ? null : String(ranges.hackatimeUserId),
      projects: found.projects.map((p) => ({ ...p, first: span.get(p.name)?.first ?? null, last: span.get(p.name)?.last ?? null })),
    };
  } catch (err) {
    const reason = err instanceof HackatimeError && err.reason === "not_configured" ? "not_configured" : "unavailable";
    return { status: reason, ...empty, transient: reason === "unavailable", error: HACKATIME_PROBLEMS[reason] ?? (err instanceof HackatimeError ? err.message : "Couldn't reach Hackatime.") };
  }
}

async function collect(project) {
  const repoRef = githubRepo(project.codeUrl);
  const pkg = packageRef(project.demoUrl);
  const [repo, code, demo, registry, hackatime, inspected] = await Promise.all([
    repoRef ? githubEvidence(repoRef.owner, repoRef.repo).catch(() => ({ host: "github", status: "error", ...repoRef })) : null,
    project.codeUrl ? checkUrl(project.codeUrl) : null,
    project.demoUrl ? checkUrl(project.demoUrl) : null,
    pkg ? packageEvidence(pkg) : null,
    hackatimeEvidence(project),
    project.codeUrl ? inspectRepo(project.codeUrl).catch(() => ({ state: "unavailable", ref: null })) : null,
  ]);
  const checks = inspected && { state: inspected.state, host: inspected.ref?.host ?? null, branch: inspected.branch ?? null, sha: inspected.sha ?? null, url: inspected.url ?? null, license: inspected.license ?? null, readme: inspected.readme ?? null };
  return { fetchedAt: new Date().toISOString(), codeUrl: project.codeUrl, demoUrl: project.demoUrl, repo, code, demo, package: registry, hackatime, checks };
}

const cache = new Map();
const inflight = new Map();

const evidenceKey = (project) => [project.codeUrl, project.demoUrl, project.submittedAt ?? "", ...project.hackatimeProjects].join("\n");

export function cachedEvidence(project) {
  const hit = cache.get(project.id);
  if (!hit || Date.now() - hit.at > CACHE_MS || hit.key !== evidenceKey(project)) return null;
  return hit.evidence;
}

export async function evidenceFor(project, { refresh = false } = {}) {
  if (!refresh) {
    const hit = cachedEvidence(project);
    if (hit) return hit;
  }
  const key = evidenceKey(project);
  const running = inflight.get(project.id);
  if (running && running.key === key) return running.promise;
  const promise = collect(project).finally(() => inflight.delete(project.id));
  inflight.set(project.id, { key, promise });
  const evidence = await promise;
  if (cache.size >= 500) cache.delete(cache.keys().next().value);
  cache.set(project.id, { at: Date.now(), key, evidence });
  return evidence;
}

const flag = (code, level, title, meaning, action, extra = {}) => ({ code, level, title, meaning, action, ...extra });

export function evidenceFlags(project, evidence, { eventStart } = {}) {
  if (!evidence) return [];
  const flags = [];
  const { repo, code, demo, hackatime, checks } = evidence;
  if (checks?.state === "ok") {
    if (project.pinnedSha && checks.sha && !checks.sha.startsWith(project.pinnedSha) && !project.pinnedSha.startsWith(checks.sha)) {
      flags.push(flag("NEW_COMMITS_SINCE_SHIP", "warning", "New commits since ship", `The default branch is now at ${checks.sha.slice(0, 7)}, the pinned commit is ${project.pinnedSha.slice(0, 7)}.`, "Review the pinned commit, not the branch head, and check what changed since."));
    }
    if (checks.license?.ok === false) flags.push(flag("NO_LICENSE", "warning", "No open-source licence", "No LICENSE or COPYING file at the root of the repo, and the host reports none.", "Request changes: shipping needs an open-source licence."));
    if (checks.readme?.ok === false) flags.push(flag("README_TOO_SHORT", "warning", checks.readme.bytes ? "README is very short" : "No README at the root", checks.readme.bytes ? `The README is ${checks.readme.bytes} bytes.` : "There is no README at the root of the repo.", "Request changes: shipping needs a README the maker wrote."));
  }
  if (repo) {
    if (repo.status === "unreachable") {
      flags.push(flag("REPO_UNREACHABLE", "blocking", "Repo is private or deleted", `GitHub answered ${repo.httpStatus} for ${repo.owner}/${repo.repo}.`, "Request changes: the code has to be in a public repo."));
    } else if (repo.status === "rate_limited" || repo.status === "error") {
      flags.push(flag("EVIDENCE_LIMITED", "warning", "GitHub evidence unavailable", repo.status === "rate_limited" ? "The GitHub API rate limit is used up for now." : "GitHub returned an error.", "Check the repo by hand, or refresh in a few minutes. Setting GITHUB_TOKEN raises the limit."));
    } else if (repo.status === "ok") {
      if (repo.readme?.status === "missing") flags.push(flag("NO_README", "blocking", "No README", "The repo has no README, so nobody can tell how to install or run it.", "Request changes: ask for a README with install and run steps."));
      if (repo.commitCount <= 1) flags.push(flag("SINGLE_COMMIT", "blocking", "One commit", "The whole project landed in a single commit, which doesn't show how it was built.", "Request changes or deflate hard. One commit for many hours isn't acceptable."));
      else if (repo.commitCount < 5) flags.push(flag("FEW_COMMITS", "warning", `Only ${repo.commitCount} commits`, "There's little history to compare against the claimed hours.", "Check that the commits match the work and the Hackatime window."));
      if (repo.fork) flags.push(flag("REPO_FORK", "warning", "Repo is a fork", "The project may build on someone else's code.", "Only count the maker's own changes."));
      const created = repo.createdAt?.slice(0, 10);
      const first = repo.commitsTruncated ? null : repo.firstCommit?.slice(0, 10);
      const earliest = [created, first].filter(Boolean).sort()[0];
      if (eventStart && earliest && earliest < eventStart) {
        const what = earliest === first ? `The first commit is from ${first}` : `The repo was created on ${created}`;
        flags.push(flag("COMMITS_BEFORE_START", "warning", "Work started before tty", `${what}, before the event start on ${eventStart}.`, "Only hours from the event start count. Deflate anything earlier, or treat it as an update."));
      }
    }
  } else if (project.codeUrl) {
    flags.push(flag("REPO_NOT_GITHUB", "warning", "Repo isn't on GitHub", "Only reachability was checked automatically.", "Open the repo and check the commits and README by hand."));
    if (code && !code.ok) flags.push(flag("CODE_DOWN", "blocking", "Code URL doesn't load", code.error ?? `It answered ${code.status}.`, "Request changes: the repo link has to work for anyone."));
  }

  if (project.demoUrl) {
    const target = publicHttpUrl(project.demoUrl);
    const host = target ? target.hostname.toLowerCase().replace(/^www\./, "") : "";
    const demoRepo = githubRepo(project.demoUrl);
    const sameAsCode = project.codeUrl && pageKey(project.demoUrl) === pageKey(project.codeUrl);
    if (demo && !demo.ok && evidence.package?.found !== true) flags.push(flag("DEMO_DOWN", "blocking", "Playable URL doesn't load", demo.error ?? `It answered ${demo.status}.`, "Request changes: the playable link has to work for anyone."));
    if (sameAsCode || (demoRepo && !/\/releases(\/|$)/.test(target?.pathname ?? ""))) {
      flags.push(flag("DEMO_IS_REPO", "blocking", "Playable URL is the repo", "Pointing at source code isn't a playable demo.", "Request changes: ask for a package, a release build or a hosted version."));
    } else if (demoRepo && repo?.status === "ok" && !(repo.release?.assets?.length)) {
      flags.push(flag("DEMO_SOURCE_ONLY", "blocking", "Release has no builds", "The playable URL is a release page without any downloadable assets.", "Request changes: a source-only release doesn't count. Ask for an executable or a package."));
    }
    if (host === "colab.research.google.com" || VIDEO_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) {
      flags.push(flag("DEMO_NOT_PLAYABLE", "blocking", "Playable URL isn't playable", "Colab notebooks and videos don't count as a playable demo for software.", "Request changes: ask for a package, a release build or a hosted version."));
    }
    if (SLOW_HOSTS.some((h) => host.endsWith(h))) flags.push(flag("SLOW_HOST", "warning", "Host may take long to start", "Free Render and Streamlit apps can take over 30 seconds to wake up.", "Open it and time it. Over 30s doesn't count as playable."));
    if (evidence.package && evidence.package.found === false) {
      flags.push(flag("PACKAGE_MISSING", "blocking", "Package not found", `${evidence.package.name} isn't on ${evidence.package.registry}.`, "Request changes: the package link has to install."));
    }
  }
  if (hackatime && hackatime.status !== "none") {
    if (hackatime.status === "not_connected") {
      flags.push(flag("HACKATIME_NOT_CONNECTED", "blocking", "Hackatime not connected", hackatime.error, "Request changes: the maker has to connect Hackatime on tty so the hours can be checked."));
    } else if (hackatime.status !== "ok") {
      flags.push(flag("HACKATIME_UNAVAILABLE", "warning", "Hackatime unavailable", hackatime.error ?? "Hackatime didn't answer.", "Refresh in a minute, or check Hackatime by hand."));
    } else if (hackatime.totalSeconds === 0) {
      flags.push(flag("HACKATIME_NO_TIME", "blocking", "No tracked time", `None of the linked Hackatime projects has time${hackatime.since ? ` since ${hackatime.since}` : ""}.`, "Request changes: ask which Hackatime project tracked the work."));
    } else {
      const empty = hackatime.projects.filter((p) => p.seconds === 0).map((p) => p.name);
      if (empty.length) flags.push(flag("HACKATIME_EMPTY_PROJECT", "warning", `No time on ${empty.join(", ")}`, "Some linked Hackatime projects have no tracked time.", "Check the names match the Hackatime projects."));
    }
  }
  return flags;
}
