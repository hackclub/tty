export type PrizeCategory = "game" | "hardware" | "digital" | "merch";

export type Prize = { name: string; category: PrizeCategory; hours: string; image: string; url?: string; description: string };

export type PrizeCost = { hours: number; per: string | null; maxQuantity: number };

export const PRIZES: Prize[];

export function prizeSlug(prize: Prize): string;

export function prizeCost(prize: Prize): PrizeCost;

export function findPrize(slug: string): Prize | null;

export type CatalogPrize = {
  slug: string;
  name: string;
  category: PrizeCategory;
  description: string;
  image: string;
  url: string | null;
  per: string | null;
  maxQuantity: number;
  valueCents: number;
  shells: number;
  regularShells: number;
  label: string;
  regularLabel: string;
};

export function prizeValueCents(cost: PrizeCost, quantity?: number): number;

export function costLabel(cost: PrizeCost, rate?: number): string;

export function prizeCatalog(rates?: { rate?: number; baseRate?: number }): CatalogPrize[];
