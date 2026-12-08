import { isStagingRecipientAllowed } from "./staging-config-core.mjs";

export function createMailSender({ transporter, sender, staging = false, recipients = new Set() }) {
  return async function sendEmail(options) {
    if (staging && !isStagingRecipientAllowed(options.to, recipients)) {
      throw new Error("Staging email recipient is not allowlisted.");
    }
    return transporter.sendMail({
      from: { name: "TWO Notifications", address: sender },
      to: options.to,
      subject: options.subject,
      html: options.html,
    });
  };
}
