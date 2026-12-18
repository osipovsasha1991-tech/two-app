import nodemailer from "nodemailer";
import { betaMail, betaSmtp } from "@/lib/staging-beta-core.mjs";

// This path accepts neither arbitrary content nor a general recipient list.
// Existing staging notifications and test accounts always stay in the sandbox.
export async function sendBetaAccountEmail(to: string, purpose: "verify" | "reset", token: string) {
  const config = betaSmtp(process.env);
  if (!config) throw new Error("Beta sender is disabled");
  const message = betaMail(process.env, to, purpose, token);
  const sender = nodemailer.createTransport({
    host: config.host, port: 465, secure: true,
    auth: { user: config.user, pass: config.pass },
    tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
    connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 15000,
    disableFileAccess: true, disableUrlAccess: true,
  });
  await sender.sendMail(message);
}
