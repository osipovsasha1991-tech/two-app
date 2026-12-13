export function isValidTimeZone(value: unknown): boolean;
export function localDateTimeToInstant(date: unknown, time: unknown, timeZone: unknown): Date | null;
export function deferDuringQuietHours(instant: Date | string | number, settings: { timeZone: string; quietHoursStart: string | null; quietHoursEnd: string | null }): Date | null;
export function normalizeTimeZone(value: unknown, fallback?: string): string;
export function dateInTimeZone(value: Date | string | number, timeZone: unknown): string | null;
