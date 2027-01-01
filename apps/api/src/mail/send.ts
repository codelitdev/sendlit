import { renderEmailToPlainText } from "@sendlit/email-editor";
import type { SentMessageInfo } from "nodemailer";
import { withSesConfigurationSet } from "../delivery-feedback/ses-configuration-set";
import { captureError, captureEvent } from "../observability";
import logger from "../services/log";
import { assertMailingAddressConfigured } from "../settings/general/queries";
import {
  acquireEspSendCapacity,
  SendDeferredError,
  throttlingRetryDelay,
} from "./rate-limit";
import { getEspTransport, getTeamTransport } from "./transport";

const MISSING_TEAM_ESP_ERROR = "Team ESP is not configured.";

/** Headers a provider parses as JSON (SendGrid's `X-SMTPAPI`). Nodemailer
 * MIME-encodes a long header with no spaces, which the provider can't read,
 * so these go out as they are while they fit on one line. */
const RAW_HEADERS = new Set(["x-smtpapi"]);
const MAX_RAW_HEADER_LENGTH = 900;

function transportHeaders(
  headers: Record<string, string> | undefined,
): Record<string, string | { prepared: true; value: string }> | undefined {
  if (!headers) return headers;
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [
      name,
      RAW_HEADERS.has(name.toLowerCase()) &&
      value.length <= MAX_RAW_HEADER_LENGTH &&
      /^[\x20-\x7e]*$/.test(value)
        ? { prepared: true as const, value }
        : value,
    ]),
  );
}

interface MailInput {
  from: string;
  to: string;
  subject: string;
  html: string;
  /** The `text/plain` alternative. Generated from `html` when omitted. */
  text?: string;
  /** `Reply-To` header; replies go to `from` when omitted. */
  replyTo?: string | null;
  headers?: Record<string, string>;
  /** Required for campaign mail; resolves to the team's configured ESP. */
  teamId: string;
  /** Internal id of the user ESP pinned when the send was accepted. */
  espConfigId?: string;
  /** Credential revision included in the transport cache identity. */
  secretVersion?: number;
  /** RFC 5322 `Message-ID` value (no angle brackets — nodemailer adds
   * them). Callers that need webhook correlation generate this up front
   * and persist it on `outbound_messages.rfcMessageId` before calling
   * `sendMail` — see `docs/bounces-and-complaints.md#6-correlation`. */
  messageId?: string;
}

type MailPurpose = "campaign" | "transactional";

/** What `sendMail` hands back instead of discarding Nodemailer's
 * `SentMessageInfo` — the outbound ledger persists this for later
 * correlation. Both fields are `null` outside production, since `sendMail`
 * only logs there rather than attempting real delivery (`sendTestMail`
 * always attempts real delivery regardless of `NODE_ENV`). */
export interface SendMailResult {
  /** The `Message-ID` actually placed on the outgoing email (normally
   * equal to `<messageId>` when one was supplied). */
  messageId: string | null;
  /** Raw final SMTP response line from the transport — some providers
   * embed their own queue/message id in this text. */
  providerResponse: string | null;
}

async function resolveTeamTransporter(
  teamId: string,
  espConfigId?: string,
  secretVersion?: number,
) {
  const teamTransporter = espConfigId
    ? await getEspTransport(teamId, espConfigId, secretVersion)
    : await getTeamTransport(teamId);
  if (!teamTransporter) {
    throw new Error(MISSING_TEAM_ESP_ERROR);
  }
  return teamTransporter;
}

export async function sendMail({
  purpose,
  from,
  to,
  subject,
  html,
  text,
  replyTo,
  headers,
  teamId,
  espConfigId,
  secretVersion,
  messageId,
}: MailInput & { purpose: MailPurpose }): Promise<SendMailResult> {
  let result: SendMailResult = { messageId: null, providerResponse: null };
  try {
    // Marketing messages require the physical address used by their
    // managed compliance footer. Transactional messages have no marketing
    // footer and must remain deliverable without a workspace address.
    if (purpose === "campaign") {
      await assertMailingAddressConfigured(teamId);
    }
    const transporter = await resolveTeamTransporter(
      teamId,
      espConfigId,
      secretVersion,
    );
    const sentHeaders = espConfigId
      ? await withSesConfigurationSet(espConfigId, headers)
      : headers;
    const releaseCapacity = espConfigId
      ? await acquireEspSendCapacity(espConfigId, purpose)
      : undefined;
    let info: SentMessageInfo;
    try {
      info = await transporter.sendMail({
        from,
        to,
        subject,
        html,
        text: text ?? renderEmailToPlainText(html),
        ...(replyTo ? { replyTo } : {}),
        headers: transportHeaders(sentHeaders),
        messageId,
      });
    } catch (error) {
      // Not sent, so it doesn't count against today's cap.
      await releaseCapacity?.();
      throw error;
    }
    result = {
      messageId: info?.messageId ?? null,
      providerResponse: info?.response ?? null,
    };
  } catch (error) {
    if (error instanceof SendDeferredError) throw error;
    const retryAfterMs = throttlingRetryDelay(error);
    if (retryAfterMs !== null) {
      logger.warn(
        { teamId, error: (error as Error).message },
        "ESP throttled the send",
      );
      throw new SendDeferredError(retryAfterMs, (error as Error).message);
    }
    captureError({
      error,
      source: "mail.send",
      teamId,
      severity: "critical",
    });
    throw error;
  }

  // Logs ship to PostHog: never the recipient or the subject.
  logger.info({ teamId }, "Mail sent");
  captureEvent({
    event: "email_sent",
    source: "mail.send",
    teamId,
  });
  return result;
}

/**
 * Always attempts real delivery regardless of `NODE_ENV` — used for the
 * explicit "send a test email" action so users can verify their ESP
 * configuration actually works before relying on it.
 */
export async function sendTestMail({
  from,
  to,
  subject,
  html,
  teamId,
  espConfigId,
}: MailInput): Promise<void> {
  const transporter = await resolveTeamTransporter(teamId, espConfigId);
  await transporter.sendMail({
    from,
    to,
    subject,
    html,
    text: renderEmailToPlainText(html),
    headers: espConfigId ? await withSesConfigurationSet(espConfigId) : undefined,
  });
}
