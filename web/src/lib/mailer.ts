import nodemailer from "nodemailer";
import { assertStagingSmtpConfig } from "@/lib/staging-config-core.mjs";
import { createMailSender } from "@/lib/staging-mail-core.mjs";

const staging = process.env.TWO_DEPLOYMENT_ENV === "staging";
const host = staging ? process.env.STAGING_SMTP_HOST : process.env.SMTP_HOST;
const port = Number((staging ? process.env.STAGING_SMTP_PORT : process.env.SMTP_PORT) || 465);
const user = staging ? process.env.STAGING_SMTP_USER : process.env.SMTP_USER;
const password = staging ? process.env.STAGING_SMTP_PASSWORD : process.env.SMTP_PASSWORD;
const stagingSmtp = staging ? assertStagingSmtpConfig(process.env) : null;
const stagingRecipients = stagingSmtp?.recipients ?? null;

if (!host || !user || !password || !Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error(staging ? "Staging SMTP sandbox settings are not configured." : "SMTP settings are not configured.");
}

const smtpOptions = {
  host,
  port,
  secure: true,
  auth: {
    user,
    pass: password,
  },
};
const transporter = nodemailer.createTransport(smtpOptions);

/** Opens a short-lived connection for the protected diagnostics route; it never sends mail. */
export async function verifyEmailTransport(): Promise<void> {
  const probe = nodemailer.createTransport({
    ...smtpOptions,
    connectionTimeout: 2500,
    greetingTimeout: 2500,
    socketTimeout: 2500,
  });
  try {
    await probe.verify();
  } finally {
    probe.close();
  }
}

export const sendEmail = createMailSender({ transporter, sender: user, staging, recipients: stagingRecipients ?? undefined }) as (options: {
  to: string;
  subject: string;
  html: string;
}) => Promise<unknown>;
