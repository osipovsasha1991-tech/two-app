export type PricePoint = { at: number; cents: number; source: "manual" | "ozon" };
export type PriceDetails = Record<string, unknown> & {
  ozonUrl?: string; watchPrice?: boolean; priceAlert?: string; targetPrice?: number;
  priceHistory?: PricePoint[]; checkedAt?: number; priceStatus?: string; purchased?: boolean;
};
export function productLink(value: unknown): string | null;
export function rubles(value: unknown): number | null;
export function watchSettings(input: PriceDetails): PriceDetails;
export function restorePrices(saved: PriceDetails, next: PriceDetails): PriceDetails;
export function recordPrice(details: PriceDetails, cents: number, source: PricePoint["source"], now?: number):
  { details: PriceDetails; alert: string | null };
