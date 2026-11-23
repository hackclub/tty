export type PrizeCategory = "game" | "hardware" | "digital" | "merch";

export type Prize = { name: string; category: PrizeCategory; hours: string; image: string; url?: string; description: string };

export const PRIZES: Prize[];
