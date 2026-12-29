import { sequenceAudience } from "../contacts/segment";
import { processUnmatchedEvents } from "../events/queries";
import { captureError, captureEvent } from "../observability";
import logger from "../services/log";
import {
  claimDueRule,
  completeBroadcastsWithoutRecipients,
  deleteRule,
  enrollContactsInOngoingSequence,
  getDueDateRules,
  getMatchingContactIds,
  getMatchingPublicContactIds,
  getSequenceRowById,
  lockBroadcast,
  markBroadcastSent,
} from "./queries";

/**
 * Ported from `courselit/apps/queue/src/domain/process-rules.ts`. Only handles
 * `DATE_OCCURRED` rules (used to schedule broadcasts). Tag/subscriber based
 * triggers are handled immediately by `automation/fire-event.ts` instead of
 * being polled here.
 *
 * Empty-audience broadcasts: after lock, mark completed here via
 * `markBroadcastSent`. The sequence/mail workers only complete broadcasts when
 * the last `ongoing_sequences` row finishes. Broadcasts that lose their last
 * recipients any other way are completed by `completeFinishedBroadcastsOnce`.
 */
export async function processRules() {
  while (true) {
    try {
      await processDueRulesOnce();
    } catch (err: any) {
      logger.error({ error: err.message }, "processRules.loop failed");
      captureError({
        error: err,
        source: "automation.process_rules.loop",
        severity: "critical",
      });
    }
    try {
      await completeFinishedBroadcastsOnce();
    } catch (err: any) {
      logger.error({ error: err.message }, "broadcast completion sweep failed");
      captureError({ error: err, source: "automation.complete_broadcasts" });
    }
    try {
      // Custom events whose inline matching was cut off — see
      // docs/custom_events.md#recovery.
      await processUnmatchedEvents();
    } catch (err: any) {
      logger.error({ error: err.message }, "event recovery sweep failed");
      captureError({ error: err, source: "events.recovery_sweep" });
    }

    await new Promise((resolve) => setTimeout(resolve, 60 * 1000));
  }
}

/** Completes broadcasts whose remaining recipients are gone, which would
 * otherwise stay `active` and couldn't be archived. */
export async function completeFinishedBroadcastsOnce(): Promise<void> {
  for (const { sequenceId, teamId } of await completeBroadcastsWithoutRecipients()) {
    captureEvent({
      event: "broadcast_sent",
      source: "automation.complete_broadcasts",
      teamId,
      properties: { sequence_id: sequenceId },
    });
  }
}

/** One scheduler pass, extracted so recovery and per-rule isolation are
 * executable without entering the perpetual production polling loop. */
export async function processDueRulesOnce(): Promise<void> {
  const dueRules = await getDueDateRules();
  for (const rule of dueRules) {
    try {
      await processRule(rule);
    } catch (err: any) {
      logger.error(
        { error: err.message, sequence_id: rule.sequenceId },
        "processRules.rule failed",
      );
      captureError({
        error: err,
        source: "automation.process_rules.rule",
        teamId: rule.teamId,
        context: { sequence_id: rule.sequenceId },
      });
    }
  }
}

export async function processRule(rule: {
  ruleId: string;
  teamId: string;
  sequenceId: string;
}) {
  // Rescheduled or paused since the scheduler listed it.
  if (!(await claimDueRule(rule.ruleId))) return;

  // sequenceId on a rule is now the internal sequences.id; find its row.
  const sequenceRow = await getSequenceRowById(rule.sequenceId);
  if (!sequenceRow) {
    await deleteRule(rule.ruleId);
    return;
  }

  const contactIds = await getMatchingContactIds(
    rule.teamId,
    sequenceAudience(sequenceRow),
  );

  logger.info(
    { sequence_id: sequenceRow.sequenceId, recipients: contactIds.length },
    "Enrolling contacts into broadcast",
  );

  await enrollContactsInOngoingSequence({
    teamId: rule.teamId,
    sequenceId: sequenceRow.id,
    contactIds,
  });

  captureEvent({
    event: "broadcast_recipients_enrolled",
    source: "automation.process_rules",
    teamId: rule.teamId,
    properties: {
      sequence_id: sequenceRow.sequenceId,
      recipients_count: contactIds.length,
    },
  });

  const publicContactIds = await getMatchingPublicContactIds(
    rule.teamId,
    sequenceAudience(sequenceRow),
  );
  // lockBroadcast must run before markBroadcastSent: the latter jsonb_set's
  // `{broadcast,sentAt}` and needs `report.broadcast` to already exist.
  await lockBroadcast(sequenceRow.id, publicContactIds);

  if (sequenceRow.type === "broadcast" && contactIds.length === 0) {
    await markBroadcastSent(sequenceRow.sequenceId);
    captureEvent({
      event: "broadcast_sent",
      source: "automation.process_rules",
      teamId: rule.teamId,
      properties: {
        sequence_id: sequenceRow.sequenceId,
        recipients_count: 0,
      },
    });
  }

  await deleteRule(rule.ruleId);
}
