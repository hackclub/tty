import { sanitize } from "../../src/lib/chat-shared.mjs";

export class ApiError extends Error {
  constructor(status, code, message, field) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

export const invalid = (message, field) => new ApiError(400, "invalid", message, field);
export const notFound = (message = "That record does not exist.") => new ApiError(404, "not_found", message);
export const forbidden = (message = "Your role cannot do that.") => new ApiError(403, "forbidden", message);
export const conflict = (message) => new ApiError(409, "conflict", message);

const label = (name) => {
  const words = name.replace(/_/g, " ");
  return words[0].toUpperCase() + words.slice(1);
};

const field = (parse, { required = true, nullable = false, fallback } = {}) => ({ parse, required, nullable, fallback });

export const text = ({ min = 0, max = 500, required = true, nullable = false, fallback } = {}) =>
  field(
    (value, name) => {
      if (typeof value !== "string") throw invalid(`${label(name)} must be text.`, name);
      const clean = sanitize(value).trim();
      if (clean.length < min || clean.length > max) throw invalid(`${label(name)} must be ${min} to ${max} characters.`, name);
      return clean;
    },
    { required, nullable, fallback },
  );

export const integer = ({ min = 0, max = Number.MAX_SAFE_INTEGER, required = true, fallback } = {}) =>
  field(
    (value, name) => {
      const n = typeof value === "string" && /^-?\d{1,15}$/.test(value) ? Number(value) : value;
      if (!Number.isInteger(n) || n < min || n > max) throw invalid(`${label(name)} must be a whole number from ${min} to ${max}.`, name);
      return n;
    },
    { required, fallback },
  );

export const choice = (options, { required = true, fallback } = {}) =>
  field(
    (value, name) => {
      if (typeof value !== "string" || !options.includes(value)) throw invalid(`${label(name)} must be one of ${options.join(", ")}.`, name);
      return value;
    },
    { required, fallback },
  );

export const flag = ({ required = true, fallback } = {}) =>
  field(
    (value, name) => {
      if (value === true || value === "1" || value === "true") return true;
      if (value === false || value === "0" || value === "false") return false;
      throw invalid(`${label(name)} must be true or false.`, name);
    },
    { required, fallback },
  );

export const decimal = ({ places = 2, required = true } = {}) =>
  field(
    (value, name) => {
      if (typeof value !== "string" || !new RegExp(`^-?\\d{1,9}(\\.\\d{1,${places}})?$`).test(value)) {
        throw invalid(`${label(name)} must be a decimal string with at most ${places} places.`, name);
      }
      return value;
    },
    { required },
  );

export const rfc3339 = ({ required = true, nullable = true } = {}) =>
  field(
    (value, name) => {
      if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value) || Number.isNaN(Date.parse(value))) {
        throw invalid(`${label(name)} must be an RFC 3339 UTC time.`, name);
      }
      return value;
    },
    { required, nullable },
  );

export function parseFields(specs, input, where) {
  const out = {};
  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(specs, key)) throw invalid(`Unknown ${where} field.`, key);
  }
  for (const [name, spec] of Object.entries(specs)) {
    const value = Object.hasOwn(input, name) ? input[name] : undefined;
    if (value === undefined) {
      if (spec.required) throw invalid(`${label(name)} is required.`, name);
      if (spec.fallback !== undefined) out[name] = spec.fallback;
      continue;
    }
    if (value === null && spec.nullable) {
      out[name] = null;
      continue;
    }
    out[name] = spec.parse(value, name);
  }
  return out;
}

export function queryObject(searchParams) {
  const out = {};
  for (const key of new Set(searchParams.keys())) {
    const values = searchParams.getAll(key);
    if (values.length > 1) throw invalid("Send each query parameter once.", key);
    out[key] = values[0];
  }
  return out;
}

export const LIST_QUERY = {
  limit: integer({ min: 1, max: 200, required: false, fallback: 50 }),
  cursor: text({ min: 1, max: 200, required: false }),
};

export const encodeCursor = (offset) => Buffer.from(JSON.stringify({ o: offset })).toString("base64url");

export function decodeCursor(cursor) {
  if (cursor === undefined) return 0;
  try {
    const { o } = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (Number.isInteger(o) && o >= 0 && o <= 1_000_000) return o;
  } catch {}
  throw invalid("Cursor is not valid.", "cursor");
}
