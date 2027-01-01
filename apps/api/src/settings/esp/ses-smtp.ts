import { createHmac } from "node:crypto";

/**
 * SES accepts an IAM access key over SMTP: the username is the key's id and
 * the password is derived from its secret and the region. This is AWS's
 * published algorithm, constants included:
 * https://docs.aws.amazon.com/ses/latest/dg/smtp-credentials.html
 */
export function sesSmtpPassword(secretAccessKey: string, region: string): string {
  const sign = (key: string | Buffer, message: string) =>
    createHmac("sha256", key).update(message, "utf8").digest();
  let signature = sign(`AWS4${secretAccessKey}`, "11111111");
  for (const part of [region, "ses", "aws4_request", "SendRawEmail"]) {
    signature = sign(signature, part);
  }
  return Buffer.concat([Buffer.from([0x04]), signature]).toString("base64");
}

/** The SMTP connection SendLit runs for an SES access key. */
export function sesSmtpConnection(credentials: {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
}) {
  return {
    host: `email-smtp.${credentials.region}.amazonaws.com`,
    port: 587,
    secure: false,
    username: credentials.accessKeyId,
    password: sesSmtpPassword(credentials.secretAccessKey, credentials.region),
  };
}
