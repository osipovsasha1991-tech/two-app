import type { DeviceEvent } from "@/components/device-actions";

export function calendarDraft(event: DeviceEvent) {
  const date = (value: string) => Date.parse(event.allDay ? value.slice(0, 10) + "T00:00:00" : value);
  const startDate = date(event.occurrenceStart);
  let endDate = event.occurrenceEnd ? date(event.occurrenceEnd) : startDate;
  if (![startDate, endDate].every(Number.isFinite) || endDate < startDate) throw new Error("Некорректная дата.");
  if (event.allDay) {
    // TWO stores the last included date. EventKit expects the next local midnight.
    const last = new Date(endDate);
    endDate = last.setDate(last.getDate() + 1);
  } else if (endDate === startDate) {
    endDate += 3_600_000;
  }
  return { title: event.title, startDate, endDate, isAllDay: event.allDay };
}
