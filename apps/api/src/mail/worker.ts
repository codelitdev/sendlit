import { DelayedError, type Job, UnrecoverableError, Worker } from "bullmq";
import { eq } from "drizzle-orm";
import { isFatalEspError } from "../automation/sending-health";
import {
  commitSendReservation,
  releaseSendReservation,
  reserveSend,
} from "../billing/entitlements";
import { evaluateTeamReputation } from "../billing/reputation";
import { db } from "../db/client";
import { teams, transactionalEmails } from "../db/schema";
import { resolvePinnedDeliverySource } from "../delivery/queries";
import { commitQuotaForOutbound, releaseQuotaForOutbound } from "../delivery/quota";
import { evaluateSharedEspSoon } from "../delivery/shared-esp-guard";
import { notifyFeedbackMilestones } from "../delivery-feedback/feedback-requirement";
import {
  getOutboundMessageByTransactionalEmailId,
  markOutboundAccepted,
  markOutboundBounced,
} from "../delivery-feedback/outbound-queries";
import {
  extractProviderMessageId,
  withCorrelationHeaders,
} from "../delivery-feedback/outbound-send";
import {
  addOrStrengthenSuppression,
  isRecipientSuppressed,
} from "../delivery-feedback/suppression-queries";
import { captureError } from "../observability";
import logger from "../services/log";
import { withoutProviderTracking } from "../settings/esp/provider-capabilities";
import { trackingOriginForTeam } from "../settings/tracking-domain/queries";
import { getTeam } from "../team/queries";
import {
  claimTransactionalEmailForSending,
  markTransactionalEmailBounced,
  markTransactionalEmailFailed,
  markTransactionalEmailSent,
  markTransactionalEmailSuppressed,
  releaseTransactionalEmailClaim,
} from "../transactional/queries";
import { getTrackedClickUrl, getTrackingPixelUrl } from "../utils/mail";
import { generatePixelToken } from "../utils/pixel-jwt";
import { SendDeferredError } from "./rate-limit";
import { appendTrackingPixelToHtml, transformLinksForClickTracking } from "./render";
import { sendMail } from "./send";
import { registerWorkerEvents, workerOptions } from "./worker-options";

async function processCampaignJob(job: Job) {
  const { to, from, subject, body, headers, teamId } = job.data;
  try {
    await sendMail({
      purpose: "campaign",
      from,
      to,
      subject,
      html: body,
      headers,
      teamId,
    });
  } catch (err: any) {
    logger.error(
      {
        error: err.message,
        job_id: String(job.id),
        error_code: err?.code,
        response_code: err?.responseCode,
      },
      "mail worker failed",
    );
    captureError({
      error: err,
      source: "worker.mail",
      teamId,
      context: {
        job_id: String(job.id),
        queue_name: "mail",
        error_code: err?.code,
        response_code: err?.responseCode,
      },
    });
    throw err;
  }
}

/**
 * Whether the ESP permanently refused this recipient (or the message to them).
 * A 5xx to the login, connection or sender address, or one that names the
 * account or sender, says nothing about the recipient, who must not be
 * suppressed for it. Nodemailer sets `command` to the step that failed.
 */
function isRecipientRejection(err: any): boolean {
  const { responseCode, command, code } = err ?? {};
  if (typeof responseCode !== "number" || responseCode < 500 || responseCode >= 600) {
    return false;
  }
  if (code === "EAUTH" || (command && command !== "RCPT TO" && command !== "DATA")) {
    return false;
  }
  return (
    !isFatalEspError(err) &&
    !/verified sender|sender (identity|signature)|from address|your account/i.test(
      String(err.message),
    )
  );
}

/**
 * Transactional jobs let BullMQ's own `attempts`/backoff drive retries: a
 * transient or ESP account error rethrows so BullMQ retries it, a permanent
 * rejection of the recipient (5xx) throws `UnrecoverableError` so it doesn't,
 * and only the final attempt marks the row `failed`. See
 * `docs/transactional-emails.md#send-pipeline`.
 */
