export const BASE_RATE: number;
export function toCents(dollars: number): number;
export function shellsFor(valueCents: number): number;
export function formatShells(amount: number): string;
export function formatDollars(cents: number): string;
export function perLabel(per: string | null): string;
export function orderShells(unitValueCents: number, quantity: number): number;
export function earnedShells(hours: number, rate: number): number;
