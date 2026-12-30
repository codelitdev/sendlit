import { createTransport } from "nodemailer";
import logger from "../services/log";

/** SendLit's own SMTP (`EMAIL_*`). Callers check that `EMAIL_HOST` is set. */
export function platformTransport() {
  return createTransport({
    host: process.env.EMAIL_HOST,
    port: Number(process.env.EMAIL_PORT) || 587,
    auth: process.env.EMAIL_USER
      ? {
          user: process.env.EMAIL_USER,
          pass: process.env.EMAIL_PASS || "",
        }
      : undefined,
  });
}

/** Emails operators or customers from the platform address. Outside production
 * it only logs. */
export async function sendPlatformMail(
  to: string[],
  subject: string,
  text: string,
): Promise<void> {
  if (to.length === 0) return;
  if (!process.env.EMAIL_HOST || !process.env.EMAIL_FROM) {
    logger.warn(
      { subject, recipients: to.length },
      "platform email skipped: SMTP is not configured",
    );
    return;
  }
  if (process.env.NODE_ENV !== "production") {
    logger.info({ to, subject, text }, "[Dev] platform email");
    return;
  }
  await platformTransport().sendMail({
    from: process.env.EMAIL_FROM,
    to: to.join(", "),
    subject,
    text,
  });
}
