import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  admittedBetaUser, BETA_LIMIT, betaMail, betaMailbox, betaRequest, betaRouteAllowed,
  betaSmtp, betaTransportOptions, betaTokenInput, hasBetaSeat, isBetaEnabled, isReviewer, reserveBetaEmail,
} from "../src/lib/staging-beta-core.mjs";
import { assertStagingSmtpConfig } from "../src/lib/staging-config-core.mjs";
import { createMailSender } from "../src/lib/staging-mail-core.mjs";

const origin = "https://stage.only-two.ru";
const reviewer = "reviewer@example.invalid";
const fixtures = [reviewer, "partner@example.test"];
const email = "one.user+beta@inbox.synthetic";
const token = "ab09".repeat(16);
const stage = Object.freeze({
  TWO_DEPLOYMENT_ENV: "staging", APP_URL: origin, DB_NAME: "two_stage", STAGING_BETA_ENABLED: "1",
  STAGING_ACCESS_PASSWORD: "synthetic-basic",
  STAGING_SMTP_HOST: "sandbox.smtp.mailtrap.io", STAGING_SMTP_SANDBOX: "1",
  STAGING_SMTP_USER: "sandbox-user", STAGING_SMTP_PASSWORD: "synthetic-sandbox",
  STAGING_SMTP_ALLOWED_RECIPIENTS: JSON.stringify(fixtures),
  STAGING_BETA_REVIEW_EMAIL: reviewer,
  STAGING_BETA_SMTP_HOST: "smtp.two.synthetic", STAGING_BETA_FROM: "sender@two.synthetic",
  STAGING_BETA_SMTP_USER: "beta-user", STAGING_BETA_SMTP_PASSWORD: "synthetic-beta",
});
const headers = () => new Headers({ "X-TWO-Beta": "1", Origin: origin });

test("beta is an explicit opt-in on exactly one stage, including the confirmation page and mail", async () => {
  assert.equal(isBetaEnabled(stage), true);
  for (const change of [
    { TWO_DEPLOYMENT_ENV: "production" }, { TWO_DEPLOYMENT_ENV: undefined },
    { APP_URL: "https://only-two.ru" }, { APP_URL: origin + ".invalid" }, { DB_NAME: "other" },
    { STAGING_BETA_ENABLED: undefined }, { STAGING_BETA_ENABLED: "true" }, { STAGING_BETA_ENABLED: "0" },
  ]) {
    const env = { ...stage, ...change };
    assert.equal(isBetaEnabled(env), false);
    assert.equal(betaRouteAllowed(env, headers(), "POST", "/api/auth/login"), false);
    assert.equal(betaRouteAllowed(env, new Headers(), "GET", "/api/beta/confirm"), false);
    assert.equal(admittedBetaUser(env, email, "2027-01-01"), false);
    assert.equal(await hasBetaSeat({ query: assert.fail }, env), false);
    assert.equal(betaSmtp(env), null);
    assert.throws(() => betaMail(env, email, "verify", token));
  }
});

test("only the confirmation GET works without an exact beta selector and trusted Origin", () => {
  assert.equal(betaRouteAllowed(stage, new Headers(), "GET", "/api/beta/confirm"), true);
  for (const method of ["HEAD", "OPTIONS", "POST", "DELETE"]) {
    assert.equal(betaRouteAllowed(stage, headers(), method, "/api/beta/confirm"), false);
  }
  for (const site of [null, "same-origin", "none"]) {
    const h = headers();
    if (site) h.set("Sec-Fetch-Site", site);
    assert.equal(betaRequest(stage, h), true);
  }
  for (const [name, value] of [
    ["Origin", null], ["Origin", "null"], ["Origin", "http://stage.only-two.ru"],
    ["Origin", origin + ".invalid"], ["Origin", origin + "/"], ["X-Two-Beta", null],
    ["X-Two-Beta", "01"], ["X-Two-Beta", "1, 1"], ["Sec-Fetch-Site", "cross-site"],
    ["Sec-Fetch-Site", "same-site"], ["Authorization", ""], ["Authorization", "Bearer fixture"],
    ["Authorization", "Basic fixture"],
  ]) {
    const h = headers();
    if (value === null) h.delete(name);
    else h.set(name, value);
    assert.equal(betaRequest(stage, h), false);
    assert.equal(betaRouteAllowed(stage, h, "POST", "/api/auth/login"), false);
    assert.equal(betaRouteAllowed(stage, h, "GET", "/api/auth/me"), false);
  }
});

