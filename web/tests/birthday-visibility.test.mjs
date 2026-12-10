import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const migration = await readFile(new URL("../database/migrations/2026120907_birthday_visibility.sql", import.meta.url), "utf8");
const schema = await readFile(new URL("../database/schema.sql", import.meta.url), "utf8");
const profileRoute = await readFile(new URL("../src/app/api/profile/route.ts", import.meta.url), "utf8");
const calendarRoute = await readFile(new URL("../src/app/api/calendar/events/route.ts", import.meta.url), "utf8");
const homeRoute = await readFile(new URL("../src/app/api/home/summary/route.ts", import.meta.url), "utf8");
const page = await readFile(new URL("../src/app/space/page.tsx", import.meta.url), "utf8");
const checker = await readFile(new URL("../scripts/check-schema.mjs", import.meta.url), "utf8");

test("birthday visibility migration adds a backward-compatible private/partner choice", () => {
  assert.match(migration, /ADD COLUMN IF NOT EXISTS birthday_visibility TEXT NOT NULL DEFAULT 'partner'/u);
  assert.match(migration, /profiles_birthday_visibility_allowed/u);
  assert.match(migration, /CHECK \(birthday_visibility IN \('private', 'partner'\)\)/u);
  assert.doesNotMatch(migration, /\b(DROP TABLE|TRUNCATE|DELETE FROM)\b/iu);
  assert.match(schema, /birthday_visibility TEXT NOT NULL DEFAULT 'partner'/u);
  assert.match(checker, /birthday_visibility/u);
});

test("profile saves visibility and calendar/home omit a partner birthday when private", () => {
  assert.match(profileRoute, /SELECT display_name, avatar_key, birthday, birthday_visibility/u);
  assert.match(profileRoute, /birthdayVisibility: profile\?\.birthday_visibility/u);
  assert.match(profileRoute, /birthdayVisibility: profile\.birthday_visibility/u);
  for (const route of [calendarRoute, homeRoute]) {
    assert.match(route, /p\.birthday_visibility = 'partner'/u);
    assert.match(route, /p\.user_id=\$1/u);
  }
  assert.match(page, /Кому виден день рождения/u);
  assert.match(page, /value="private">Только мне/u);
  assert.match(page, /value="partner">Мне и партнёру/u);
});
