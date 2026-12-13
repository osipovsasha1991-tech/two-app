export function parseMoneyUnits(value: string | number): bigint | null;
export function formatMoneyUnits(units: bigint): string;
export function normalizeCurrency(value: unknown): string | null;
export function formatCurrencyAmount(value: string | number, currency: string): string;
export function buildExpenseSplits(input: {
  amount: string | number;
  method: "equal" | "percent" | "amount" | "payer";
  paidBy?: string;
  members: Array<{ id: string }>;
  distribution?: Record<string, string | number>;
}): { splits: Array<{ userId: string; amount: string; shareBasisPoints: number | null }> } | { error: string };
export function calculateBalances(expenses: Array<{ amount: string; currency: string; paidBy: string; splits: Array<{ userId: string; amount: string }> }>, settlements?: Array<{ fromUserId: string; toUserId: string; amount: string; currency: string }>): Array<{ currency: string; userId: string; amount: string; units: bigint }>;
export function budgetUsage(planned: string, actual: string): { planned: string; spent: string; remaining: string; percent: number } | null;
