/** Comma-separated operator addresses from `envName`. */
export function operatorRecipients(envName: string): string[] {
  return (process.env[envName] || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}
