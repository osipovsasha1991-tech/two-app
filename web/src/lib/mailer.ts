import nodemailer from "nodemailer";

const host = process.env.SMTP_HOST;
const port = Number(process.env.SMTP_PORT || 465);
const user = process.env.SMTP_USER;
const password = process.env.SMTP_PASSWORD;

if (!host || !user || !password) {
  throw new Error("SMTP settings are not configured");
}

const transporter = nodemailer.createTransport({
  host,
  port,
  secure: true,
  auth: {
    user,
    pass: password,
  },
});

export async function sendEmail(options: {
  to: string;
  subject: string;
  html: string;
}) {
  return transporter.sendMail({
    from: {
      name: "TWO Notifications",
      address: user,
    },
    to: options.to,
    subject: options.subject,
    html: options.html,
  });
}