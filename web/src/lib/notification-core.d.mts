export function dateLabel(date: string, today: string): string;

export interface NotificationSettings {
  eventsEnabled: boolean;
  birthdaysEnabled: boolean;
  anniversariesEnabled: boolean;
  travelEnabled: boolean;
  tasksEnabled: boolean;
  timeZone: string;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
}

export interface NotificationCandidate {
  dedupeKey: string;
  kind: "event" | "birthday" | "anniversary" | "trip" | "task";
  title: string;
  body: string;
  calendarEventId: string | null;
  entryId: string | null;
  targetDate: string | null;
}

export function buildNotificationCandidates(input: {
  events?: Array<Record<string, unknown>>;
  automaticEvents?: Array<Record<string, unknown>>;
  entries?: Array<Record<string, unknown>>;
  now?: Date | string;
  settings?: Partial<NotificationSettings>;
}): NotificationCandidate[];

export function formatNotificationBody(body: string, targetDate: string | null, timeZone?: string, now?: Date | string): string;

export function normalizeNotificationSettings(input: unknown): NotificationSettings | null;