const id = "01783aac-12ef-4C94-b67d-098765FEDCBA";
const chat = "messaging/conversations/" + id;
const file = chat + "/files/" + id;
const booking = "couples/trips/bookings/" + id + "/attachments";
const allowed = (method, path) => betaRouteAllowed(stage, headers(), method, "/api/" + path);

test("native operations match exact methods, including multipart and binary uploads", () => {
  for (const [path, methods] of [
    ["auth/me", ["GET"]], ["auth/login", ["POST"]], ["auth/register", ["POST"]],
    ["auth/verify-email", ["POST"]], ["auth/reset-password", ["POST"]], ["auth/logout", ["POST"]],
    ["profile", ["GET", "PATCH"]], ["home/summary", ["GET"]], ["couples/invite", ["GET", "POST", "DELETE"]],
    ["couples/entries", ["GET", "POST", "PATCH", "DELETE"]], ["couples/photos/" + id, ["GET"]],
    [booking, ["GET", "POST"]], ["couples/trips/attachments/" + id, ["GET", "DELETE"]],
    ["messaging/conversations/couple", ["POST"]], [chat + "/messages", ["GET", "POST"]],
    [chat + "/settings", ["PATCH"]], [chat + "/cards", ["POST"]], [file, ["GET", "PUT"]],
  ]) {
    for (const method of ["GET", "HEAD", "POST", "PATCH", "DELETE", "PUT", "OPTIONS", "get"]) {
      assert.equal(allowed(method, path), methods.includes(method), method + " " + path);
    }
  }
});

test("no expansion to internal, operator, unknown, malformed or encoded paths", () => {
  for (const path of [
    "internal/storage-cleanup", "internal/notification-delivery", "internal/service-diagnostics",
    "health/readiness", "auth/delete-account", "auth/check-email", "couples/leave",
    "notifications/push-subscription", "beta/confirm/", "auth/login/", "auth/login.json",
    "auth/login?debug=1", "auth//login", "/auth/login", "auth/../auth/login", "auth%2flogin",
    "messaging/unknown", chat + "/admin", file + "/extra", file + "%2f..", file + "\n",
    booking.replace(id, "-".repeat(36)), booking.replace(id, id.slice(1)), booking + "/",
    "couples/photos/" + id.replace("a", "g"), "couples/photos/" + id + "/../profile",
  ]) {
    for (const method of ["GET", "POST", "PATCH", "PUT", "DELETE"]) {
      assert.equal(allowed(method, path), false, method + " " + path);
    }
  }
  assert.equal(betaRouteAllowed(stage, headers(), "GET", "/"), false);
});

test("a reviewer must be the configured sandbox fixture with 0 < TTL <= 14 days", () => {
  const now = Date.parse("2030-02-01T10:00:00Z");
  const cap = 14 * 86400000;
  const env = { ...stage, STAGING_BETA_REVIEW_UNTIL: new Date(now + cap).toISOString() };
  assert.equal(isReviewer(env, reviewer, now), true);
  assert.equal(isReviewer(env, reviewer, now + cap - 1), true);
  for (const time of [now - 1, now + cap, now + cap + 1]) assert.equal(isReviewer(env, reviewer, time), false);
  assert.equal(isReviewer(env, fixtures[1], now), false);
  for (const change of [
    { STAGING_BETA_REVIEW_UNTIL: "bad" }, { STAGING_BETA_REVIEW_UNTIL: undefined },
    { STAGING_BETA_ENABLED: "0" }, { STAGING_SMTP_ALLOWED_RECIPIENTS: "{" },
    { STAGING_SMTP_ALLOWED_RECIPIENTS: JSON.stringify([fixtures[1]]) },
  ]) assert.equal(isReviewer({ ...env, ...change }, reviewer, now), false);
  assert.equal(isReviewer({ ...env, STAGING_BETA_REVIEW_EMAIL: email,
    STAGING_SMTP_ALLOWED_RECIPIENTS: JSON.stringify([email]) }, email, now), false);
});

test("pre-beta users, invalid creation dates and ordinary synthetic accounts cannot enter beta", () => {
  const cutoff = Date.parse("2026-12-18T18:41:00Z");
  assert.equal(admittedBetaUser(stage, email, new Date(cutoff - 1)), false);
  assert.equal(admittedBetaUser(stage, email, new Date(cutoff)), true);
  assert.equal(admittedBetaUser(stage, email, "bad"), false);
  for (const address of fixtures) assert.equal(admittedBetaUser(stage, address, new Date(cutoff)), false);
});

