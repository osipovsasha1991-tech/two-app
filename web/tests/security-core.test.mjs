import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildRateLimitKeys, consumeRateLimitWithDatabase, getPublicOrigin, getTrustedOrigins, isSameOriginRequest, isValidEmail, isValidPassword, normalizeEmail, parseTrustedClientIp, safeInternalPath } from "../src/lib/security-core.mjs";
import { checkEmailAccountExists, getEmailAuthMode } from "../src/lib/auth-flow-core.mjs";
import { createLoginFailureAcknowledgement, createRegistrationAcknowledgement, logEmailCheckFailure, logRegistrationFailure, logVerificationEmailFailure, planCoupleDeparture, rollbackAndReleaseClient } from "../src/lib/api-safety-core.mjs";

test("password policy respects character and bcrypt byte limits", () => {
  assert.equal(isValidPassword("abc123"), true);
  assert.equal(isValidPassword("short"), false);
  assert.equal(isValidPassword("a".repeat(73)), false);
  assert.equal(isValidPassword("я".repeat(37)), false);
  assert.equal(isValidPassword("я".repeat(36)), true);
});

test("redirect destinations stay on the application origin", () => {
  assert.equal(safeInternalPath("/join/abc?from=email", "/setup"), "/join/abc?from=email");
  assert.equal(safeInternalPath("//evil.example/path", "/setup"), "/setup");
  assert.equal(safeInternalPath("https://evil.example/", "/setup"), "/setup");
  assert.equal(safeInternalPath("/\\evil.example", "/setup"), "/setup");
});

test("state-changing requests require a same-origin browser context", () => {
  assert.equal(isSameOriginRequest("https://test.two.example", "https://test.two.example", null, "same-origin"), true);
  assert.equal(isSameOriginRequest("https://test.two.example", null, "https://test.two.example/auth", "same-site"), true);
  assert.equal(isSameOriginRequest("https://test.two.example", "https://evil.example", null, "cross-site"), false);
  assert.equal(isSameOriginRequest("https://test.two.example", null, null, null), false);
  assert.equal(isSameOriginRequest("https://test.two.example", "https://app.test.two.example", null, "same-site"), false);
  assert.equal(getPublicOrigin("https://test.two.example", "production"), "https://test.two.example");
  assert.deepEqual(getTrustedOrigins("https://only-two.ru", "production"), ["https://only-two.ru", "https://www.only-two.ru"]);
  assert.deepEqual(getTrustedOrigins("https://test.two.example", "production"), ["https://test.two.example"]);
  assert.throws(() => getPublicOrigin("http://test.two.example", "production"));
  assert.throws(() => getPublicOrigin("https://test.two.example/path", "production"));
});

test("email normalization and validation are shared and byte bounded", () => {
  assert.equal(normalizeEmail("  USER@Example.COM  "), "user@example.com");
  assert.equal(isValidEmail(normalizeEmail(" USER@Example.COM ")), true);
  assert.equal(isValidEmail("not-an-email"), false);
  assert.equal(isValidEmail(`${"a".repeat(245)}@example.com`), false);
});

test("email-first lookup selects sign-in or registration without returning account data", async () => {
  const seenQueries = [];
  const existing = await checkEmailAccountExists({
    async query(sql, values) {
      seenQueries.push({ sql, values });
      return { rows: [{ account_exists: true }] };
    },
  }, "known@example.test");
  const newAddress = await checkEmailAccountExists({
    async query() { return { rows: [{ account_exists: false }] }; },
  }, "new@example.test");

  assert.equal(existing, true);
  assert.equal(newAddress, false);
  assert.deepEqual(seenQueries[0].values, ["known@example.test"]);
  assert.match(seenQueries[0].sql, /SELECT EXISTS/);
  assert.equal(getEmailAuthMode(existing), "login");
  assert.equal(getEmailAuthMode(newAddress), "signup");
  assert.equal(getEmailAuthMode("true"), null);
});

test("email-first lookup propagates database errors for route-level diagnostics", async () => {
  const databaseError = Object.assign(new Error("password=sentinel email=private@example.test"), { code: "42501" });
  await assert.rejects(
    checkEmailAccountExists({ async query() { throw databaseError; } }, "private@example.test"),
    (error) => error === databaseError
  );
});

test("email-check diagnostics include safe stage, SQLSTATE, constraint, and request id only", () => {
  const records = [];
  const requestId = "123e4567-e89b-42d3-a456-426614174000";
  const error = Object.assign(new Error("email=private@example.test password=sentinel token=hidden"), {
    code: "23503",
    constraint: "users_email_fk",
    detail: "row data must not be logged",
  });

  logEmailCheckFailure(error, "account_lookup", requestId, (...args) => records.push(args));
  assert.deepEqual(records, [["Email check request failed.", {
    stage: "account_lookup",
    errorType: "DatabaseError",
    pgCode: "23503",
    constraint: "users_email_fk",
    requestId,
  }]]);
  assert.doesNotMatch(JSON.stringify(records), /private@example\.test|sentinel|hidden|row data/);

  const unsafe = [];
  logEmailCheckFailure({ code: "email=secret", constraint: "bad constraint" }, "password=private", "not-a-uuid", (...args) => unsafe.push(args));
  assert.deepEqual(unsafe, [["Email check request failed.", {
    stage: "unknown",
    errorType: "NonErrorThrow",
    pgCode: null,
    constraint: null,
    requestId: null,
  }]]);
});

