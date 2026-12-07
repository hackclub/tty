export const HOUR_VALUE_CENTS: number;
export const BASE_RATE: number;
export function toCents(dollars: number): number;
export function shellsFor(valueCents: number, rate: number): number;
export function formatShells(amount: number): string;
export function formatDollars(cents: number): string;
export function perLabel(per: string | null): string;
export function orderShells(unitValueCents: number, quantity: number, rate: number): number;