test("token digests cannot cross between normal, session, verification and reset flows", () => {
  const digest = input => createHash("sha256").update(input).digest("hex");
  const hashes = new Set([digest(token)]);
  for (const kind of ["session", "verify", "reset"]) {
    const input = betaTokenInput(kind, token);
    hashes.add(digest(input));
    assert.notEqual(input, betaTokenInput(kind, "f".repeat(64)));
    for (const bad of [token.slice(1), token + "a", token.toUpperCase(), "g".repeat(64), [token], null, input]) {
      assert.equal(betaTokenInput(kind, bad), null);
    }
  }
  assert.equal(hashes.size, 4);
  for (const kind of ["", "login", "verify/../session", "RESET"]) assert.equal(betaTokenInput(kind, token), null);
});

test("only one of two concurrent registrations can take seat 20, including pending users", async () => {
  assert.equal(BETA_LIMIT, 20);
  const users = [...fixtures, ...Array.from({ length: 19 }, (_, i) => "pending" + i + "@two.synthetic")];
  // Model transaction-scoped lock ownership until the insert commits. Each query
  // sees the latest committed users, as in a READ COMMITTED transaction.
  let tail = Promise.resolve();
  async function register(address) {
    let unlock;
    let locked = false;
    const client = {
      async query(sql, params) {
        if (/\bpg_advisory_xact_lock\s*\(/i.test(sql)) {
          assert.equal(unlock, undefined);
          const previous = tail;
          tail = new Promise(resolve => { unlock = resolve; });
          await previous;
          locked = true;
          return { rows: [] };
        }
        assert.ok(locked);
        assert.match(sql, /count\s*\(\*\).*from\s+users\s+where\s+not\b/is);
        assert.doesNotMatch(sql, /email_verified_at/i);
        assert.deepEqual(params, [fixtures]);
        const used = users.filter(value => !params[0].includes(value)).length;
        return { rows: [{ used }] };
      },
    };
    try {
      const admitted = await hasBetaSeat(client, stage);
      if (admitted) users.push(address);
      return admitted;
    } finally { unlock?.(); }
  }
  const results = await Promise.all([register(email), register("second@two.synthetic")]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(users.length - fixtures.length, 20);
});

test("seat checks deny bad counts, malformed fixture settings and database errors", async () => {
  for (const used of [20, 21, -1, 1.5, "0", null, undefined]) {
    assert.equal(await hasBetaSeat({ query: async () => ({ rows: [{ used }] }) }, stage), false);
  }
  await assert.rejects(hasBetaSeat({ query: assert.fail }, { ...stage, STAGING_SMTP_ALLOWED_RECIPIENTS: "[]" }));
  await assert.rejects(hasBetaSeat({ query: async () => { throw new Error("offline"); } }, stage), /offline/);
});

test("mail quotas are shared across purposes, isolated per address, and capped globally", async () => {
  let now = 0;
  const sent = new Map();
  const consume = async (key, limit, seconds) => {
    const window = key + ":" + Math.floor(now / seconds);
    const count = sent.get(window) ?? 0;
    sent.set(window, count + 1);
    return count < limit;
  };
  assert.equal(await reserveBetaEmail(consume, email), true);
  assert.equal(await reserveBetaEmail(consume, email), false);
  for (now = 60; now <= 180; now += 60) assert.equal(await reserveBetaEmail(consume, email), now < 180);
  for (let i = 0; i < 37; i++) assert.equal(await reserveBetaEmail(consume, "u" + i + "@two.synthetic"), true);
  assert.equal(await reserveBetaEmail(consume, "next@two.synthetic"), false);
  now = 3600;
  assert.equal(await reserveBetaEmail(consume, email), true);
  await assert.rejects(reserveBetaEmail(async () => { throw new Error("offline"); }, email), /offline/);
});

test("beta uses separate SMTP credentials and cannot fall back to sandbox, Basic or generic SMTP", () => {
  assert.deepEqual(betaSmtp(stage), { host: "smtp.two.synthetic", user: "beta-user", pass: "synthetic-beta", sender: stage.STAGING_BETA_FROM });
  for (const change of [
    { STAGING_BETA_SMTP_HOST: stage.STAGING_SMTP_HOST }, { STAGING_BETA_SMTP_HOST: "smtp://smtp.two.synthetic" },
    { STAGING_BETA_SMTP_HOST: ["smtp.two.synthetic"] }, { STAGING_BETA_SMTP_USER: ["beta-user"] },
    { STAGING_BETA_SMTP_PASSWORD: ["synthetic-beta"] },
    { STAGING_BETA_SMTP_USER: stage.STAGING_SMTP_USER }, { STAGING_BETA_SMTP_PASSWORD: stage.STAGING_SMTP_PASSWORD },
    { STAGING_BETA_SMTP_PASSWORD: stage.STAGING_ACCESS_PASSWORD }, { STAGING_BETA_FROM: reviewer },
    { STAGING_BETA_SMTP_PASSWORD: "", SMTP_PASSWORD: "generic-fixture" }, { STAGING_BETA_SMTP_HOST: undefined },
  ]) {
    assert.equal(betaSmtp({ ...stage, ...change }), null);
    assert.throws(() => betaMail({ ...stage, ...change }, email, "verify", token));
  }
});

test("regular staging mail remains sandbox-only and cannot deliver to beta recipients", async () => {
  const sandbox = assertStagingSmtpConfig(stage);
  assert.equal(sandbox.host, "sandbox.smtp.mailtrap.io");
  const messages = [];
  const send = createMailSender({
    transporter: { sendMail: mail => messages.push(mail) }, sender: "sender@example.test",
    staging: true, recipients: sandbox.recipients,
  });
  for (const to of [email, "unknown@example.invalid", [reviewer, email]]) await assert.rejects(send({ to }));
  await send({ to: reviewer, subject: "synthetic", html: "test" });
  assert.deepEqual(messages.map(mail => mail.to), [reviewer]);
  assert.throws(() => assertStagingSmtpConfig({ ...stage, STAGING_SMTP_HOST: stage.STAGING_BETA_SMTP_HOST }));
});

test("invalid addresses, sandbox identities and multiple recipients cannot spend quota or receive beta mail", async () => {
  for (const bad of [
    ...fixtures, "bad@example.com", "bad@sub.example.net", "x@intranet.local", "x@host.onion",
    "x@localhost", "one@two..synthetic", "one@-two.synthetic", "two..dots@two.synthetic",
    "A@two.synthetic", email + " ", email + "\r\nBcc: other@two.synthetic", email + ",two@two.synthetic",
    "Name <" + email + ">", [email], null,
  ]) {
    assert.equal(betaMailbox(bad), false);
    assert.equal(await reserveBetaEmail(assert.fail, bad), false);
    assert.throws(() => betaMail(stage, bad, "verify", token));
  }
});

test("beta messages are single-recipient plain text with a purpose-bound fragment only", () => {
  for (const purpose of ["verify", "reset"]) {
    const message = betaMail(stage, email, purpose, token);
    assert.deepEqual(message.to, { name: "", address: email });
    assert.equal(message.from.address, stage.STAGING_BETA_FROM);
    assert.deepEqual(Object.keys(message).sort(), ["from", "subject", "text", "to"]);
    assert.ok(!message.subject.includes(token));
    const urls = message.text.match(/https?:\/\/\S+/g);
    assert.deepEqual(urls, [origin + "/api/beta/confirm#" + purpose + "=" + token]);
    assert.equal(message.text.split(token).length, 2);
    assert.throws(() => betaMail(stage, email, purpose, token + "&reset=" + token));
  }
  for (const purpose of ["session", "invite", "verify#reset"]) assert.throws(() => betaMail(stage, email, purpose, token));
});

test("operator SMTP check and delivery share the same verified TLS transport", () => {
  const options = betaTransportOptions({ ...stage, STAGING_BETA_SMTP_HOST: "smtp.timeweb.ru" });
  assert.equal(options.host, "smtp.timeweb.ru");
  assert.equal(options.port, 465);
  assert.equal(options.secure, true);
  assert.equal(options.tls.rejectUnauthorized, true);
  assert.equal(options.tls.minVersion, "TLSv1.2");
  assert.equal(options.disableFileAccess && options.disableUrlAccess, true);
  assert.equal(options.auth.user, stage.STAGING_BETA_SMTP_USER);
  assert.equal(options.auth.pass, stage.STAGING_BETA_SMTP_PASSWORD);
  assert.equal(betaTransportOptions({ ...stage, STAGING_BETA_ENABLED: "0" }), null);
  assert.equal(betaTransportOptions({ ...stage, STAGING_BETA_SMTP_HOST: stage.STAGING_SMTP_HOST }), null);
});