async function processTransactionalJob(job: Job, token?: string) {
  const { transactionalEmailId } = job.data as {
    transactionalEmailId: string;
  };
  const row = await claimTransactionalEmailForSending(transactionalEmailId);
  // Deleted since enqueue, or a stale duplicate delivery arriving after an
  // earlier attempt already reached a terminal state — nothing to (re)send.
  if (!row) return;
  let outbound: Awaited<ReturnType<typeof getOutboundMessageByTransactionalEmailId>> =
    null;

  try {
    const team = await getTeam(row.teamId);
    if (!team) {
      await markTransactionalEmailFailed(row.id, "Team not found");
      return;
    }
    if (!row.outboxId) {
      await markTransactionalEmailFailed(row.id, "Team ESP is not configured.");
      return;
    }
    const pin = await resolvePinnedDeliverySource({
      teamId: row.teamId,
      type: row.deliverySourceType as "organization" | "team",
      espConfigId: row.outboxId,
      espGrantId: row.espGrantId,
    });

    outbound = await getOutboundMessageByTransactionalEmailId(row.id);
    if (outbound) {
      await db.transaction(async (tx) => {
        await reserveSend(tx, {
          organizationId: team.organizationId,
          outboundMessageId: outbound!.id,
          purpose: "transactional",
        });
      });
    }

    // Recheck immediately before transport — closes the race between
    // enqueue and a bounce/complaint that suppressed this recipient in the
    // meantime. Exits idempotently as `suppressed`, never `failed`. See
    // docs/bounces-and-complaints.md#8-suppression-model.
    if (await isRecipientSuppressed(row.teamId, row.toEmail)) {
      await markTransactionalEmailSuppressed(row.id);
      if (outbound) {
        await releaseQuotaForOutbound(outbound.id, "suppressed");
        await releaseSendReservation(outbound.id);
      }
      return;
    }

    // Tracking rewrites are applied here, at send time, from the row's
    // opt-in flags — the stored `html` snapshot stays pre-rewrite (see
    // `transactional/queries.ts#createTransactionalEmail`).
    let html = row.html ?? "";
    const origin =
      row.trackClicks || row.trackOpens
        ? await trackingOriginForTeam(row.teamId)
        : undefined;
    if (row.trackClicks) {
      html = transformLinksForClickTracking(
        html,
        (originalUrl, index) => {
          const token = generatePixelToken({
            type: "txe",
            txeId: row.txeId,
            index,
            link: encodeURIComponent(originalUrl),
          });
          return getTrackedClickUrl(token, origin);
        },
        { txe_id: row.txeId },
        origin,
      );
    }
    if (row.trackOpens) {
      const pixelToken = generatePixelToken({
        type: "txe",
        txeId: row.txeId,
      });
      const pixelUrl = getTrackingPixelUrl(pixelToken, origin);
      html = appendTrackingPixelToHtml(html, pixelUrl);
    }

    const result = await sendMail({
      purpose: "transactional",
      from: row.fromEmail || "",
      to: row.toEmail,
      subject: row.subject,
      html,
      text: row.text ?? undefined,
      replyTo: row.replyTo,
      // What SendLit tracks here, the ESP shouldn't track again.
      headers: withoutProviderTracking(
        pin.provider,
        withCorrelationHeaders(
          outbound,
          (row.headers as Record<string, string> | null) ?? undefined,
        ),
        { opens: row.trackOpens, clicks: row.trackClicks },
      ),
      teamId: row.teamId,
      espConfigId: row.outboxId,
      secretVersion: pin.secretVersion,
      messageId: outbound?.rfcMessageId ?? undefined,
    });
    await markTransactionalEmailSent(row.id);
    if (outbound) {
      await markOutboundAccepted(outbound.id, {
        providerMessageId: extractProviderMessageId(
          outbound.provider,
          result.providerResponse,
        ),
      });
      await commitQuotaForOutbound(outbound.id);
      await commitSendReservation(outbound.id);
      await notifyFeedbackMilestones(row.teamId);
    }
  } catch (err: any) {
    if (err instanceof SendDeferredError && token) {
      // Rate limited: run the job again later without using up an attempt.
      await releaseTransactionalEmailClaim(row.id);
      await job.moveToDelayed(Date.now() + err.retryAfterMs, token);
      throw new DelayedError();
    }
    const responseCode = err?.responseCode;
    const logContext = {
      error: err.message,
      job_id: String(job.id),
      txe_id: row.txeId,
      error_code: err?.code,
      response_code: responseCode,
    };

    if (isRecipientRejection(err)) {
      await markTransactionalEmailBounced(row.id, err.message);
      if (outbound) {
        await markOutboundBounced(outbound.id);
        await evaluateTeamReputation(row.teamId).catch(() => undefined);
        await evaluateSharedEspSoon(outbound).catch(() => undefined);
        await releaseQuotaForOutbound(outbound.id, "provider_rejected");
        await releaseSendReservation(outbound.id);
      }
      // Mirrors this synchronous SMTP signal into the suppression
      // system directly — there is no webhook receipt/event backing
      // it, so `sourceEventId` stays null (both fields are nullable
      // for exactly this case; see docs/bounces-and-complaints.md's
      // Phase 0 requirement to mirror synchronous 5xx handling).
      await addOrStrengthenSuppression({
        teamId: row.teamId,
        recipientEmail: row.toEmail,
        reason: "hard_bounce",
        actorType: "system",
        explanation: `Synchronous SMTP ${responseCode} rejection`,
      });
      logger.error(logContext, "transactional mail bounced");
      captureError({
        error: err,
        source: "worker.transactional",
        teamId: row.teamId,
        context: { ...logContext, queue_name: "mail" },
      });
      // No point retrying a permanent rejection.
      throw new UnrecoverableError(err.message);
    }

    const isFinalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    if (isFinalAttempt) {
      await markTransactionalEmailFailed(row.id, err.message);
      if (outbound) {
        await releaseQuotaForOutbound(outbound.id, "terminal_failure");
        await releaseSendReservation(outbound.id);
      }
    } else {
      await releaseTransactionalEmailClaim(row.id);
    }
    logger.error(logContext, "transactional mail worker failed");
    captureError({
      error: err,
      source: "worker.transactional",
      teamId: row.teamId,
      context: { ...logContext, queue_name: "mail" },
    });
    throw err;
  }
}

