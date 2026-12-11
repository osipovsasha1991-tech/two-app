export type CollectionIngredient = { name: string; quantity: string; unit: string };
export type CollectionChecklistItem = { text: string; done: boolean };
export type CollectionDetails = Record<string, unknown> & {
  ingredients?: CollectionIngredient[];
  assignee?: string;
  ratings?: Record<string, number>;
  checklist?: CollectionChecklistItem[];
};
export const COLLECTION_CATEGORIES: readonly string[];
export function normalizeCollectionCategory(value: unknown): string | null;
export function isCollectionCategory(value: unknown): boolean;
export function normalizeCollectionOrder(value: unknown): number | null;
export function normalizeCollectionFilter(value: unknown): string | null;
export function normalizeCollectionDetails(category: string | null, value?: unknown): { details?: CollectionDetails; error?: string };
export function normalizeSharedEntryDetails(kind: "note" | "goal" | "habit", value?: unknown): { details?: CollectionDetails; error?: string };
export function recordGoalProgressChange(previousDetails: CollectionDetails, nextDetails: CollectionDetails, changedAt?: string): CollectionDetails;
export function normalizeIngredientSelection(value: unknown, ingredientCount: number): number[] | null;
export function summarizeHabitProgress(completions: Array<{ habitId: string; userId: string; completionDate: string }>, habitId: string, userId: string, frequency?: string, customDays?: number[], today?: string): { streak: number; completedLast30: number; expectedLast30: number; total: number; lastCompleted: string | null };
