import type { ReminderReference, ReminderResult } from "./partner-event-reminder.mjs";
export function makeReminderAction(
  ref: ReminderReference,
  send: (body: ReminderReference & Readonly<{ requestId: string }>) => Promise<ReminderResult>,
  newKey?: () => string,
): () => Promise<ReminderResult>;
