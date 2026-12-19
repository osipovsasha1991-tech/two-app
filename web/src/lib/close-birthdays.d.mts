export type BirthdayRelation = "child" | "mother" | "father" | "brother" | "sister"
  | "grandmother" | "grandfather" | "aunt" | "uncle" | "cousin" | "nephew" | "niece"
  | "friend_m" | "friend_f" | "other";
export type LeapPolicy = "feb28" | "mar1" | "leapOnly";
export const RELATIONS: Readonly<Record<BirthdayRelation, string>>;

export interface BirthdayPerson {
  id: string;
  name: string;
  relation: BirthdayRelation;
  customLabel: string | null;
  /** Partner's or viewer's stable ID, or null for a common relation. Not an ACL. */
  relativeOfId: string | null;
  day: number;
  month: number;
  year: number | null;
}

export interface BirthdayInput {
  id: string;
  name: string;
  relation: BirthdayRelation;
  customLabel?: string | null;
  relativeOfId?: string | null;
  day: number | string;
  month: number | string;
  year?: number | string | null;
}

export interface LegacyChildInput {
  id: string;
  name: string;
  birthDate: string;
  relation?: "child";
  relativeOfId?: string | null;
}

export interface BirthdayOccurrence {
  person: BirthdayPerson;
  date: string;
  age: number | null;
}

/** Project only authorized data. Pass the caller's YYYY-MM-DD for the calendar day. */
export function normalizeBirthday(input: BirthdayInput, todayISO: string): BirthdayPerson;
export function fromLegacyChild(child: LegacyChildInput, todayISO: string): BirthdayPerson;
export function birthdayLabel(person: BirthdayPerson, viewerId: string): string;
export function birthdayForYear(
  person: BirthdayPerson, year: number, leapPolicy?: LeapPolicy,
): BirthdayOccurrence | null;
/** Canonical records must come first if a legacy record shares its ID. */
export function upcomingBirthdays(
  people: readonly BirthdayPerson[], todayISO: string, leapPolicy?: LeapPolicy,
): Array<BirthdayOccurrence & { daysUntil: number }>;

export function fullBirthdayYear(year:string, month:string, day:string, todayISO:string):string;