test("email-first API and UI keep one email entry point and preserve both auth branches", async () => {
  const checkRoute = await readFile(new URL("../src/app/api/auth/check-email/route.ts", import.meta.url), "utf8");
  const authPage = await readFile(new URL("../src/app/auth/page.tsx", import.meta.url), "utf8");
  const loginRoute = await readFile(new URL("../src/app/api/auth/login/route.ts", import.meta.url), "utf8");
  const registerRoute = await readFile(new URL("../src/app/api/auth/register/route.ts", import.meta.url), "utf8");

  assert.match(checkRoute, /checkEmailAccountExists\(db, email\)/);
  assert.match(checkRoute, /consumeRequestRateLimit\(request, "email-check"/);
  assert.match(checkRoute, /accountExists/);
  assert.match(checkRoute, /stage = "rate_limit"/);
  assert.match(checkRoute, /stage = "account_lookup"/);
  assert.match(checkRoute, /logEmailCheckFailure\(error, stage, requestId\)/);
  assert.match(checkRoute, /X-Request-ID/);
  assert.match(checkRoute, /isSameOriginRequest\(request\)/);
  assert.match(checkRoute, /Cache-Control[\s\S]*no-store/);
  assert.doesNotMatch(checkRoute, /email:\s*email|display_name|password_hash/);
  assert.match(authPage, /fetch\("\/api\/auth\/check-email"/);
  assert.match(authPage, /setMode\(nextMode\)/);
  assert.doesNotMatch(authPage, /onClick=\{\(\) => setMode\("signup"\)\}/);
  assert.doesNotMatch(authPage, /onClick=\{\(\) => setMode\("login"\)\}/);
  assert.match(authPage, /fetch\("\/api\/auth\/login"/);
  assert.match(authPage, /new URL\("\/api\/auth\/register"/);
  assert.match(loginRoute, /await createSession\(user\.id\)/);
  assert.match(registerRoute, /INSERT INTO users \(email, password_hash\)/);
  assert.match(registerRoute, /INSERT INTO email_verification_tokens/);
  assert.match(registerRoute, /rollbackAndReleaseClient\(client\)/);
});

test("auth UI confirms recovery, distinguishes wrong passwords, and resends only after valid credentials", async () => {
  const authPage = await readFile(new URL("../src/app/auth/page.tsx", import.meta.url), "utf8");
  const loginRoute = await readFile(new URL("../src/app/api/auth/login/route.ts", import.meta.url), "utf8");
  const dialog = await readFile(new URL("../src/components/app-dialog.tsx", import.meta.url), "utf8");

  assert.match(authPage, /Введите email/);
  assert.match(authPage, /setDialogKind\("recovery-confirm"\)/);
  assert.match(authPage, /Восстановить пароль/);
  assert.match(authPage, /Отмена/);
  assert.match(authPage, /Письмо для восстановления пароля отправлено\. Проверь почту/);
  assert.match(authPage, /Пароль для указанной электронной почты введён неверно/);
  assert.match(authPage, /passwordInputRef\.current\?\.focus\(\)/);
  assert.match(authPage, /emailVerificationRequired === true/);
  assert.doesNotMatch(authPage, /if \(response\.status === 401\) setCanResend\(true\)/);

  const verifyPassword = loginRoute.indexOf("if (!user || !passwordMatches)");
  const unverifiedResponse = loginRoute.indexOf("emailVerificationRequired: true");
  assert.ok(verifyPassword >= 0 && unverifiedResponse > verifyPassword);
  assert.match(dialog, /aria-modal="true"/);
  assert.match(dialog, /event\.key === "Escape"/);
  assert.match(dialog, /event\.key !== "Tab"/);
});

test("email verification creates the existing HTTP-only session and preserves invite return path", async () => {
  const verifyRoute = await readFile(new URL("../src/app/api/auth/verify-email/route.ts", import.meta.url), "utf8");
  const verifyForm = await readFile(new URL("../src/app/auth/verify-email/verify-email-form.tsx", import.meta.url), "utf8");
  const session = await readFile(new URL("../src/lib/session.ts", import.meta.url), "utf8");
  const authPage = await readFile(new URL("../src/app/auth/page.tsx", import.meta.url), "utf8");

  assert.ok(verifyRoute.indexOf('client.query("COMMIT")') < verifyRoute.indexOf("createSession(userId)"));
  assert.match(verifyRoute, /UPDATE users SET email_verified_at/);
  assert.match(verifyForm, /new URLSearchParams\(\{ verified: "1", next \}\)/);
  assert.match(session, /httpOnly: true/);
  assert.match(session, /secure: process\.env\.NODE_ENV === "production"/);
  assert.match(session, /sameSite: "lax"/);
  assert.match(authPage, /if \(next\.startsWith\("\/join\/"\)\)/);
  assert.match(authPage, /router\.replace\("\/space"\)/);
  assert.match(authPage, /router\.replace\(next === "\/" \? "\/setup" : next\)/);
});

test("the auth implementation has no Supabase package or SDK dependency", async () => {
  const packageJson = await readFile(new URL("../package.json", import.meta.url), "utf8");
  const packageLock = await readFile(new URL("../package-lock.json", import.meta.url), "utf8");
  assert.doesNotMatch(packageJson, /supabase/i);
  assert.doesNotMatch(packageLock, /@supabase\/|supabase-js/i);
});

test("identity rate limits are scoped to a trusted client address", () => {
  assert.deepEqual(buildRateLimitKeys("login", null, "victim@example.com"), ["login:global"]);
  assert.deepEqual(buildRateLimitKeys("login", "203.0.113.8", "victim@example.com"), [
    "login:global",
    "login:ip:203.0.113.8",
    "login:ip-identity:203.0.113.8:victim@example.com",
  ]);
});

test("production rate limiting treats missing or invalid trusted IP headers as unavailable", () => {
  assert.doesNotThrow(() => parseTrustedClientIp(null, "x-real-ip"));
  assert.equal(parseTrustedClientIp(null, "x-real-ip"), null);
  assert.equal(parseTrustedClientIp("198.51.100.10", undefined), null);
  assert.equal(parseTrustedClientIp("not-an-ip", "x-real-ip"), null);
  assert.equal(parseTrustedClientIp("198.51.100.10, 203.0.113.1", "x-real-ip"), null);
  assert.equal(parseTrustedClientIp("198.51.100.10", "x-real-ip"), "198.51.100.10");
  assert.equal(parseTrustedClientIp("2001:db8::1", "x-real-ip"), "2001:db8::1");
  assert.equal(parseTrustedClientIp("2001:db8:::1", "x-real-ip"), null);
  assert.equal(parseTrustedClientIp("256.1.1.1", "x-real-ip"), null);
});

test("missing trusted IP retains global limits and does not invent an IP bucket", () => {
  assert.deepEqual(buildRateLimitKeys("login", null, "person@example.invalid"), ["login:global"]);
});

test("rate limiter binds only explicitly typed parameters and handles allowed and exceeded limits", async () => {
  const calls = [];
  const database = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      const positions = [...sql.matchAll(/\$(\d+)/gu)].map((match) => Number(match[1]));
      assert.equal(Math.max(...positions), params.length, "every bound parameter must be referenced by SQL");
      assert.deepEqual([...new Set(positions)].sort(), Array.from({ length: params.length }, (_, index) => index + 1), "parameter positions must be contiguous");
      return { rows: [{ hits: 1 }] };
    },
  };

  assert.equal(await consumeRateLimitWithDatabase(database, "email-check:global", 5, 3600), true);
  assert.equal(calls[0].params.length, 2);
  assert.deepEqual(calls[0].params, ["email-check:global", 3600]);
  assert.match(calls[0].sql, /digest\(\$1::text, 'sha256'::text\)/);
  assert.match(calls[0].sql, /\$2::double precision \* INTERVAL '1 second'/);
  assert.doesNotMatch(calls[0].sql, /\$3/);

  const exceeded = await consumeRateLimitWithDatabase({
    async query() { return { rows: [{ hits: 6 }] }; },
  }, "email-check:global", 5, 3600);
  assert.equal(exceeded, false);
});

test("parallel rate-limit hits remain atomic and enforce the configured limit", async () => {
  let hits = 0;
  const database = {
    async query(sql, params) {
      assert.match(sql, /ON CONFLICT \(key_hash\) DO UPDATE SET/);
      assert.deepEqual(params, ["login:global", 900]);
      hits += 1;
      const currentHits = hits;
      await Promise.resolve();
      return { rows: [{ hits: currentHits }] };
    },
  };

  const results = await Promise.all(
    Array.from({ length: 5 }, () => consumeRateLimitWithDatabase(database, "login:global", 3, 900))
  );
  assert.deepEqual(results.filter(Boolean), [true, true, true]);
  assert.deepEqual(results.filter((allowed) => !allowed), [false, false]);
});

test("IP-backed auth endpoints keep their global and identity limiter scopes", async () => {
  const rateLimitSource = await readFile(new URL("../src/lib/security.ts", import.meta.url), "utf8");
  assert.match(rateLimitSource, /consumeRateLimit\(keys\[0\], options\.globalLimit/);
  assert.match(rateLimitSource, /consumeRateLimit\(keys\[1\], options\.ipLimit/);
  assert.match(rateLimitSource, /consumeRateLimit\(keys\[2\], options\.identityLimit/);
  assert.doesNotMatch(rateLimitSource, /x-forwarded-for|forwarded/i);

  const routes = [
    "../src/app/api/auth/check-email/route.ts",
    "../src/app/api/auth/forgot-password/route.ts",
    "../src/app/api/auth/login/route.ts",
    "../src/app/api/auth/register/route.ts",
    "../src/app/api/auth/resend-verification/route.ts",
  ];
  for (const route of routes) {
    const source = await readFile(new URL(route, import.meta.url), "utf8");
    assert.match(source, /consumeRequestRateLimit\(request,/);
    assert.match(source, /globalLimit:/);
    assert.match(source, /identityLimit:/);
  }
});

test("registration acknowledges all valid attempts identically", async () => {
  const createdAccount = createRegistrationAcknowledgement();
  const existingAccount = createRegistrationAcknowledgement();

  assert.equal(createdAccount.status, 202);
  assert.equal(existingAccount.status, 202);
  assert.deepEqual(await createdAccount.json(), await existingAccount.json());
  assert.equal(createdAccount.headers.get("cache-control"), "no-store");

  const route = await readFile(new URL("../src/app/api/auth/register/route.ts", import.meta.url), "utf8");
  assert.equal((route.match(/return createRegistrationAcknowledgement\(\)/g) ?? []).length, 4);
  assert.match(route, /isStagingRecipientAllowed\(email/);
  assert.match(route, /error\.code === "23505"[\s\S]*?return createRegistrationAcknowledgement\(\)/);
  assert.match(route, /registrationStage = "insert_profile"/);
  assert.match(route, /registrationStage = "insert_verification_token"/);
  assert.match(route, /logRegistrationFailure\(error, registrationStage/);
});

test("registration diagnostics expose only safe stage and PostgreSQL metadata", () => {
  const records = [];
  const error = Object.assign(new Error("email=person@example.test password=sentinel token=private"), {
    code: "23502",
    constraint: "profiles_display_name_check",
    detail: "private row data",
  });

  logRegistrationFailure(error, "insert_profile", true, (...args) => records.push(args));

  assert.deepEqual(records, [["Registration request could not be completed.", {
    stage: "insert_profile",
    errorType: "DatabaseError",
    pgCode: "23502",
    constraint: "profiles_display_name_check",
    rollbackFailed: true,
  }]]);
  assert.doesNotMatch(JSON.stringify(records), /person@example\.test|sentinel|private row data/);

  const unsafe = [];
  logRegistrationFailure({ code: "password=secret", constraint: "email=private@example.test" }, "password=secret", false, (...args) => unsafe.push(args));
  assert.deepEqual(unsafe, [["Registration request could not be completed.", {
    stage: "unknown",
    errorType: "NonErrorThrow",
    pgCode: null,
    constraint: null,
    rollbackFailed: false,
  }]]);
});

test("missing accounts and incorrect passwords share the same login failure response", async () => {
  const missingAccount = createLoginFailureAcknowledgement();
  const wrongPassword = createLoginFailureAcknowledgement();

  assert.equal(missingAccount.status, 401);
  assert.equal(wrongPassword.status, 401);
  const missingBody = await missingAccount.json();
  assert.deepEqual(missingBody, await wrongPassword.json());
  assert.equal(missingAccount.headers.get("cache-control"), "no-store");

  const route = await readFile(new URL("../src/app/api/auth/login/route.ts", import.meta.url), "utf8");
  assert.match(route, /user\?\.password_hash \?\? DUMMY_PASSWORD_HASH/);
  assert.match(route, /if \(!user \|\| !passwordMatches\)/);
  assert.ok(route.indexOf("if (!user || !passwordMatches)") < route.indexOf("emailVerificationRequired: true"));
});

test("authenticated password change is session-bound, CSRF-checked, rate-limited, and invalidates other sessions", async () => {
  const route = await readFile(new URL("../src/app/api/auth/change-password/route.ts", import.meta.url), "utf8");
  assert.match(route, /isSameOriginRequest\(request\)/);
  assert.match(route, /getCurrentUser\(\)/);
  assert.match(route, /password-change:user:\$\{user\.id\}/);
  assert.match(route, /verifyPassword\(currentPassword/);
  assert.match(route, /getCurrentSessionTokenHash\(\)/);
  assert.match(route, /DELETE FROM sessions WHERE user_id = \$1 AND token_hash <> \$2/);
  assert.match(route, /await client\.query\("BEGIN"\)/);
  assert.match(route, /await client\.query\("COMMIT"\)/);
  assert.match(route, /rollbackAndReleaseClient\(client\)/);
});

test("couple entry API scopes every operation to the signed-in member's couple", async () => {
  const route = await readFile(new URL("../src/app/api/couples/entries/route.ts", import.meta.url), "utf8");
  assert.match(route, /getCurrentUser\(\)/);
  assert.match(route, /SELECT couple_id FROM couple_members WHERE user_id = \$1/);
  assert.match(route, /WHERE entry\.couple_id = \$1 AND entry\.kind = \$2::text/);
  assert.match(route, /WHERE id = \$1 AND couple_id = \$2 AND kind = \$8/);
  assert.match(route, /DELETE FROM couple_entries WHERE id = \$1 AND couple_id = \$2 AND kind = \$3/);
  assert.equal((route.match(/isSameOriginRequest\(request\)/g) ?? []).length, 3);
  assert.match(route, /couple-entries:\$\{operation\}:user:\$\{userId\}/);
  assert.match(route, /ENTRY_KINDS/);
  assert.match(route, /async function beginMembershipTransaction/);
  assert.ok(route.indexOf("SELECT id FROM users WHERE id = $1 FOR UPDATE") < route.indexOf("SELECT id FROM couples WHERE id = $1 FOR UPDATE"));
  assert.ok(route.indexOf("SELECT id FROM couples WHERE id = $1 FOR UPDATE") < route.indexOf("SELECT 1 FROM couple_members WHERE user_id = $1 AND couple_id = $2 FOR UPDATE"));
  assert.equal((route.match(/beginMembershipTransaction\(membership\.user\.id\)/g) ?? []).length, 10, "all mutating entry actions must revalidate membership under the couple lock");
  assert.match(route, /transaction\.client\.query\("ROLLBACK"\)/);
  assert.match(route, /transaction\.client\.release\(destroy\)/);
});

test("invite links preserve the return path and require an explicit acceptance action", async () => {
  const route = await readFile(new URL("../src/app/join/[token]/page.tsx", import.meta.url), "utf8");
  assert.match(route, /new URLSearchParams\(\{ next: path \}\)/);
  assert.match(route, /async function checkSession\(\)/);
  assert.match(route, /async function acceptInvite\(\)/);
  assert.match(route, /onClick=\{acceptInvite\}/);
  assert.doesNotMatch(route.slice(route.indexOf("async function checkSession"), route.indexOf("async function acceptInvite")), /\/api\/couples\/join/);
  assert.match(route, /Принять приглашение/);
});

test("owners can create replacement invitations only while the space has a free member slot", async () => {
  const route = await readFile(new URL("../src/app/api/couples/invite/route.ts", import.meta.url), "utf8");
  const component = await readFile(new URL("../src/app/space/invite-panel.tsx", import.meta.url), "utf8");
  assert.match(route, /role !== "owner"/);
  assert.ok(route.indexOf("SELECT id FROM users WHERE id = $1 FOR UPDATE") < route.indexOf("SELECT couple_id, role"));
  assert.ok(route.indexOf("SELECT id FROM couples WHERE id = $1 FOR UPDATE") < route.indexOf("SELECT role FROM couple_members WHERE user_id = $1 AND couple_id = $2 FOR UPDATE"));
  assert.match(route, /SELECT id FROM couples WHERE id = \$1 FOR UPDATE/);
  assert.match(route, /members\.rows\.length >= 2/);
  assert.match(route, /createCoupleInvite\(client, coupleId, user\.id\)/);
  assert.match(component, /fetch\("\/api\/couples\/invite", \{ method: "POST" \}\)/);
  assert.match(component, /Предыдущее приглашение больше не действует/);
  assert.match(route, /export async function DELETE\(request: Request\)/);
  assert.match(component, /Отозвать приглашение/);
});

test("couple name changes require same-origin owner membership and bounded input", async () => {
  const route = await readFile(new URL("../src/app/api/couples/mine/route.ts", import.meta.url), "utf8");
  const page = await readFile(new URL("../src/app/space/page.tsx", import.meta.url), "utf8");
  assert.match(route, /export async function PATCH/);
  assert.match(route, /isSameOriginRequest\(request\)/);
  assert.match(route, /role !== "owner"/);
  assert.match(route, /name\.length > 60/);
  assert.ok(route.indexOf("SELECT id FROM users WHERE id = $1 FOR UPDATE") < route.indexOf("SELECT couple_id FROM couple_members WHERE user_id = $1 LIMIT 1"));
  assert.ok(route.indexOf("SELECT id FROM couples WHERE id = $1 FOR UPDATE") < route.indexOf("SELECT role FROM couple_members WHERE user_id = $1 AND couple_id = $2 FOR UPDATE"));
  assert.match(route, /await client\.query\("COMMIT"\)/);
  assert.match(route, /WHERE id = \$1\s+RETURNING id, name, created_at/);
  assert.match(page, /method: "PATCH"/);
  assert.match(page, /Название пространства/);
});

test("couple departure preserves a partner's access and requires explicit solo deletion", () => {
  const ownerLeaves = planCoupleDeparture([
    { user_id: "owner", role: "owner" },
    { user_id: "partner", role: "member" },
  ], "owner", false);
  assert.deepEqual(ownerLeaves, { kind: "leave-space", newOwnerId: "partner" });

  const memberLeaves = planCoupleDeparture([
    { user_id: "owner", role: "owner" },
    { user_id: "partner", role: "member" },
  ], "partner", false);
  assert.deepEqual(memberLeaves, { kind: "leave-space", newOwnerId: null });

  assert.deepEqual(planCoupleDeparture([{ user_id: "solo", role: "owner" }], "solo", false), { kind: "confirm-solo-deletion" });
  assert.deepEqual(planCoupleDeparture([{ user_id: "solo", role: "owner" }], "solo", true), { kind: "delete-solo-space" });
  assert.deepEqual(planCoupleDeparture([{ user_id: "x" }, { user_id: "y" }, { user_id: "z" }], "x", true), { kind: "invalid-membership" });
});

test("leave API serializes membership changes and deletes a two-member space never", async () => {
  const route = await readFile(new URL("../src/app/api/couples/leave/route.ts", import.meta.url), "utf8");
  const join = await readFile(new URL("../src/app/api/couples/join/route.ts", import.meta.url), "utf8");
  assert.match(route, /isSameOriginRequest\(request\)/);
  assert.match(route, /SELECT id FROM users WHERE id = \$1 FOR UPDATE/);
  assert.match(route, /ORDER BY user_id FOR UPDATE/);
  assert.ok(route.indexOf("SELECT id FROM couples WHERE id = $1 FOR UPDATE") < route.indexOf("ORDER BY user_id FOR UPDATE"));
  assert.doesNotMatch(route, /SELECT couple_id FROM couple_members WHERE user_id = \$1 FOR UPDATE/);
  assert.match(route, /DELETE FROM couples WHERE id = \$1/);
  assert.match(route, /departure\.kind === "delete-solo-space"/);
  assert.match(route, /UPDATE couple_members SET role = 'owner'/);
  assert.match(route, /DELETE FROM couple_members WHERE couple_id = \$1 AND user_id = \$2/);
  assert.ok(join.indexOf("SELECT id FROM users WHERE id = $1 FOR UPDATE") < join.indexOf("SELECT id FROM couples WHERE id = $1 FOR UPDATE"));
});

test("PWA metadata describes the Russian app and hides private pages from search", async () => {
  const manifest = await readFile(new URL("../src/app/manifest.ts", import.meta.url), "utf8");
  const rootLayout = await readFile(new URL("../src/app/layout.tsx", import.meta.url), "utf8");
  assert.match(manifest, /display: "standalone"/);
  assert.match(manifest, /lang: "ru"/);
  assert.match(rootLayout, /canonical: "\/"/);
  assert.match(rootLayout, /openGraph:/);
  const config = await readFile(new URL("../next.config.ts", import.meta.url), "utf8");
  assert.match(config, /Content-Security-Policy/);
  assert.match(config, /Strict-Transport-Security/);
  const { shouldUpgradeInsecureRequests } = await import("../src/lib/security-headers-core.mjs");
  assert.equal(shouldUpgradeInsecureRequests("https://stage.only-two.ru"), true);
  assert.equal(shouldUpgradeInsecureRequests("http://127.0.0.1:39177"), false);
  assert.equal(shouldUpgradeInsecureRequests("not a url"), true);
  for (const route of ["../src/app/auth/layout.tsx", "../src/app/setup/layout.tsx", "../src/app/space/layout.tsx", "../src/app/join/[token]/layout.tsx"]) {
    const source = await readFile(new URL(route, import.meta.url), "utf8");
    assert.match(source, /index: false/);
  }
});

test("API logs contain only fixed messages and never exception values", async () => {
  const routes = [
    "../src/app/api/auth/change-password/route.ts",
    "../src/app/api/auth/check-email/route.ts",
    "../src/app/api/auth/forgot-password/route.ts",
    "../src/app/api/auth/login/route.ts",
    "../src/app/api/auth/logout/route.ts",
    "../src/app/api/auth/me/route.ts",
    "../src/app/api/auth/register/route.ts",
    "../src/app/api/auth/resend-verification/route.ts",
    "../src/app/api/auth/reset-password/route.ts",
    "../src/app/api/auth/verify-email/route.ts",
    "../src/app/api/calendar/events/route.ts",
    "../src/app/api/couples/albums/route.ts",
    "../src/app/api/couples/create/route.ts",
    "../src/app/api/couples/entries/route.ts",
    "../src/app/api/couples/invite/route.ts",
    "../src/app/api/couples/join/route.ts",
    "../src/app/api/couples/leave/route.ts",
    "../src/app/api/couples/mine/route.ts",
    "../src/app/api/couples/photos/route.ts",
    "../src/app/api/couples/photos/[id]/route.ts",
    "../src/app/api/couples/milestones/route.ts",
    "../src/app/api/internal/storage-cleanup/route.ts",
    "../src/app/api/profile/route.ts",
    "../src/app/api/profile/avatar/route.ts",
    "../src/app/api/profile/preferences/route.ts",
    "../src/app/api/profile/wishlist/route.ts",
    "../src/app/api/profile/wishlist/image/route.ts",
  ];
  const diagnosticRoutes = new Set([
    "../src/app/api/couples/photos/route.ts",
    "../src/app/api/profile/avatar/route.ts",
    "../src/app/api/profile/wishlist/image/route.ts",
    "../src/app/api/calendar/events/route.ts",
  ]);
  for (const route of routes) {
    const source = await readFile(new URL(route, import.meta.url), "utf8");
    for (const match of source.matchAll(/console\.error\(([^)]*)\)/gu)) {
      if (route === "../src/app/api/calendar/events/route.ts" && /safeDatabaseDiagnostic/u.test(match[1])) {
        assert.match(match[1], /^\s*"[^"\n]*",\s*safeDatabaseDiagnostic\(error,\s*failureStage,\s*requestId$/u, `${route} should log only its safe database diagnostic`);
      } else if (diagnosticRoutes.has(route) && /\bdiagnostic\b/u.test(match[1])) {
        assert.match(match[1], /^\s*"[^"\n]*",\s*diagnostic\s*$/u, `${route} should log only its safe diagnostic object`);
      } else {
        assert.match(match[1], /^\s*"[^"\n]*"\s*$/u, `${route} should log only a fixed message`);
      }
    }
    if (diagnosticRoutes.has(route) && route !== "../src/app/api/calendar/events/route.ts") {
      assert.match(source, /diagnoseImageFailure\(error, failureStage, requestId(?:, rlsContextStatus \?\? undefined)?\)/u);
    }
  }
});

test("every state-changing API route checks the configured same-origin policy", async () => {
  const routes = [
    "../src/app/api/auth/change-password/route.ts",
    "../src/app/api/auth/check-email/route.ts",
    "../src/app/api/auth/forgot-password/route.ts",
    "../src/app/api/auth/login/route.ts",
    "../src/app/api/auth/logout/route.ts",
    "../src/app/api/auth/register/route.ts",
    "../src/app/api/auth/resend-verification/route.ts",
    "../src/app/api/auth/reset-password/route.ts",
    "../src/app/api/auth/verify-email/route.ts",
    "../src/app/api/calendar/events/route.ts",
    "../src/app/api/couples/albums/route.ts",
    "../src/app/api/couples/create/route.ts",
    "../src/app/api/couples/entries/route.ts",
    "../src/app/api/couples/invite/route.ts",
    "../src/app/api/couples/join/route.ts",
    "../src/app/api/couples/leave/route.ts",
    "../src/app/api/couples/mine/route.ts",
    "../src/app/api/couples/photos/route.ts",
    "../src/app/api/couples/milestones/route.ts",
    "../src/app/api/profile/route.ts",
    "../src/app/api/profile/avatar/route.ts",
    "../src/app/api/profile/preferences/route.ts",
    "../src/app/api/profile/wishlist/route.ts",
    "../src/app/api/profile/wishlist/image/route.ts",
  ];
  for (const route of routes) {
    const source = await readFile(new URL(route, import.meta.url), "utf8");
    assert.match(source, /isSameOriginRequest\(request\)/, `${route} should enforce CSRF origin checks`);
  }
});

test("couple entries migration matches the baseline and only adds scoped content storage", async () => {
  const migration = await readFile(new URL("../database/migrations/2026120801_couple_entries.sql", import.meta.url), "utf8");
  const schema = await readFile(new URL("../database/schema.sql", import.meta.url), "utf8");
  assert.match(migration, /CREATE TABLE IF NOT EXISTS couple_entries/);
  assert.match(migration, /REFERENCES couples\(id\) ON DELETE CASCADE/);
  assert.match(migration, /kind IN \('plan', 'memory', 'collection', 'note', 'goal', 'habit'\)/);
  assert.match(migration, /couple_entries_couple_kind_created_idx/);
  assert.match(migration, /couple_entries_couple_plan_date_idx/);
  assert.match(schema, /CREATE TABLE IF NOT EXISTS couple_entries/);
  assert.doesNotMatch(migration, /^\s*(DROP|DELETE\s+FROM|UPDATE\s+[a-z_]|TRUNCATE)\b/im);
  const checker = await readFile(new URL("../scripts/check-schema.mjs", import.meta.url), "utf8");
  assert.match(checker, /couple_entries: \["id", "couple_id", "kind", "title"/);
  assert.match(checker, /couple entries kind and creation index/);
  assert.match(checker, /couple plan date index/);
});

test("couple photos migration is additive, repeatable, scoped, and matches the baseline", async () => {
  const migration = await readFile(new URL("../database/migrations/2026120802_couple_photos.sql", import.meta.url), "utf8");
  const schema = await readFile(new URL("../database/schema.sql", import.meta.url), "utf8");
  assert.match(migration, /ALTER TABLE profiles ADD COLUMN IF NOT EXISTS avatar_key/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS couple_photos/);
  assert.match(migration, /REFERENCES couples\(id\) ON DELETE CASCADE/);
  assert.match(migration, /REFERENCES couple_entries\(id\) ON DELETE SET NULL/);
  assert.match(migration, /content_type IN \('image\/jpeg', 'image\/png', 'image\/webp'\)/);
  assert.match(migration, /byte_size BETWEEN 1 AND 10485760/);
  assert.match(migration, /couple_photos_couple_created_idx/);
  assert.match(migration, /couple_photos_entry_idx/);
  assert.match(schema, /avatar_key TEXT/);
  assert.match(schema, /CREATE TABLE IF NOT EXISTS couple_photos/);
  assert.doesNotMatch(migration, /^\s*(DROP|DELETE\s+FROM|UPDATE\s+[a-z_]|TRUNCATE)\b/im);
  const checker = await readFile(new URL("../scripts/check-schema.mjs", import.meta.url), "utf8");
  assert.match(checker, /couple_photos: \["id", "couple_id", "entry_id"/);
  assert.match(checker, /couple photos chronology index/);
  assert.match(checker, /couple photo MIME constraint/);
  assert.ok("2026120801_couple_entries.sql" < "2026120802_couple_photos.sql", "the photo migration must follow the entries migration");
  assert.doesNotMatch(migration, /CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?!IF\s+NOT\s+EXISTS)/i);
});

test("calendar-photo links and favorites reuse existing private photo objects", async () => {
  const migration = await readFile(new URL("../database/migrations/2026120903_photo_calendar_links.sql", import.meta.url), "utf8");
  const schema = await readFile(new URL("../database/schema.sql", import.meta.url), "utf8");
  const checker = await readFile(new URL("../scripts/check-schema.mjs", import.meta.url), "utf8");
  assert.match(migration, /ADD COLUMN IF NOT EXISTS calendar_event_id UUID/u);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS is_favorite BOOLEAN NOT NULL DEFAULT FALSE/u);
  assert.match(migration, /REFERENCES calendar_events\(id\) ON DELETE SET NULL/u);
  assert.match(migration, /CREATE INDEX IF NOT EXISTS couple_photos_calendar_event_idx/u);
  assert.match(schema, /calendar_event_id UUID/u);
  assert.match(schema, /is_favorite BOOLEAN NOT NULL DEFAULT FALSE/u);
  assert.match(checker, /calendar_event_id.*is_favorite/u);
  assert.doesNotMatch(migration, /\b(DROP TABLE|TRUNCATE|DELETE FROM)\b/iu);
});

test("storage deletion outbox migration matches baseline and keeps retry state durable", async () => {
  const migration = await readFile(new URL("../database/migrations/2026120803_storage_deletion_outbox.sql", import.meta.url), "utf8");
  const schema = await readFile(new URL("../database/schema.sql", import.meta.url), "utf8");
  const checker = await readFile(new URL("../scripts/check-schema.mjs", import.meta.url), "utf8");
  assert.match(migration, /CREATE TABLE IF NOT EXISTS object_storage_deletions/);
  assert.match(migration, /object_key TEXT PRIMARY KEY CHECK \(object_key LIKE 'avatars\/%' OR object_key LIKE 'couples\/%'\)/);
  assert.match(migration, /attempts INTEGER NOT NULL DEFAULT 0 CHECK \(attempts >= 0\)/);
  assert.match(migration, /next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW\(\)/);
  assert.match(migration, /object_storage_deletions_retry_idx/);
  assert.match(schema, /CREATE TABLE IF NOT EXISTS object_storage_deletions/);
  assert.match(checker, /object_storage_deletions: \["object_key", "enqueued_at", "attempts", "next_attempt_at", "last_attempt_at"\]/);
  assert.doesNotMatch(migration, /^\s*(DROP|DELETE\s+FROM|UPDATE\s+[a-z_]|TRUNCATE)\b/im);
});

test("photo and avatar APIs enforce same-origin, pair membership, and private storage", async () => {
  const photo = await readFile(new URL("../src/app/api/couples/photos/route.ts", import.meta.url), "utf8");
  const photoView = await readFile(new URL("../src/app/api/couples/photos/[id]/route.ts", import.meta.url), "utf8");
  const avatar = await readFile(new URL("../src/app/api/profile/avatar/route.ts", import.meta.url), "utf8");
  assert.match(photo, /isSameOriginRequest\(request\)/);
  assert.match(photo, /SELECT couple_id FROM couple_members WHERE user_id = \$1/);
  assert.match(photo, /objectStorage\.validateAndPromoteImage\(pendingKey, objectKey\)/);
  assert.match(photo, /readBoundedJson\(request, 16 \* 1024\)/);
  assert.match(photo, /MAX_UPLOAD_BYTES = 40 \* 1024 \* 1024/);
  assert.match(photo, /pg_advisory_xact_lock/);
  assert.match(photoView, /WHERE p\.id = \$1 AND cm\.user_id = \$2/);
  assert.match(avatar, /isSameOriginRequest\(request\)/);
  assert.match(avatar, /readBoundedJson\(request, 16 \* 1024\)/);
  assert.match(avatar, /SELECT id FROM users WHERE id = \$1 FOR UPDATE/);
  const storage = await readFile(new URL("../src/lib/object-storage.ts", import.meta.url), "utf8");
  assert.match(storage, /export interface ObjectStorageAdapter/);
  assert.match(storage, /export const objectStorage: ObjectStorageAdapter/);
  assert.match(storage, /endpoint: config\.endpoint/);
  assert.match(storage, /env\.S3_ENDPOINT/);
  assert.match(storage, /assertStagingS3Config/);
  assert.match(storage, /endpoint\.protocol === "https:" && endpoint\.hostname === "s3\.twcstorage\.ru"/);
  assert.match(storage, /region === "ru-1"/);
  assert.match(storage, /IfMatch: etag/);
  assert.match(storage, /Range: `bytes=0-/);
  assert.match(storage, /PutObjectCommand/);
  assert.doesNotMatch(storage, /CopyObjectCommand|inspectImage|promoteImage/);
  const invite = await readFile(new URL("../src/app/api/couples/invite/route.ts", import.meta.url), "utf8");
  const invitePanel = await readFile(new URL("../src/app/space/invite-panel.tsx", import.meta.url), "utf8");
  assert.match(invite, /export async function DELETE\(request: Request\)/);
  assert.match(invite, /DELETE FROM couple_invites WHERE couple_id = \$1/);
  assert.match(invitePanel, /Отозвать приглашение/);
});

test("uploaded images are decoded, MIME-matched, bounded, and re-encoded", async () => {
  const sharp = (await import("sharp")).default;
  const { normalizeImageBuffer } = await import("../src/lib/image-validation.mjs");
  const validPng = await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 10, g: 20, b: 30 } } }).png().toBuffer();
  const normalized = await normalizeImageBuffer(validPng, "image/png");
  assert.ok(normalized);
  assert.equal(normalized.contentType, "image/png");
  assert.equal((await sharp(normalized.body).metadata()).format, "png");
  assert.equal(await normalizeImageBuffer(validPng, "image/jpeg"), null);
  assert.equal(await normalizeImageBuffer(Buffer.from("not an image"), "image/png"), null);
  const oversized = await sharp({ create: { width: 10_001, height: 1, channels: 3, background: "red" } }).png().toBuffer();
  assert.equal(await normalizeImageBuffer(oversized, "image/png"), null);
});

test("JSON API bodies are byte-bounded, including requests without Content-Length", async () => {
  const { readBoundedJson } = await import("../src/lib/request-input.mjs");
  const jsonHeaders = { "Content-Type": "application/json" };
  assert.deepEqual(await readBoundedJson(new Request("https://two.example/api", { method: "POST", headers: jsonHeaders, body: JSON.stringify({ action: "complete" }) }), 128), { action: "complete" });
  assert.equal(await readBoundedJson(new Request("https://two.example/api", { method: "POST", headers: jsonHeaders, body: JSON.stringify({ value: "x".repeat(200) }) }), 32), null);
  assert.equal(await readBoundedJson(new Request("https://two.example/api", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "{}" }), 32), null);
  const chunked = new Request("https://two.example/api", { method: "POST", headers: jsonHeaders, body: new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(`{"value":"${"x".repeat(100)}"}`)); controller.close(); } }), duplex: "half" });
  assert.equal(await readBoundedJson(chunked, 32), null);
});

test("all JSON API request bodies go through the bounded JSON reader", async () => {
  const routes = [
    "../src/app/api/auth/change-password/route.ts",
    "../src/app/api/auth/check-email/route.ts",
    "../src/app/api/auth/forgot-password/route.ts",
    "../src/app/api/auth/login/route.ts",
    "../src/app/api/auth/register/route.ts",
    "../src/app/api/auth/resend-verification/route.ts",
    "../src/app/api/auth/reset-password/route.ts",
    "../src/app/api/auth/verify-email/route.ts",
    "../src/app/api/couples/create/route.ts",
    "../src/app/api/couples/join/route.ts",
    "../src/app/api/couples/leave/route.ts",
    "../src/app/api/couples/mine/route.ts",
    "../src/app/api/couples/entries/route.ts",
    "../src/app/api/couples/photos/route.ts",
    "../src/app/api/profile/route.ts",
    "../src/app/api/profile/avatar/route.ts",
  ];
  for (const route of routes) {
    const source = await readFile(new URL(route, import.meta.url), "utf8");
    assert.doesNotMatch(source, /request\.json\(\)/, `${route} should not buffer unbounded JSON bodies`);
    assert.match(source, /readBoundedJson/);
  }
});

test("object storage deletion failures leave photo and avatar metadata retryable", async () => {
  const photos = await readFile(new URL("../src/app/api/couples/photos/route.ts", import.meta.url), "utf8");
  const avatar = await readFile(new URL("../src/app/api/profile/avatar/route.ts", import.meta.url), "utf8");
  const leave = await readFile(new URL("../src/app/api/couples/leave/route.ts", import.meta.url), "utf8");
  assert.ok(photos.indexOf("await enqueueObjectDeletions(client, [photo.rows[0].object_key, photo.rows[0].thumbnail_key]") < photos.indexOf('DELETE FROM couple_photos WHERE id = $1 AND couple_id = $2'));
  assert.ok(avatar.indexOf("if (oldKey) await enqueueObjectDeletions(client, [oldKey])") < avatar.indexOf("UPDATE profiles SET avatar_key = NULL"));
  assert.ok(leave.indexOf("await enqueueObjectDeletions(client, photoKeys.rows.flatMap") < leave.indexOf('DELETE FROM couples WHERE id = $1'));
});

test("PWA service worker caches public assets only and provides an offline fallback", async () => {
  const worker = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");
  const offline = await readFile(new URL("../public/offline.html", import.meta.url), "utf8");
  const runtime = await readFile(new URL("../src/app/pwa-runtime.tsx", import.meta.url), "utf8");
  assert.match(worker, /url\.pathname\.startsWith\("\/api\/"\)/);
  assert.match(worker, /request\.mode === "navigate"/);
  assert.match(worker, /Cache-Control/);
  assert.match(worker, /skipWaiting/);
  assert.match(offline, /личные данные откроются/);
  assert.match(runtime, /navigator\.serviceWorker\.register\("\/sw\.js"/);
  assert.match(runtime, /navigator\.onLine/);
});

test("SMTP failure logs a fixed message without the error details", () => {
  const records = [];
  const smtpError = new Error("recipient=private@example.test password=sentinel-secret");

  logVerificationEmailFailure(smtpError, (...args) => records.push(args));

  assert.deepEqual(records, [["Verification email delivery failed."]]);
  assert.doesNotMatch(JSON.stringify(records), /private@example\.test|sentinel-secret/);
});

test("failed rollback destroys the PostgreSQL client", async () => {
  const events = [];
  const client = {
    async query(sql) {
      events.push(["query", sql]);
      throw new Error("simulated rollback failure");
    },
    release(destroy) { events.push(["release", destroy]); },
  };

  assert.equal(await rollbackAndReleaseClient(client), true);
  assert.deepEqual(events, [["query", "ROLLBACK"], ["release", true]]);
});

test("S3 deletion outbox commits successful deletes and retains temporary failures", async () => {
  const { processObjectDeletionBatch } = await import("../src/lib/storage-cleanup-core.mjs");
  const events = [];
  const client = {
    async query(sql, values) {
      events.push([sql, values]);
      if (sql.startsWith("SELECT object_key")) return { rows: [{ object_key: "couples/one/photo-a" }, { object_key: "avatars/user/photo-b" }] };
      return { rows: [] };
    },
    release(destroy) { events.push(["release", destroy]); },
  };
  const storage = { async deleteStoredImage(key) { events.push(["s3-delete", key]); if (key.endsWith("photo-b")) throw new Error("transient provider error"); } };
  assert.deepEqual(await processObjectDeletionBatch(client, storage, 1000), { deleted: 1, failed: 1 });
  assert.ok(events.findIndex(([sql]) => sql === "BEGIN") < events.findIndex(([sql]) => sql.startsWith("SELECT object_key")));
  assert.ok(events.some(([sql]) => sql.startsWith("DELETE FROM object_storage_deletions")));
  assert.ok(events.some(([sql]) => sql.startsWith("UPDATE object_storage_deletions")));
  assert.match(events.find(([sql]) => sql.startsWith("UPDATE object_storage_deletions"))[0], /power\(2, LEAST\(attempts, 8\)\)/);
  assert.ok(events.findIndex(([sql]) => sql === "COMMIT") < events.findIndex(([kind]) => kind === "release"));
  assert.deepEqual(events.at(-1), ["release", false]);
});

test("S3 deletion outbox rolls back and destroys its client if rollback fails", async () => {
  const { processObjectDeletionBatch } = await import("../src/lib/storage-cleanup-core.mjs");
  const events = [];
  const client = {
    async query(sql) { events.push(sql); if (sql.startsWith("SELECT object_key")) throw new Error("database failure"); if (sql === "ROLLBACK") throw new Error("rollback failure"); return { rows: [] }; },
    release(destroy) { events.push(["release", destroy]); },
  };
  await assert.rejects(processObjectDeletionBatch(client, { async deleteStoredImage() {} }, 1));
  assert.deepEqual(events.slice(-2), ["ROLLBACK", ["release", true]]);
});

test("storage cleanup endpoint requires a high-entropy bearer and never returns object keys", async () => {
  const route = await readFile(new URL("../src/app/api/internal/storage-cleanup/route.ts", import.meta.url), "utf8");
  assert.match(route, /STORAGE_CLEANUP_SECRET/);
  assert.match(route, /timingSafeEqual/);
  assert.match(route, /Buffer\.byteLength\(expected, "utf8"\) < 32/);
  assert.match(route, /processObjectDeletionQueue\(10\)/);
  assert.doesNotMatch(route, /object_key|accessKeyId|secretAccessKey/);
});

test("repository-root ignore rules exclude local secrets, backups, and private keys", async () => {
  const ignoreRules = await readFile(process.env.TWO_TEST_REPOSITORY_GITIGNORE ?? new URL("../../.gitignore", import.meta.url), "utf8");
  assert.match(ignoreRules, /^\/Pass\/$/m);
  assert.match(ignoreRules, /^\*\*\/\.env\.local$/m);
  assert.match(ignoreRules, /^\*\*\/Pass\/$/m);
  assert.match(ignoreRules, /^\*\*\/backups?\/$/m);
  assert.match(ignoreRules, /^\/auth-page\.backup\.tsx$/m);
  assert.match(ignoreRules, /^\*\.backup\.\*$/m);
  assert.match(ignoreRules, /^\*\*\/\*-backup\.\*$/m);
  assert.match(ignoreRules, /^\*\*\/\*_backup\.\*$/m);
  assert.match(ignoreRules, /^\*\.key$/m);
  assert.match(ignoreRules, /^\*\.p12$/m);
  assert.match(ignoreRules, /^\*\.jks$/m);
});

test("all transactional API routes use rollback-safe client release", async () => {
  const routes = [
    "../src/app/api/auth/change-password/route.ts",
    "../src/app/api/auth/register/route.ts",
    "../src/app/api/auth/verify-email/route.ts",
    "../src/app/api/auth/forgot-password/route.ts",
    "../src/app/api/auth/resend-verification/route.ts",
    "../src/app/api/auth/reset-password/route.ts",
    "../src/app/api/couples/create/route.ts",
    "../src/app/api/couples/invite/route.ts",
    "../src/app/api/couples/join/route.ts",
  ];

  for (const route of routes) {
    const source = await readFile(new URL(route, import.meta.url), "utf8");
    assert.match(source, /rollbackAndReleaseClient/, `${route} should use safe rollback handling`);
    assert.doesNotMatch(source, /client\.query\(["']ROLLBACK["']\)\.catch/, `${route} must not silently release after rollback failure`);
  }
});

test("migration enforces invitation storage and member capacity", async () => {
  const { readFile } = await import("node:fs/promises");
  const sql = await readFile(new URL("../database/migrations/2026120701_invites_rate_limits.sql", import.meta.url), "utf8");
  assert.match(sql, /ADD COLUMN IF NOT EXISTS link_token_hash/);
  assert.match(sql, /FROM pg_index i/);
  assert.match(sql, /i\.indpred IS NULL OR lower\(regexp_replace/);
  assert.match(sql, /i\.indisvalid/);
  assert.match(sql, /CREATE UNIQUE INDEX couple_invites_link_token_hash_unique/);
  assert.match(sql, /pg_advisory_lock|FOR UPDATE/);
  assert.match(sql, /BEFORE INSERT OR UPDATE OF couple_id ON couple_members/);
  assert.match(sql, /at most two members/);
});

test("database scripts require explicit allowlisted non-production targets", async () => {
  const { assertExplicitProductionMigrationTarget, assertExplicitProductionMigrationsTarget, assertNonProductionDbTarget } = await import("../scripts/db-target-guard.mjs");
  const env = {
    DB_HOST: "localhost",
    DB_PORT: "5432",
    DB_NAME: "two_test",
    PRODUCTION_DB_TARGETS: JSON.stringify([{ host: "db.prod.example", port: 5432, database: "two" }]),
    NONPRODUCTION_DB_ALLOWLIST: JSON.stringify([{ host: "localhost", port: 5432, database: "two_test" }]),
    ALLOW_NONPRODUCTION_DB_MIGRATIONS: "1",
    ALLOW_NONPRODUCTION_DB_CHECK: "1",
    ALLOW_NONPRODUCTION_DB_SCHEMA: "1",
  };
  assert.deepEqual(assertNonProductionDbTarget(env, "migrate"), { host: "localhost", port: 5432, database: "two_test" });
  assert.deepEqual(assertNonProductionDbTarget(env, "baseline"), { host: "localhost", port: 5432, database: "two_test" });
  assert.throws(() => assertNonProductionDbTarget({ ...env, NODE_ENV: "production" }, "migrate"), /production application environment/);
  assert.throws(() => assertNonProductionDbTarget({ ...env, APP_URL: "https://only-two.ru" }, "migrate"), /production application origin/);
  assert.throws(() => assertNonProductionDbTarget({ ...env, DB_HOST: "db.prod.example", DB_NAME: "two", DB_PORT: "5432" }, "migrate"), /production database/);
  assert.throws(() => assertNonProductionDbTarget({ ...env, DB_NAME: "two" }, "migrate"), /not in NONPRODUCTION_DB_ALLOWLIST/);
  assert.throws(() => assertNonProductionDbTarget({ ...env, PRODUCTION_DB_TARGETS: undefined }, "migrate"), /PRODUCTION_DB_TARGETS/);
  assert.throws(() => assertNonProductionDbTarget({ ...env, NONPRODUCTION_DB_ALLOWLIST: undefined }, "migrate"), /NONPRODUCTION_DB_ALLOWLIST must be configured/);
  assert.throws(() => assertNonProductionDbTarget({ ...env, NONPRODUCTION_DB_ALLOWLIST: "[]" }, "migrate"), /non-empty JSON array/);
  assert.throws(() => assertNonProductionDbTarget({ ...env, NONPRODUCTION_DB_ALLOWLIST: JSON.stringify([{ host: "db.prod.example", port: 5432, database: "two" }]) }, "migrate"), /production target is present/);
  assert.throws(() => assertNonProductionDbTarget({ ...env, ALLOW_NONPRODUCTION_DB_CHECK: undefined }, "check"), /ALLOW_NONPRODUCTION_DB_CHECK/);
  assert.throws(() => assertNonProductionDbTarget(env, "anything"), /Unknown database operation/);

  const productionEnv = {
    DB_HOST: "db.prod.example",
    DB_PORT: "5432",
    DB_NAME: "default_db",
    ONE_TIME_PRODUCTION_DB_HOST: "db.prod.example",
    ONE_TIME_PRODUCTION_DB_PORT: "5432",
    ONE_TIME_PRODUCTION_DB_NAME: "default_db",
    PRODUCTION_DB_TARGETS: JSON.stringify([{ host: "db.prod.example", port: 5432, database: "default_db" }]),
    NONPRODUCTION_DB_ALLOWLIST: JSON.stringify([{ host: "localhost", port: 5432, database: "two_test" }]),
    ALLOW_PRODUCTION_MIGRATION_ONCE: "1",
    NODE_ENV: "production",
    APP_URL: "https://only-two.ru",
  };
  assert.deepEqual(assertExplicitProductionMigrationTarget(productionEnv), { host: "db.prod.example", port: 5432, database: "default_db" });
  assert.throws(() => assertExplicitProductionMigrationTarget({ ...productionEnv, ALLOW_PRODUCTION_MIGRATION_ONCE: undefined }), /ALLOW_PRODUCTION_MIGRATION_ONCE=1/);
  assert.throws(() => assertExplicitProductionMigrationTarget({ ...productionEnv, DB_HOST: "other.prod.example" }), /do not match the one-time production target/);
  assert.throws(() => assertExplicitProductionMigrationTarget({ ...productionEnv, DB_NAME: "other_db" }), /do not match the one-time production target/);
  assert.throws(() => assertExplicitProductionMigrationTarget({ ...productionEnv, DB_PORT: "5433" }), /do not match the one-time production target/);
  assert.throws(() => assertExplicitProductionMigrationTarget({ ...productionEnv, DB_PORT: "" }), /DB_PORT must be a canonical port/);
  assert.throws(() => assertExplicitProductionMigrationTarget({ ...productionEnv, ONE_TIME_PRODUCTION_DB_PORT: "5433" }), /do not match the one-time production target/);
  assert.throws(() => assertExplicitProductionMigrationTarget({ ...productionEnv, DB_NAME: " default_db" }), /invalid database name/);
  assert.throws(() => assertExplicitProductionMigrationTarget({ ...productionEnv, ONE_TIME_PRODUCTION_DB_NAME: "default_db " }), /invalid database name/);
  assert.throws(() => assertExplicitProductionMigrationTarget({ ...productionEnv, NONPRODUCTION_DB_ALLOWLIST: JSON.stringify([{ host: "db.prod.example", port: 5432, database: "default_db" }]) }), /present in NONPRODUCTION_DB_ALLOWLIST/);
  assert.throws(() => assertExplicitProductionMigrationTarget({ ...productionEnv, PRODUCTION_DB_TARGETS: JSON.stringify([{ host: "db.prod.example", port: 5433, database: "default_db" }]) }), /does not match PRODUCTION_DB_TARGETS/);
  assert.throws(() => assertExplicitProductionMigrationTarget({ ...productionEnv, PRODUCTION_DB_TARGETS: JSON.stringify([{ host: "db.prod.example", port: 5432, database: " default_db" }]) }), /invalid database name/);

  const productionQueueEnv = {
    DB_HOST: "db.prod.example",
    DB_PORT: "5432",
    DB_NAME: "default_db",
    PRODUCTION_MIGRATIONS_DB_HOST: "db.prod.example",
    PRODUCTION_MIGRATIONS_DB_PORT: "5432",
    PRODUCTION_MIGRATIONS_DB_NAME: "default_db",
    PRODUCTION_DB_TARGETS: JSON.stringify([{ host: "db.prod.example", port: 5432, database: "default_db" }]),
    NONPRODUCTION_DB_ALLOWLIST: JSON.stringify([{ host: "localhost", port: 5432, database: "two_test" }]),
    ALLOW_PRODUCTION_MIGRATIONS: "1",
  };
  assert.deepEqual(assertExplicitProductionMigrationsTarget(productionQueueEnv), { host: "db.prod.example", port: 5432, database: "default_db" });
  assert.deepEqual(assertExplicitProductionMigrationsTarget({ ...productionQueueEnv, NONPRODUCTION_DB_ALLOWLIST: "[]" }), { host: "db.prod.example", port: 5432, database: "default_db" });
  assert.deepEqual(assertExplicitProductionMigrationsTarget({ ...productionQueueEnv, NONPRODUCTION_DB_ALLOWLIST: undefined }), { host: "db.prod.example", port: 5432, database: "default_db" });
  assert.throws(() => assertExplicitProductionMigrationsTarget({ ...productionQueueEnv, ALLOW_PRODUCTION_MIGRATIONS: undefined }), /ALLOW_PRODUCTION_MIGRATIONS=1/);
  assert.throws(() => assertExplicitProductionMigrationsTarget({ ...productionQueueEnv, DB_HOST: "other.prod.example" }), /do not match the separately approved target/);
  assert.throws(() => assertExplicitProductionMigrationsTarget({ ...productionQueueEnv, DB_PORT: "5433" }), /do not match the separately approved target/);
  assert.throws(() => assertExplicitProductionMigrationsTarget({ ...productionQueueEnv, DB_NAME: "other_db" }), /do not match the separately approved target/);
  assert.throws(() => assertExplicitProductionMigrationsTarget({ ...productionQueueEnv, PRODUCTION_DB_TARGETS: JSON.stringify([{ host: "other.prod.example", port: 5432, database: "default_db" }]) }), /does not match PRODUCTION_DB_TARGETS/);
  assert.throws(() => assertExplicitProductionMigrationsTarget({ ...productionQueueEnv, PRODUCTION_DB_TARGETS: JSON.stringify([{ host: "db.prod.example", port: 5433, database: "default_db" }]) }), /does not match PRODUCTION_DB_TARGETS/);
  assert.throws(() => assertExplicitProductionMigrationsTarget({ ...productionQueueEnv, PRODUCTION_DB_TARGETS: JSON.stringify([{ host: "db.prod.example", port: 5432, database: "other_db" }]) }), /does not match PRODUCTION_DB_TARGETS/);
  assert.throws(() => assertExplicitProductionMigrationsTarget({ ...productionQueueEnv, NONPRODUCTION_DB_ALLOWLIST: JSON.stringify([{ host: "db.prod.example", port: 5432, database: "default_db" }]) }), /present in NONPRODUCTION_DB_ALLOWLIST/);
  assert.throws(() => assertExplicitProductionMigrationsTarget({ ...productionQueueEnv, NONPRODUCTION_DB_ALLOWLIST: "not-json" }), /must be a JSON array/);
  assert.throws(() => assertExplicitProductionMigrationsTarget({ ...productionQueueEnv, NONPRODUCTION_DB_ALLOWLIST: "" }), /must be configured/);
});
