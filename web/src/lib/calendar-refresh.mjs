export const CALENDAR_DATA_UPDATED_EVENT = "two:calendar-data-updated";

export function notifyCalendarDataUpdated() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CALENDAR_DATA_UPDATED_EVENT));
}
