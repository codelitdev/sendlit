import type { DeliverySourceSelection, SendingOption } from "@/lib/api";

/** Human-facing explanations for stable delivery-source API error codes. */
export function presentDeliverySourceError(error: string): string {
  switch (error) {
    case "delivery_source_unavailable":
      return "No active delivery source is configured for this team. Ask an organization admin to assign a shared ESP, or add a team ESP in Settings.";
    case "delivery_source_required":
      return "Choose a delivery source before sending, or ask an administrator to set this team's default.";
    case "organization_delivery_disabled":
      return "The shared delivery source is no longer active for this team. Ask an organization admin to reactivate or reassign it.";
    case "team_esp_disabled":
      return "Team-owned ESP delivery is disabled for this team. Choose the shared delivery source or ask an organization admin to change the policy.";
    case "esp_password_required":
      return "Enter the password again. It's needed when you change the host, port or TLS setting.";
    case "esp_key_invalid":
      return "Amazon SES doesn't accept this key. Check the access key ID, the secret and that the key is active in IAM.";
    case "esp_provider_unavailable":
      return "Couldn't reach Amazon SES to check the key. Check the region, then try again.";
    case "from_email_missing":
      return "Add a From email to this ESP first. Setup needs its domain.";
    case "esp_managed_by_key":
      return "This ESP is connected with an API key. To move it to SMTP, enter the host, port, username and password together.";
    case "esp_not_connected_with_key":
      return "This ESP uses SMTP credentials. Connect it with an API key to run setup.";
    case "esp_management_credentials_in_use":
      return "Teams' own sending domains use this key. Stop using those domains first.";
    case "content_held_for_review":
      return "This email is being reviewed by SendLit before it can be sent. We've emailed you; you can send it once it's approved, usually within a business day.";
    case "content_blocked":
      return "This email looks like it could harm recipients, so sending for this team is paused while SendLit reviews it. Reply to our email if you think this is a mistake.";
    case "broadcast_held_for_review":
      return "Your first large broadcast is being reviewed by SendLit, a one-time check for new accounts. We've emailed you; start it again once it's approved, usually within a business day.";
    case "import_under_review":
      return "Your recent contact import is being reviewed by SendLit, a one-time check for new accounts. Campaigns can start once it's approved, usually within a business day, with no further review of your first broadcast.";
    case "organization_sending_suspended":
      return "Sending is suspended for this organization. Contact SendLit support.";
    case "team_sending_suspended":
      return "Sending is suspended for this team. Ask an organization admin to resume it.";
    case "sending_paused":
      return "Sending is paused for this team. This happens when a payment is overdue, when bounce or complaint rates get too high, or while SendLit reviews the account. Check the Plan tab on your organization page, or contact SendLit support if it stays paused.";
    case "organization_team_quota_exhausted":
      return "Your team has used its shared-mailbox quota for now. Ask an organization admin to raise it, or wait for it to reset.";
    case "organization_quota_exhausted":
      return "The organization's shared mailbox has reached its sending quota for now. Ask an organization admin to raise it, or wait for it to reset.";
    case "delivery_source_in_use":
      return "This ESP is used by a sending sequence or broadcast, or by queued email. Pause or finish that work, or wait for the queue to empty, then try again.";
    case "esp_is_default":
      return "This ESP is the team's default delivery source. Make another ESP the default, or retire this one, before removing it.";
    case "esp_has_delivery_history":
      return "This ESP has delivery history (transactional email, delivery feedback or shared-mailbox assignments), so it can't be removed. Retire it instead: it stops sending and its history stays intact.";
    case "esp_retire_instead":
      return "This ESP has been activated, so it can't be deleted. Retire it instead: it stops sending and its reports stay intact.";
    default:
      return error;
  }
}

/** Like `presentDeliverySourceError`, but reads the error body too, so a
 * pause on a shared mailbox (#220) says which pause it is instead of the
 * generic billing and reputation text. */
export function presentSendError(error: string, body?: unknown): string {
  const details = (typeof body === "object" && body !== null ? body : {}) as {
    reason?: unknown;
    scope?: unknown;
    capability?: unknown;
  };
  if (error === "sending_paused" && details.reason === "team_sending_domain_failing") {
    return "Broadcasts and sequences from this team are paused because its own sending domain stopped passing DKIM or DMARC checks. Fix its DNS records (Organizations → Teams → Sending domain); sending resumes once they pass. Transactional email still goes out.";
  }
  if (
    error === "domain_verification_required" &&
    details.reason === "team_sending_domain_required"
  ) {
    return "Your organization requires this team to send from its own domain. Ask an organization admin to set up the team's sending domain in Organizations → Teams.";
  }
  if (
    error === "plan_limit_reached" &&
    details.capability === "shared_domain_monthly_limit"
  ) {
    return "This team has sent its monthly allowance of marketing from the shared domain. Set up the team's own sending domain to keep sending, or wait until next month.";
  }
  if (
    error === "sending_paused" &&
    typeof details.reason === "string" &&
    details.reason.startsWith("shared_esp_")
  ) {
    return details.scope === "shared_mailbox"
      ? "Broadcasts and sequences are paused for every team on this shared mailbox, because its combined bounce or complaint rate is too high. Transactional email still goes out. Organization owners have been emailed; sending resumes on its own once recent emails are clean."
      : "Broadcasts and sequences from this team are paused on the shared mailbox, because too many of its recent emails bounced or were marked as spam. Other teams on the mailbox keep sending, and transactional email still goes out. Clean the list; sending resumes on its own after a few days once recent emails are clean, or contact SendLit support.";
  }
  return presentDeliverySourceError(error);
}

export function isDeletedDeliverySource({
  report,
  status,
  deliverySource,
}: {
  report: unknown;
  status: string;
  deliverySource: unknown;
}): boolean {
  return (
    (typeof report === "object" &&
      report !== null &&
      !Array.isArray(report) &&
      (report as Record<string, unknown>).deliverySourceDeleted === true) ||
    (status === "completed" && deliverySource === null)
  );
}

/** "Name (from@address)", prefixed "Shared:" for the organization's sender. */
export function sendingOptionLabel(option: SendingOption): string {
  const sender = option.fromEmail ? ` (${option.fromEmail})` : "";
  return option.type === "organization"
    ? `Shared: ${option.name}${sender}`
    : `${option.name}${sender}`;
}

/** The delivery source a send will use for `selection`: the one chosen, else
 * the team default, else the only one available. Null when it can't be told
 * (nothing available, or a choice that's no longer available). */
export function sendingOptionFor(
  options: SendingOption[],
  selection: DeliverySourceSelection | null | undefined,
): SendingOption | null {
  const available = options.filter((option) => option.available);
  if (selection?.type === "organization") {
    return available.find((option) => option.type === "organization") ?? null;
  }
  if (selection?.type === "team") {
    return (
      available.find(
        (option) => option.type === "team" && option.espId === selection.espId,
      ) ?? null
    );
  }
  return (
    available.find((option) => option.isDefault) ??
    (available.length === 1 ? (available[0] ?? null) : null)
  );
}
