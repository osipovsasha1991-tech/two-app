export function russianCalendarDay(date: string): {
  kind: "holiday" | "transfer" | "working";
  label: string;
} | null;
