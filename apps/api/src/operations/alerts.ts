/**
 * Comma-separated operator addresses from `envName`. Abuse alerts go to
 * `OPERATOR_ALERT_EMAIL`, falling back to `BILLING_ALERT_EMAIL` so one
 * operator inbox is enough.
 */
export function operatorRecipients(envName: string): string[] {
  return (process.env[envName] || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}
