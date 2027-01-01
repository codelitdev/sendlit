/** SMTP rejections that mean the ESP account can't send at all, so carrying
 * on would only fail every recipient. None of them says anything about the
 * recipient. Throttling isn't one of them. */
export function isFatalEspError(error: unknown): boolean {
  const err = error as { message?: unknown; responseCode?: unknown };
  const message = typeof err?.message === "string" ? err.message : "";
  if (/throttl|rate exceeded|try again/i.test(message)) return false;
  return (
    err?.responseCode === 530 ||
    err?.responseCode === 535 ||
    MISSING_CONFIGURATION_SET.test(message) ||
    /account (is )?(suspended|disabled|paused|blocked)|sending (is )?(paused|disabled)|(email address|identity|domain|sender)[^.]*not verified|mail from[^.]*not (verified|allowed|authori[sz]ed)|authentication (failed|unsuccessful)|not authorized to perform/i.test(
      message,
    )
  );
}

const MISSING_CONFIGURATION_SET = /configuration ?set/i;

/** Plain-language reasons for SMTP failures caused by the ESP's own settings,
 * in front of the raw error. Ports: 465 starts encrypted ("Use TLS"); 587,
 * 25 and 2525 start plain and upgrade with STARTTLS. */
export function explainSmtpError(
  error: { message?: string; code?: string } | null | undefined,
  config: { port: number; secure: boolean },
): string {
  const raw = error?.message ?? "Unknown error";
  const text = `${error?.code ?? ""} ${raw}`.toLowerCase();
  let reason: string | null = null;
  if (
    config.secure &&
    /wrong[_ ]version[_ ]number|unknown protocol|packet length too long/.test(text)
  ) {
    reason = `Port ${config.port} doesn't start with TLS. Turn off Use TLS (SendLit upgrades with STARTTLS), or switch to port 465.`;
  } else if (
    !config.secure &&
    config.port === 465 &&
    /greeting never received|etimedout|timeout|econnreset|socket close|connection closed/.test(
      text,
    )
  ) {
    reason = "Port 465 needs Use TLS turned on. Turn it on, or switch to port 587.";
  } else if (MISSING_CONFIGURATION_SET.test(raw)) {
    reason =
      "Amazon SES can't find the configuration set SendLit uses for bounce notifications. Run setup again to create it.";
  }
  return reason ? `${reason} (${raw})` : raw;
}
