export type PerKind = "none" | "dollar" | "month";

export type SeedPrize = {
  slug: string;
  name: string;
  description: string;
  imageUrl: string;
  externalUrl: string | null;
  category: string;
  valueCents: number;
  perKind: PerKind;
  perDollars: number | null;
  maxQuantity: number;
  personLimit: number | null;
  physical: boolean;
  active: boolean;
  sortOrder: number;
};

export function seedPrizes(): SeedPrize[];
