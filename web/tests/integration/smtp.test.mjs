import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import nodemailer from "nodemailer";
import { createMailSender } from "../../src/lib/staging-mail-core.mjs";
import { createSmtpSink } from "../helpers/smtp-sink.mjs";

function decodeMimeBody(message) {
  const boundary = message.indexOf("\r\n\r\n");
  if (boundary < 0) return "";
  const headers = message.slice(0, boundary).toLowerCase();
  const body = message.slice(boundary + 4).replace(/\r\n\.\r\n?$/u, "");
  if (headers.includes("content-transfer-encoding: base64")) {
    return Buffer.from(body.replace(/\s/gu, ""), "base64").toString("utf8");
  }
  if (headers.includes("content-transfer-encoding: quoted-printable")) {
    const unwrapped = body.replace(/=\r?\n/gu, "");
    const bytes = [];
    for (let index = 0; index < unwrapped.length; index += 1) {
      if (unwrapped[index] === "=" && /^[0-9a-f]{2}$/iu.test(unwrapped.slice(index + 1, index + 3))) {
        bytes.push(Number.parseInt(unwrapped.slice(index + 1, index + 3), 16));
        index += 2;
      } else {
        bytes.push(unwrapped.charCodeAt(index));
      }
    }
    return Buffer.from(bytes).toString("utf8");
  }
  return body;
}

test("SMTP integration: real loopback delivery, Russian body, sandbox recipient guard, and transport outage", async (t) => {
  const sink = await createSmtpSink();
  t.after(() => sink.close());

  const transporter = nodemailer.createTransport({
    host: sink.host,
    port: sink.port,
    secure: false,
    ignoreTLS: true,
    connectionTimeout: 2000,
    greetingTimeout: 2000,
    socketTimeout: 3000,
  });
  t.after(() => transporter.close());

  const recipient = "two.integration@local.test";
  const stagingSender = createMailSender({
    transporter,
    sender: "two.integration@local.test",
    staging: true,
    recipients: new Set([recipient]),
  });
  const marker = randomUUID();
  const russianBody = `Письмо подтверждения TWO. Локальная проверка ${marker}.`;
  await stagingSender({
    to: recipient,
    subject: `TWO SMTP integration ${marker}`,
    html: `<p>${russianBody}</p>`,
  });

  assert.equal(sink.messages.length, 1, "the message must reach only the in-process loopback sink");
  const raw = sink.messages[0];
  assert.match(raw, new RegExp(`TWO SMTP integration ${marker}`, "u"));
  assert.match(raw, /two\.integration@local\.test/u);
  assert.match(decodeMimeBody(raw), new RegExp(marker, "u"));
  assert.match(decodeMimeBody(raw), /Письмо подтверждения TWO/u);

  await assert.rejects(stagingSender({
    to: "outside@example.invalid",
    subject: "must be denied before transport",
    html: "synthetic",
  }), /not allowlisted/u);
  assert.equal(sink.messages.length, 1, "a non-allowlisted recipient must not reach the SMTP socket");

  await transporter.close();
  const unavailable = nodemailer.createTransport({
    host: sink.host,
    port: sink.port,
    secure: false,
    ignoreTLS: true,
    connectionTimeout: 100,
    greetingTimeout: 100,
    socketTimeout: 100,
  });
  await sink.close();
  await assert.rejects(unavailable.sendMail({ from: "two.integration@local.test", to: recipient, subject: "offline", text: "offline" }));
  unavailable.close();
});
