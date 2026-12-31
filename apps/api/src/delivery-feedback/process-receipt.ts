import { evaluateTeamReputation } from "../billing/reputation";
import {
  type DeliveryEventType,
  finalSoftBounceSuppressionThreshold,
} from "../config/constants";
import { evaluateSharedEspSoon } from "../delivery/shared-esp-guard";
import { captureError } from "../observability";
import logger from "../services/log";
import { isTeamPurged } from "../team/purge";
import { normalizeEmail } from "../utils/email";
import { getProviderAdapter } from "./adapters/registry";
import type { NormalizedCanonicalEvent } from "./adapters/types";
import { correlateOutboundMessage } from "./correlation";
import {
  insertCanonicalEventIfNew,
  linkEventToOutboundMessage,
} from "./delivery-event-queries";
import { recordFeedbackConnectionVerified } from "./feedback-connection-queries";
import type { OutboundMessage } from "./outbound-queries";
import { applyEventToProjection } from "./projection";
import { computeFinalSoftBounceStreak } from "./soft-bounce-streak";
import { addOrStrengthenSuppression } from "./suppression-queries";
import {
  claimReceiptForProcessing,
  decryptReceiptPayload,
  getWebhookReceiptById,
  markReceiptDeadLetter,
  markReceiptFailedForRetry,
  markReceiptPartial,
  markReceiptProcessed,
  type WebhookReceipt,
} from "./webhook-receipt-queries";

/**
 * Claims and normalizes one durable receipt into canonical events, applying
 * projection/suppression side effects — the async half of
 * `docs/bounces-and-complaints.md#4-durable-receipt-inbox`. Called by both
 * the BullMQ worker and the recovery poller, so it must be safe to invoke
 * concurrently for the same receipt (the claim is the guard).
 */
export async function processWebhookReceipt(receiptId: string): Promise<void> {
  const claimed = await claimReceiptForProcessing(receiptId);
  if (!claimed) return;

  const receipt = await getWebhookReceiptById(receiptId);
  if (!receipt) return;

  const adapter = getProviderAdapter(receipt.provider);
  if (!adapter) {
    await markReceiptDeadLetter(receiptId, "unsupported_provider");
    return;
  }

  const rawBody = decryptReceiptPayload(receipt);
  if (!rawBody) {
    await markReceiptDeadLetter(receiptId, "missing_payload");
    return;
  }

  let events: NormalizedCanonicalEvent[];
  try {
    events = adapter.normalize(rawBody);
  } catch (err: any) {
    logger.error(
      { error: err.message, receipt_id: receipt.receiptId },
      "feedback receipt normalization failed",
    );
    captureError({
      error: err,
      source: "feedback.normalize",
      context: {
        provider: receipt.provider,
        receipt_id: receipt.receiptId,
      },
    });
    await markReceiptFailedForRetry(receiptId, "normalize_failed");
    return;
  }

  let anyFailed = false;
  let anyPurged = false;
  for (const event of events) {
    try {
      if ((await processOneEvent(receipt, event)) === "team_purged") anyPurged = true;
    } catch (err: any) {
      anyFailed = true;
      logger.error(
        {
          error: err.message,
          receipt_id: receipt.receiptId,
          event_type: event.eventType,
        },
        "feedback event processing failed",
      );
      captureError({
        error: err,
        source: "feedback.process_event",
        context: {
          provider: receipt.provider,
          receipt_id: receipt.receiptId,
          event_type: event.eventType,
        },
      });
    }
  }

  if (anyFailed) {
    await markReceiptPartial(receiptId, { dropPayload: anyPurged });
  } else {
    await markReceiptProcessed(receiptId, {
      dropPayload:
        anyPurged || adapter.retainPayloadAfterProcessing?.(rawBody) === false,
    });
    // A fully-processed authenticated receipt is the PRD's definition
    // of a healthy connection — not just the manual "test" action.
    await recordFeedbackConnectionVerified(receipt.connectionId, { event: true });
  }
}

