// Run only in the two-staging container. No recipient, message, or file input.
// verify() opens a TLS connection, authenticates and quits without sending.
import nodemailer from "nodemailer";
import { assertStagingApplicationConfig } from "../src/lib/staging-config-core.mjs";
import { betaTransportOptions } from "../src/lib/staging-beta-core.mjs";

let status = "CONFIG";
try {
  assertStagingApplicationConfig(process.env);
  // Inspect prospective transport settings even while public registration is off.
  // Never update process.env or the service's launch flags.
  const options = betaTransportOptions({ ...process.env, STAGING_BETA_ENABLED: "1" });
  if (!options) throw new Error();
  const sender = nodemailer.createTransport(options);
  try {
    status = "CONNECTION";
    await sender.verify();
    status = "VERIFIED";
  } finally { sender.close(); }
} catch (error) {
  if (status !== "CONFIG") {
    status = ["EAUTH", "ETIMEDOUT", "ECONNECTION", "ESOCKET", "EDNS", "ETLS"].includes(error?.code)
      ? error.code : "CONNECTION";
  }
  process.exitCode = 1;
}
console.log("TWO_BETA_SMTP " + status);
