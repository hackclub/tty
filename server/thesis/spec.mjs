import { invalid } from "./fields.mjs";

const spec = (parse, { required = true, nullable = false, fallback } = {}) => ({ parse, required, nullable, fallback });

const label = (name) => {
  const words = name.replace(/_/g, " ");
  return words[0].toUpperCase() + words.slice(1);
};

export const number = ({ required = true } = {}) =>
  spec(
    (value, name) => {
      const n = typeof value === "string" && /^-?\d{1,9}(\.\d{1,6})?$/.test(value) ? Number(value) : value;
      if (typeof n !== "number" || !Number.isFinite(n)) throw invalid(`${label(name)} must be a number.`, name);
      return n;
    },
    { required },
  );

export const shellAmount = ({ required = true, nullable = false } = {}) =>
  spec(
    (value, name) => {
      const raw = value && typeof value === "object" && !Array.isArray(value) ? currencyAmount(value, name) : value;
      if (typeof raw !== "string" || !/^\d{1,9}(\.\d{1,2})?$/.test(raw)) throw invalid(`${label(name)} must be an amount in shells with at most 2 decimals.`, name);
      return raw;
    },
    { required, nullable },
  );

function currencyAmount(value, name) {
  const keys = Object.keys(value);
  if (keys.some((key) => key !== "amount" && key !== "unit") || typeof value.amount !== "string") throw invalid(`${label(name)} must be { amount, unit }.`, name);
  if (value.unit !== undefined && value.unit !== "shells") throw invalid(`${label(name)} must be in shells.`, name);
  return value.amount;
}

export const toCents = (amount) => Math.round(Number(amount) * 100);

export const stringList = ({ max = 500, required = true } = {}) =>
  spec(
    (value, name) => {
      if (!Array.isArray(value) || value.length > max || value.some((v) => typeof v !== "string")) throw invalid(`${label(name)} must be a list of at most ${max} strings.`, name);
      return value;
    },
    { required },
  );

export const objectList = (shape, { max = 500, required = true } = {}) =>
  spec(
    (value, name) => {
      if (!Array.isArray(value) || value.length > max) throw invalid(`${label(name)} must be a list of at most ${max} entries.`, name);
      return value.map((entry, i) => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw invalid(`${label(name)} entry ${i} must be an object.`, name);
        return shape(entry, `${name}[${i}]`);
      });
    },
    { required },
  );

export const raw = ({ required = false, nullable = true } = {}) => spec((value) => value, { required, nullable });

export const optionalNullableInt = ({ min = 1, max = 1_000_000, required = false } = {}) =>
  spec(
    (value, name) => {
      const n = typeof value === "string" && /^\d{1,9}$/.test(value) ? Number(value) : value;
      if (!Number.isInteger(n) || n < min || n > max) throw invalid(`${label(name)} must be a whole number from ${min} to ${max}.`, name);
      return n;
    },
    { required, nullable: true },
  );

export const boolean = ({ required = false } = {}) =>
  spec(
    (value, name) => {
      if (typeof value !== "boolean") throw invalid(`${label(name)} must be true or false.`, name);
      return value;
    },
    { required },
  );

export const defined = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
export { spec };