/** Emails sent at once by one process. */
const CONCURRENCY = 20;
/** Of those, the most for one organization, which shares the slots fairly. */
const MAX_PER_ORGANIZATION = 5;

const sending = new Map<string, number>();

async function jobOrganization(job: Job): Promise<string | undefined> {
  const { transactionalEmailId, teamId } = job.data;
  if (!transactionalEmailId && !teamId) return undefined;
  const query = db.select({ id: teams.organizationId }).from(teams);
  const [row] =
    job.name === "transactional"
      ? await query
          .innerJoin(transactionalEmails, eq(transactionalEmails.teamId, teams.id))
          .where(eq(transactionalEmails.id, transactionalEmailId))
          .limit(1)
      : await query.where(eq(teams.id, teamId)).limit(1);
  return row?.id;
}

const worker = new Worker(
  "mail",
  async (job, token) => {
    const organizationId = await jobOrganization(job);
    const active = organizationId ? (sending.get(organizationId) ?? 0) : 0;
    if (active >= MAX_PER_ORGANIZATION && token) {
      // Free this slot for others and try again shortly, spread out so that a
      // long queue doesn't come back all at once.
      const delay = 1_000 + Math.floor(Math.random() * 2_000);
      await job.moveToDelayed(Date.now() + delay, token);
      throw new DelayedError();
    }
    if (organizationId) sending.set(organizationId, active + 1);
    try {
      return job.name === "transactional"
        ? await processTransactionalJob(job, token)
        : await processCampaignJob(job);
    } finally {
      if (organizationId) {
        const left = sending.get(organizationId)! - 1;
        if (left > 0) sending.set(organizationId, left);
        else sending.delete(organizationId);
      }
    }
  },
  { ...workerOptions, concurrency: CONCURRENCY },
);

registerWorkerEvents(worker, "mail");

export default worker;
