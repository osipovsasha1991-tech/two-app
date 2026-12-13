type Milestone = { kind: string; eventDate: string; showOnHome: boolean; sensitive: boolean };
type EventDate = { occurrenceStart: string; scope: string; automatic?: boolean; visibility: string };
export type WidgetDates = { start?: number; event?: number; anniversary?: number };

function civilDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}

export function widgetDates(dates: Milestone[], events: EventDate[], now = new Date()): WidgetDates {
  const result: WidgetDates = {};
  const year = now.getFullYear();
  const today = new Date(year, now.getMonth(), now.getDate());
  for (const item of dates) {
    if (item.sensitive !== false || item.showOnHome !== true || !["relationship_start", "wedding"].includes(item.kind)) continue;
    const day = civilDate(item.eventDate);
    if (!day || day > now) continue;
    if (item.kind === "relationship_start") result.start = Math.min(result.start ?? Infinity, +day / 1000);
    // 29 February stays on the actual date, including the eight-year gap at century boundaries.
    for (let y = Math.max(year, day.getFullYear() + 1); y <= year + 8; y++) {
      const next = new Date(y, day.getMonth(), day.getDate());
      if (next >= today && next.getMonth() === day.getMonth()) {
        result.anniversary = Math.min(result.anniversary ?? Infinity, +next / 1000);
        break;
      }
    }
  }
  for (const event of events) {
    const time = Date.parse(event.occurrenceStart);
    if (event.scope === "couple" && event.visibility === "partner" && !event.automatic && time > +now) {
      result.event = Math.min(result.event ?? Infinity, time / 1000);
    }
  }
  return result;
}
