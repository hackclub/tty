import { lookup as dnsLookup } from "node:dns/promises";
import https from "node:https";
import { BlockList, isIP } from "node:net";

const blockedV4 = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
]) blockedV4.addSubnet(net, prefix, "ipv4");

const blockedV6 = new BlockList();
for (const [net, prefix] of [
  ["::", 96], ["100::", 64], ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["64:ff9b:1::", 48],
  ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8],
]) blockedV6.addSubnet(net, prefix, "ipv6");

function hextets(address) {
  const [head, tail = ""] = address.toLowerCase().split("::");
  const parse = (part) => (part ? part.split(":") : []);
  const left = parse(head);
  const right = parse(tail);
  if (right.at(-1)?.includes(".") || (!address.includes("::") && left.at(-1)?.includes("."))) {
    const side = right.at(-1)?.includes(".") ? right : left;
    const [a, b, c, d] = side.pop().split(".").map(Number);
    side.push(((a << 8) | b).toString(16), ((c << 8) | d).toString(16));
  }
  const fill = address.includes("::") ? Array(8 - left.length - right.length).fill("0") : [];
  return [...left, ...fill, ...right].map((h) => parseInt(h, 16));
}

export function isPublicAddress(address) {
  const value = String(address ?? "").replace(/^\[|\]$/g, "").split("%")[0];
  const family = isIP(value);
  if (family === 4) return !blockedV4.check(value, "ipv4");
  if (family !== 6) return false;
  const words = hextets(value);
  if (words.length !== 8 || words.some((w) => !Number.isInteger(w) || w < 0 || w > 0xffff)) return false;
  const mapped = words.slice(0, 5).every((w) => w === 0) && words[5] === 0xffff;
  const nat64 = words[0] === 0x64 && words[1] === 0xff9b && words.slice(2, 6).every((w) => w === 0);
  if (mapped || nat64) return !blockedV4.check([words[6] >> 8, words[6] & 255, words[7] >> 8, words[7] & 255].join("."), "ipv4");
  return !blockedV6.check(value, "ipv6");
}

export function hostIsPublic(hostname) {
  const host = String(hostname ?? "").replace(/^\[|\]$/g, "").toLowerCase();
  if (isIP(host)) return isPublicAddress(host);
  if (!host.includes(".") || host === "localhost" || /\.(localhost|local|internal|lan|home|test|invalid|example|arpa)\.?$/.test(host)) return false;
  return true;
}

export class UnsafeAddressError extends Error {
  code = "EPRIVATE";
  constructor(hostname) {
    super(`refusing to connect to ${hostname}: it resolves to a private or reserved address`);
  }
}

export function guardedLookup(resolve = dnsLookup) {
  return (hostname, options, callback) => {
    resolve(hostname, { all: true, verbatim: true }).then(
      (found) => {
        const addresses = Array.isArray(found) ? found : [];
        if (!addresses.length || !addresses.every((entry) => isPublicAddress(entry.address))) return callback(new UnsafeAddressError(hostname));
        if (options?.all) return callback(null, addresses);
        callback(null, addresses[0].address, addresses[0].family);
      },
      (err) => callback(err),
    );
  };
}

export async function resolvesPublic(hostname, resolve = dnsLookup) {
  const host = String(hostname).replace(/^\[|\]$/g, "");
  if (isIP(host)) return isPublicAddress(host);
  const addresses = await resolve(host, { all: true, verbatim: true });
  return addresses.length > 0 && addresses.every((entry) => isPublicAddress(entry.address));
}

export function publicUrl(raw, { protocols = ["https:"] } = {}) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (!protocols.includes(url.protocol) || url.username || url.password || !hostIsPublic(url.hostname)) return null;
  return url;
}

export function safeGet(raw, { headers = {}, timeoutMs = 5000, maxBytes = 64 * 1024, resolve = dnsLookup, signal } = {}) {
  const url = publicUrl(String(raw));
  if (!url) return Promise.reject(new UnsafeAddressError(String(raw)));
  return new Promise((done, fail) => {
    const req = https.request(
      url,
      {
        method: "GET",
        agent: new https.Agent({ keepAlive: false, maxCachedSessions: 0 }),
        lookup: guardedLookup(resolve),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
        timeout: timeoutMs,
        headers,
      },
      (res) => {
        const chunks = [];
        let size = 0;
        let truncated = false;
        const finish = () => done({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks), truncated, url });
        res.on("data", (chunk) => {
          if (truncated) return;
          size += chunk.length;
          if (size > maxBytes) {
            truncated = true;
            chunks.push(chunk.subarray(0, chunk.length - (size - maxBytes)));
            res.destroy();
            finish();
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", finish);
        res.on("error", (err) => (truncated ? finish() : fail(err)));
      },
    );
    req.on("timeout", () => req.destroy(Object.assign(new Error("request timed out"), { name: "TimeoutError" })));
    req.on("error", fail);
    req.end();
  });
}
