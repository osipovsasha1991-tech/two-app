const SAFE_STAGES = new Set([
  "authenticate", "load_couple", "load_events", "load_event_exceptions", "load_birthdays",
  "load_relationship_dates", "load_children", "load_trips", "load_tasks", "load_wishlist",
  "load_preferences", "load_recent_memories", "load_on_this_day", "load_finance",
  "create_notification_settings", "load_notification_settings", "load_notification_sources",
  "load_notification_events", "load_notification_birthdays", "load_notification_milestones",
  "load_notification_children", "load_notification_entries", "load_notification_activity",
  "load_notification_exceptions",
  "persist_notifications", "load_notifications", "load_unread_count", "save_notification_settings",
  "mark_notifications_read", "persist_photo_row", "persist_album_link", "persist_calendar_link",
  "delete_upload_row", "enqueue_failed_photo_cleanup", "commit_metadata", "unknown",
]);

const SAFE_ERROR_TYPES = new Set(["Error", "TypeError", "RangeError", "DatabaseError", "PostgresError", "AggregateError"]);

function read(object, key) {
  try { return object?.[key]; } catch { return undefined; }
}

function errorGraph(root) {
  const queue = [root];
  const visited = new Set();
  const output = [];
  while (queue.length && output.length < 24) {
    const current = queue.shift();
    if (!current || (typeof current !== "object" && typeof current !== "function") || visited.has(current)) continue;
    visited.add(current);
    output.push(current);
    const cause = read(current, "cause");
    if (cause) queue.push(cause);
    const nested = read(current, "errors");
    if (Array.isArray(nested)) queue.push(...nested);
  }
  return output;
}

/** Extract only fixed-shape diagnostics. Exception messages and stacks are never returned. */
export function safeDatabaseDiagnostic(error, stage, requestId) {
  const errors = errorGraph(error);
  const nestedStage = errors.map((item) => read(item, "diagnosticStage")).find((item) => SAFE_STAGES.has(item));
  const code = errors.map((item) => read(item, "code")).find((item) => typeof item === "string" && /^[0-9A-Z]{5}$/u.test(item));
  const constraint = errors.map((item) => read(item, "constraint")).find((item) => typeof item === "string" && /^[A-Za-z][A-Za-z0-9_]{0,62}$/u.test(item));
  const errorType = code ? "DatabaseError" : errors.map((item) => read(item, "name")).find((item) => typeof item === "string" && SAFE_ERROR_TYPES.has(item) && item !== "Error")
    ?? errors.map((item) => read(item, "name")).find((item) => item === "Error")
    ?? "Error";
  return {
    requestId: /^[0-9a-f-]{36}$/iu.test(String(requestId)) ? String(requestId) : "unknown",
    stage: nestedStage ?? (SAFE_STAGES.has(stage) ? stage : "unknown"),
    errorType,
    ...(code ? { pgCode: code } : {}),
    ...(constraint ? { constraint } : {}),
  };
}
