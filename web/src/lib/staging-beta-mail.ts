import nodemailer from "nodemailer";
import { betaMail, betaTransportOptions } from "@/lib/staging-beta-core.mjs";

// This path accepts neither arbitrary content nor a general recipient list.
// Existing staging notifications and test accounts always stay in the sandbox.
export async function sendBetaAccountEmail(to: string, purpose: "verify" | "reset", token: string) {
  const config = betaTransportOptions(process.env);
  if (!config) throw new Error("Beta sender is disabled");
  const message = betaMail(process.env, to, purpose, token);
  const sender = nodemailer.createTransport(config);
  await sender.sendMail(message);
}
