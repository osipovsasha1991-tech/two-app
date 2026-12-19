// Both arms run as the viewer with FORCE RLS. A missing year stays NULL.
export function birthdaySources(reminders = false) {
  const filter = reminders ? " AND reminders_enabled" : "";
  return `SELECT id,display_name,birthday,visibility,NULL::int AS birth_day,NULL::int AS birth_month,NULL::int AS birth_year,
      CASE WHEN reminders_enabled THEN reminder_days END AS reminder_days
    FROM couple_children WHERE show_in_calendar=TRUE${filter}
    UNION ALL SELECT id,display_name,NULL::date,visibility,birth_day,birth_month,birth_year,
      CASE WHEN reminders_enabled THEN reminder_days END
    FROM close_birthdays WHERE show_in_calendar=TRUE${filter}`;
}
