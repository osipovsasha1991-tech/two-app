export function groupCalendarExceptions(rows: Array<{ event_id: string; occurrence_start: Date | string; override: unknown }>) {
  const exceptionsByEvent = new Map<string, string[]>();
  const overridesByEvent = new Map<string, Array<{ occurrenceStart: string; override: Record<string, unknown> }>>();
  for (const row of rows) {
    const key = String(row.event_id);
    const occurrenceStart = new Date(row.occurrence_start).toISOString();
    if (row.override && typeof row.override === "object" && !Array.isArray(row.override)) {
      overridesByEvent.set(key, [...(overridesByEvent.get(key) ?? []), { occurrenceStart, override: row.override as Record<string, unknown> }]);
    } else {
      exceptionsByEvent.set(key, [...(exceptionsByEvent.get(key) ?? []), occurrenceStart]);
    }
  }
  return { exceptionsByEvent, overridesByEvent };
}