async function processOneEvent(
  receipt: WebhookReceipt,
  event: NormalizedCanonicalEvent,
): Promise<"team_purged" | undefined> {
  const outbound = await correlateOutboundMessage({
    connectionId: receipt.connectionId,
    sendlitMessageId: event.sendlitMessageId,
    providerMessageId: event.providerMessageId,
    recipientEmail: event.recipientEmail,
  });
  // A custom connection's receipts always carry `teamId` already (assigned
  // from the connection at receipt time); this only matters for a shared
  // connection, whose receipts are teamless until a uniquely matched
  // outbound message assigns one — see
  // docs/bounces-and-complaints.md#6-correlation.
  const teamId = receipt.teamId ?? outbound?.teamId ?? null;

  // Late news about a purged team's mail still counts towards the shared
  // mailbox's bounce rate, but nothing about the recipient is stored again.
  if (teamId && (await isTeamPurged(teamId))) {
    if (outbound) await applyOutcome(outbound, event);
    return "team_purged";
  }

  // An event no team owns can never be read or erased through one, so it is
  // stored without the address (the reason often quotes it).
  const owned = Boolean(
    receipt.teamId ?? (event.eventType !== "unknown" && outbound?.teamId),
  );
  const recipientEmail = owned ? (event.recipientEmail ?? null) : null;
  const inserted = await insertCanonicalEventIfNew({
    connectionId: receipt.connectionId,
    receiptId: receipt.id,
    teamId: receipt.teamId,
    provider: receipt.provider,
    providerEventKey: event.providerEventKey,
    providerMessageId: event.providerMessageId ?? null,
    recipientEmail,
    normalizedRecipient: recipientEmail ? normalizeEmail(recipientEmail) : null,
    eventType: event.eventType,
    bounceClass: event.bounceClass ?? null,
    smtpCode: event.smtpCode ?? null,
    enhancedStatusCode: event.enhancedStatusCode ?? null,
    reason: owned ? (event.reason ?? null) : null,
    remoteMta: event.remoteMta ?? null,
    occurredAt: event.occurredAt,
    receivedAt: receipt.receivedAt,
    metadata: event.metadata ?? {},
  });
  // Duplicate provider event (idempotency key collision) — already fully
  // processed the first time; nothing left to do.
  if (!inserted) return;

  if (event.eventType === "unknown") return;

  if (outbound && teamId) {
    await linkEventToOutboundMessage(inserted.id, outbound.id, teamId);
    await applyOutcome(outbound, event);
  }

  await applySuppressionSideEffect({
    teamId,
    recipientEmail: event.recipientEmail ?? outbound?.recipientEmail ?? null,
    eventType: event.eventType,
    sourceEventId: inserted.id,
  });
}

/** Records the outcome on the send ledger and re-checks sending health. */
async function applyOutcome(
  outbound: OutboundMessage,
  event: NormalizedCanonicalEvent,
): Promise<void> {
  await applyEventToProjection(outbound.id, event.eventType, event.occurredAt);
  if (
    event.eventType === "hard_bounce" ||
    event.eventType === "soft_bounce" ||
    event.eventType === "rejected" ||
    event.eventType === "complaint"
  ) {
    // A reputation calculation must never make an authenticated
    // provider receipt retry; the hourly sweep is the durable backup.
    await evaluateTeamReputation(outbound.teamId).catch(() => undefined);
    await evaluateSharedEspSoon(outbound).catch(() => undefined);
  }
}

async function applySuppressionSideEffect({
  teamId,
  recipientEmail,
  eventType,
  sourceEventId,
}: {
  teamId: string | null;
  recipientEmail: string | null;
  eventType: DeliveryEventType;
  sourceEventId: string;
}): Promise<void> {
  // Never guess: no team (unmatched platform event) or no recipient (a
  // redacted complaint that didn't correlate) means no suppression side
  // effect — see docs/bounces-and-complaints.md#6-correlation.
  if (!teamId || !recipientEmail) return;

  if (eventType === "hard_bounce") {
    await addOrStrengthenSuppression({
      teamId,
      recipientEmail,
      reason: "hard_bounce",
      sourceEventId,
      actorType: "system",
    });
    return;
  }
  if (eventType === "complaint") {
    await addOrStrengthenSuppression({
      teamId,
      recipientEmail,
      reason: "complaint",
      sourceEventId,
      actorType: "system",
    });
    return;
  }
  if (eventType === "suppressed") {
    await addOrStrengthenSuppression({
      teamId,
      recipientEmail,
      reason: "provider_suppression",
      sourceEventId,
      actorType: "system",
    });
    return;
  }
  if (eventType === "soft_bounce") {
    const streak = await computeFinalSoftBounceStreak(
      teamId,
      normalizeEmail(recipientEmail),
    );
    if (streak >= finalSoftBounceSuppressionThreshold) {
      await addOrStrengthenSuppression({
        teamId,
        recipientEmail,
        reason: "repeated_soft_bounce",
        sourceEventId,
        actorType: "system",
      });
    }
  }
}
