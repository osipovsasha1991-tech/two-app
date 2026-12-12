import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import nodemailer from "nodemailer";
import { assertLocalIntegrationTestTarget } from "../../src/lib/local-integration-config-core.mjs";

const enabled = process.env.TWO_ENABLE_MAILPIT_INTEGRATION_TESTS === "1";

test("Mailpit integration: authenticated SMTP captures only synthetic local mail and outage is surfaced", {
  skip: !enabled && "Run only in the isolated Docker Compose Mailpit environment.",
}, async () => {
  assertLocalIntegrationTestTarget(process.env);
  const host = process.env.TWO_TEST_SMTP_HOST;
  const port = Number(process.env.TWO_TEST_SMTP_PORT);
  if (host !== "mailpit" || port !== 1025) throw new Error("Mailpit integration target is not the fixed local service.");
  const marker = `two-mailpit-${randomUUID()}`;
  const transporter = nodemailer.createTransport({ host, port, secure: false, ignoreTLS: true, auth: { user: process.env.TWO_TEST_SMTP_USER, pass: process.env.TWO_TEST_SMTP_PASSWORD }, connectionTimeout: 2500, greetingTimeout: 2500, socketTimeout: 4000 });
  try {
    await transporter.verify();
    await transporter.sendMail({ from: "two.integration@example.invalid", to: `${marker}@example.invalid`, subject: marker, text: `Тестовое письмо TWO ${marker}` });
    const deadline = Date.now() + 10_000;
    let message;
    while (Date.now() < deadline) {
      const response = await fetch(`http://mailpit:8025/api/v1/messages?limit=100`);
      assert.equal(response.status, 200);
      const payload = await response.json();
      const messages = Array.isArray(payload.messages) ? payload.messages : [];
      const summary = messages.find((item) => JSON.stringify(item).includes(marker));
      if (summary) {
        const id = summary.ID ?? summary.Id ?? summary.id;
        if (typeof id === "string") {
          const detail = await fetch(`http://mailpit:8025/api/v1/message/${encodeURIComponent(id)}`);
          assert.equal(detail.status, 200);
          message = await detail.json();
          break;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert.ok(message, "the synthetic test message must be captured by Mailpit");
    const serialized = JSON.stringify(message);
    assert.match(serialized, new RegExp(marker, "u"));
    assert.match(serialized, /Тестовое письмо TWO/u);
  } catch (error) {
    if (error instanceof assert.AssertionError) throw error;
    throw new Error("Mailpit SMTP or REST capture failed; connection details suppressed.");
  } finally { transporter.close(); }

  const unavailable = nodemailer.createTransport({ host: "127.0.0.1", port: 1, secure: false, ignoreTLS: true, connectionTimeout: 100, greetingTimeout: 100, socketTimeout: 100 });
  try { await assert.rejects(unavailable.sendMail({ from: "synthetic@example.invalid", to: "synthetic@example.invalid", subject: "offline", text: "offline" })); }
  finally { unavailable.close(); }
});
