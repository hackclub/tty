export type Region = "us" | "ca" | "gb" | "eu" | "in" | "au" | "other";
export type RegionInfo = { code: Region; label: string };
export const REGIONS: RegionInfo[];
export const DEFAULT_REGION: Region;
export function isRegion(value: unknown): value is Region;
export function regionForCountry(country: string | null | undefined): Region | null;
