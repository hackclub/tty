export const REGIONS = [
  { code: "us", label: "United States" },
  { code: "ca", label: "Canada" },
  { code: "gb", label: "United Kingdom" },
  { code: "eu", label: "European Union" },
  { code: "in", label: "India" },
  { code: "au", label: "Australia and New Zealand" },
  { code: "other", label: "Rest of the world" },
];

export const DEFAULT_REGION = "us";

export const isRegion = (value) => REGIONS.some((region) => region.code === value);

const COUNTRY_ROWS = [
  ["us", ["us", "usa", "united states", "united states of america", "america"]],
  ["ca", ["ca", "can", "canada"]],
  ["gb", ["gb", "gbr", "uk", "united kingdom", "great britain", "britain", "england", "scotland", "wales", "northern ireland"]],
  ["in", ["in", "ind", "india"]],
  ["au", ["au", "aus", "australia", "nz", "nzl", "new zealand"]],
  ["eu", ["at", "aut", "austria"]],
  ["eu", ["be", "bel", "belgium"]],
  ["eu", ["bg", "bgr", "bulgaria"]],
  ["eu", ["hr", "hrv", "croatia"]],
  ["eu", ["cy", "cyp", "cyprus"]],
  ["eu", ["cz", "cze", "czechia", "czech republic"]],
  ["eu", ["dk", "dnk", "denmark"]],
  ["eu", ["ee", "est", "estonia"]],
  ["eu", ["fi", "fin", "finland"]],
  ["eu", ["fr", "fra", "france"]],
  ["eu", ["de", "deu", "germany", "deutschland"]],
  ["eu", ["gr", "grc", "greece"]],
  ["eu", ["hu", "hun", "hungary"]],
  ["eu", ["ie", "irl", "ireland"]],
  ["eu", ["it", "ita", "italy"]],
  ["eu", ["lv", "lva", "latvia"]],
  ["eu", ["lt", "ltu", "lithuania"]],
  ["eu", ["lu", "lux", "luxembourg"]],
  ["eu", ["mt", "mlt", "malta"]],
  ["eu", ["nl", "nld", "netherlands", "the netherlands", "holland"]],
  ["eu", ["pl", "pol", "poland"]],
  ["eu", ["pt", "prt", "portugal"]],
  ["eu", ["ro", "rou", "romania"]],
  ["eu", ["sk", "svk", "slovakia"]],
  ["eu", ["si", "svn", "slovenia"]],
  ["eu", ["es", "esp", "spain"]],
  ["eu", ["se", "swe", "sweden"]],
];

const REGION_BY_COUNTRY = new Map(COUNTRY_ROWS.flatMap(([region, keys]) => keys.map((key) => [key, region])));

const countryKey = (country) =>
  String(country)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[.,]/g, "")
    .replace(/\s+/g, " ")
    .trim();

export function regionForCountry(country) {
  if (!country) return null;
  const key = countryKey(country);
  if (!key) return null;
  return REGION_BY_COUNTRY.get(key) ?? "other";
}
