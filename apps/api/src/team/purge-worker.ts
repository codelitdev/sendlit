import {
  and,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { PgTable, PgUpdateSetSource } from "drizzle-orm/pg-core";
import { db } from "../db/client";
import {
  abuseFlags,
  contacts,
  emailDeliveryEvents,
  emailSuppressions,
  emailTemplates,
  espConfigs,
  espConfigTeamGrants,
  espFeedbackConnections,
  espWebhookReceipts,
  eventDefinitions,
  mailDispatchOutbox,
  oauthAccessToken,
  oauthConsent,
  oauthPostLoginTeamSelections,
  oauthRefreshToken,
  outboundMessages,
  reputationConnections,
  segments,
  sendingDomains,
  sequenceEmails,
  sequences,
  settings,
  signupConfirmations,
  signupForms,
  teamApiKeys,
  teamDeliverySettings,
  teamMembers,
  teamPurges,
  transactionalEmails,
} from "../db/schema";
import { releaseTeamSendingDomains } from "../delivery/team-sending-domain";
import { CORRELATION_WINDOW_MS } from "../delivery-feedback/correlation";
import {
  PURGED_RECIPIENT_PREFIX,
  purgedRecipientMarker,
} from "../delivery-feedback/suppression-hash";
import { removeTransactionalMailJobs } from "../mail/queue";
import { deleteTeamMediaFiles } from "../media/queries";
import { captureError, captureEvent } from "../observability";
import { recordOrganizationAuditEvent } from "../organization/audit";
import logger from "../services/log";
import { transitionEspConfig } from "../settings/esp/queries";
import type { TeamPurge } from "./purge";
import { archiveTeam } from "./queries";

/** Every statement touches at most this many of the team's rows (and what
 * cascades from them), so none holds locks for long. */
const BATCH_SIZE = 500;
const POLL_INTERVAL_MS = 15_000;
const LEASE_MS = 5 * 60_000;
const LEASE_RENEW_MS = 30_000;
const RETRY_BASE_MS = 60_000;
const RETRY_MAX_MS = 60 * 60_000;
const MAX_PASSES = 10;

/** Called before every batch: renews the lease, and throws when the process
 * is shutting down. */
type KeepAlive = () => Promise<void>;
type Deletable = PgTable & { id: any };

class PurgeInterruptedError extends Error {}

/** Runs `batch` until it finds nothing left; returns the rows it handled. */
async function drain(keepAlive: KeepAlive, batch: () => Promise<number>) {
  let total = 0;
  for (;;) {
    await keepAlive();
    const count = await batch();
    if (count === 0) return total;
    total += count;
  }
}

async function deleteRows(
  table: Deletable,
  where: SQL | undefined,
  keepAlive: KeepAlive,
): Promise<number> {
  return drain(keepAlive, async () => {
    const batch = db.select({ id: table.id }).from(table).where(where);
    const result = await db
      .delete(table)
      .where(inArray(table.id, batch.limit(BATCH_SIZE)))
      .returning({ id: table.id });
    return result.length;
  });
}

async function updateRows<T extends Deletable>(
  table: T,
  values: PgUpdateSetSource<T>,
  where: SQL | undefined,
  keepAlive: KeepAlive,
): Promise<number> {
  return drain(keepAlive, async () => {
    const batch = db
      .select({ id: table.id })
      .from(table as Deletable)
      .where(where);
    const result = await db
      .update(table)
      .set(values)
      .where(inArray(table.id, batch.limit(BATCH_SIZE)))
      .returning({ id: table.id });
    return result.length;
  });
}

/** Single emails, with their dispatch rows and the queued or finished jobs in
 * Redis (a failed job keeps the ESP's reply, which can name the recipient). */
async function deleteTransactionalEmails(teamId: string, keepAlive: KeepAlive) {
  return drain(keepAlive, async () => {
    const emails = await db
      .select({ id: transactionalEmails.id })
      .from(transactionalEmails)
      .where(eq(transactionalEmails.teamId, teamId))
      .limit(BATCH_SIZE);
    if (emails.length === 0) return 0;
    const ids = emails.map((email) => email.id);
    const dispatches = await db
      .select({ id: mailDispatchOutbox.id, dispatchId: mailDispatchOutbox.dispatchId })
      .from(mailDispatchOutbox)
      .innerJoin(
        outboundMessages,
        eq(outboundMessages.id, mailDispatchOutbox.outboundMessageId),
      )
      .where(inArray(outboundMessages.transactionalEmailId, ids));
    await removeTransactionalMailJobs([
      ...dispatches.map((dispatch) => dispatch.dispatchId),
      ...ids,
    ]);
    if (dispatches.length > 0) {
      await db.delete(mailDispatchOutbox).where(
        inArray(
          mailDispatchOutbox.id,
          dispatches.map((dispatch) => dispatch.id),
        ),
      );
    }
    await db.delete(transactionalEmails).where(inArray(transactionalEmails.id, ids));
    return emails.length;
  });
}

/** Delivery events, and the stored copy of the webhook each came in with. A
 * copy still waiting to be processed is left: it may hold other teams' events,
 * and `process-receipt.ts` drops it once done. */
async function deleteDeliveryEvents(teamId: string, keepAlive: KeepAlive) {
  return drain(keepAlive, async () => {
    const events = await db
      .select({ id: emailDeliveryEvents.id, receiptId: emailDeliveryEvents.receiptId })
      .from(emailDeliveryEvents)
      .where(eq(emailDeliveryEvents.teamId, teamId))
      .limit(BATCH_SIZE);
    if (events.length === 0) return 0;
    await db
      .update(espWebhookReceipts)
      .set({ encryptedPayload: null, safeHeaders: {} })
      .where(
        and(
          inArray(espWebhookReceipts.id, [
            ...new Set(events.map((event) => event.receiptId)),
          ]),
          inArray(espWebhookReceipts.status, ["processed", "partial", "dead_letter"]),
        ),
      );
    await db.delete(emailDeliveryEvents).where(
      inArray(
        emailDeliveryEvents.id,
        events.map((event) => event.id),
      ),
    );
    return events.length;
  });
}

/**
 * Takes the people out of the send ledger. The rows stay, because the
 * organization's monthly sends, its rolling marketing allowance and the shared
 * mailbox's bounce rates are counted from them: deleting them would hand quota
 * back and hide a bad list.
 *
 * Sends from the last week through a shared mailbox keep a keyed hash of the
 * recipient instead, so a late webhook that only names the address is still
 * matched to this team, not to another one that mails the same person.
 * `clearPurgedRecipientHashes` removes it a week later.
 */
async function anonymizeLedger(teamId: string, keepAlive: KeepAlive) {
  return drain(keepAlive, async () => {
    const rows = await db
      .select({
        id: outboundMessages.id,
        recipient: outboundMessages.normalizedRecipient,
        createdAt: outboundMessages.createdAt,
        connectionId: outboundMessages.feedbackConnectionId,
        source: outboundMessages.deliverySourceType,
      })
      .from(outboundMessages)
      .where(
        and(
          eq(outboundMessages.teamId, teamId),
          gt(outboundMessages.normalizedRecipient, ""),
          sql`${outboundMessages.normalizedRecipient} NOT LIKE ${`${PURGED_RECIPIENT_PREFIX}%`}`,
        ),
      )
      .limit(BATCH_SIZE);
    if (rows.length === 0) return 0;
    const cutoff = Date.now() - CORRELATION_WINDOW_MS;
    const markers = rows
      .filter(
        (row) =>
          row.source === "organization" &&
          row.connectionId &&
          (row.createdAt?.getTime() ?? 0) >= cutoff,
      )
      .map((row) => sql`WHEN ${row.id} THEN ${purgedRecipientMarker(row.recipient)}`);
    const teamOwned = sql`${outboundMessages.deliverySourceType} = 'team'`;
    await db
      .update(outboundMessages)
      .set({
        recipientEmail: "",
        normalizedRecipient:
          markers.length > 0
            ? sql`CASE ${outboundMessages.id}::text ${sql.join(markers, sql` `)} ELSE '' END`
            : "",
        submissionKey: null,
        rfcMessageId: null,
        // SES's own message id; other providers' is their raw SMTP reply.
        providerMessageId: sql`CASE WHEN ${outboundMessages.provider} = 'ses' THEN ${outboundMessages.providerMessageId} END`,
        deliveryStatus: sql`CASE WHEN ${outboundMessages.deliveryStatus} = 'queued' THEN 'cancelled' ELSE ${outboundMessages.deliveryStatus} END`,
        // The team's own ESP and its webhook connection are deleted below.
        espConfigId: sql`CASE WHEN ${teamOwned} THEN NULL ELSE ${outboundMessages.espConfigId} END`,
        feedbackConnectionId: sql`CASE WHEN ${teamOwned} THEN NULL ELSE ${outboundMessages.feedbackConnectionId} END`,
        updatedAt: new Date(),
      })
      .where(
        inArray(
          outboundMessages.id,
          rows.map((row) => row.id),
        ),
      );
    return rows.length;
  });
}

type PassResult = { changed: number; contacts: number };

/** Erases everything found right now, in an order the foreign keys allow.
 * Safe to run again after stopping anywhere. */
async function erasePass(purge: TeamPurge, keepAlive: KeepAlive): Promise<PassResult> {
  const { teamId } = purge;
  let changed = 0;
  const remove = async (table: Deletable, where: SQL | undefined) => {
    changed += await deleteRows(table, where, keepAlive);
  };

  // Cancels the shared-mailbox grant with its queued mail and unspent quota
  // reservations, and removes the team's own domain from the ESP.
  await keepAlive();
  await archiveTeam(teamId);
  await releaseTeamSendingDomains({ teamId });
  const ownEsps = await db
    .select()
    .from(espConfigs)
    .where(eq(espConfigs.teamId, teamId));
  for (const esp of ownEsps) {
    if (esp.status === "retired" || (esp.status === "draft" && !esp.activatedAt)) {
      continue;
    }
    await transitionEspConfig(esp, "retire", { cancel: true });
  }

  await remove(teamApiKeys, eq(teamApiKeys.teamId, teamId));
  await remove(teamMembers, eq(teamMembers.teamId, teamId));
  // An OAuth grant's `referenceId` is the team it was given for.
  await remove(oauthAccessToken, eq(oauthAccessToken.referenceId, teamId));
  await remove(oauthRefreshToken, eq(oauthRefreshToken.referenceId, teamId));
  await remove(oauthConsent, eq(oauthConsent.referenceId, teamId));
  await db
    .delete(oauthPostLoginTeamSelections)
    .where(eq(oauthPostLoginTeamSelections.teamId, teamId));

  // Forms first: they are what could still add contacts.
  const forms = db
    .select({ id: signupForms.id })
    .from(signupForms)
    .where(eq(signupForms.teamId, teamId));
  await remove(signupConfirmations, inArray(signupConfirmations.formId, forms));
  await remove(signupForms, eq(signupForms.teamId, teamId));

  // Custom fields, events, consent history, enrolments, and per-contact
  // deliveries, opens and clicks cascade.
  const contactsErased = await deleteRows(
    contacts,
    eq(contacts.teamId, teamId),
    keepAlive,
  );
  changed += contactsErased;
  changed += await deleteTransactionalEmails(teamId, keepAlive);
  await remove(emailSuppressions, eq(emailSuppressions.teamId, teamId));
  changed += await deleteDeliveryEvents(teamId, keepAlive);
  changed += await anonymizeLedger(teamId, keepAlive);

  // Abuse flags are the organization's standing with SendLit, so they stay,
  // without the content they quote or the email whose deletion would take them.
  const emails = db
    .select({ id: sequenceEmails.id })
    .from(sequenceEmails)
    .innerJoin(sequences, eq(sequences.id, sequenceEmails.sequenceId))
    .where(eq(sequences.teamId, teamId));
  changed += await updateRows(
    abuseFlags,
    {
      sequenceEmailId: null,
      details: sql`${abuseFlags.details} - 'subject' - 'title' - 'reasons'`,
    },
    and(
      or(eq(abuseFlags.teamId, teamId), inArray(abuseFlags.sequenceEmailId, emails)),
      or(
        isNotNull(abuseFlags.sequenceEmailId),
        sql`${abuseFlags.details} ?| array['subject', 'title', 'reasons']`,
      ),
    ),
    keepAlive,
  );
  // Emails, sent versions and rules cascade.
  await remove(sequences, eq(sequences.teamId, teamId));
  await remove(emailTemplates, eq(emailTemplates.teamId, teamId));
  await remove(segments, eq(segments.teamId, teamId));
  await remove(eventDefinitions, eq(eventDefinitions.teamId, teamId));
  changed += (await deleteTeamMediaFiles(teamId, keepAlive)).deleted;
  await remove(reputationConnections, eq(reputationConnections.teamId, teamId));
  await remove(settings, eq(settings.teamId, teamId));
  await remove(teamDeliverySettings, eq(teamDeliverySettings.teamId, teamId));

  // The team's own ESPs, with their webhook connections.
  const connections = db
    .select({ id: espFeedbackConnections.id })
    .from(espFeedbackConnections)
    .where(eq(espFeedbackConnections.teamId, teamId));
  await remove(
    espWebhookReceipts,
    inArray(espWebhookReceipts.connectionId, connections),
  );
  await remove(espFeedbackConnections, eq(espFeedbackConnections.teamId, teamId));
  changed += await updateRows(
    outboundMessages,
    { espConfigId: null },
    and(
      eq(outboundMessages.teamId, teamId),
      eq(outboundMessages.deliverySourceType, "team"),
      isNotNull(outboundMessages.espConfigId),
    ),
    keepAlive,
  );
  await remove(espConfigs, eq(espConfigs.teamId, teamId));

  // The grant stays: the shared mailbox's quota counters hang off it.
  await remove(sendingDomains, eq(sendingDomains.teamId, teamId));
  changed += await updateRows(
    espConfigTeamGrants,
    { fromName: null, replyTo: null, fromEmail: null },
    and(
      eq(espConfigTeamGrants.teamId, teamId),
      or(
        isNotNull(espConfigTeamGrants.fromName),
        isNotNull(espConfigTeamGrants.replyTo),
        isNotNull(espConfigTeamGrants.fromEmail),
      ),
    ),
    keepAlive,
  );
  return { changed, contacts: contactsErased };
}

/** Webhook events the organization's shared mailboxes received but nobody
 * could match to a team may be about this one's recipients. No team can read
 * them, so the address goes from all of them. New ones never store it. */
async function anonymizeUnmatchedEvents(organizationId: string, keepAlive: KeepAlive) {
  const connections = db
    .select({ id: espFeedbackConnections.id })
    .from(espFeedbackConnections)
    .where(eq(espFeedbackConnections.organizationId, organizationId));
  await updateRows(
    emailDeliveryEvents,
    { recipientEmail: null, normalizedRecipient: null, reason: null },
    and(
      inArray(emailDeliveryEvents.connectionId, connections),
      isNull(emailDeliveryEvents.teamId),
      or(
        isNotNull(emailDeliveryEvents.recipientEmail),
        isNotNull(emailDeliveryEvents.reason),
      ),
    ),
    keepAlive,
  );
}

/** Erases one team and marks its purge completed. */
export async function runTeamPurge(
  purge: TeamPurge,
  keepAlive: KeepAlive = async () => {},
): Promise<void> {
  let contactsErased = 0;
  // Done means a whole pass found nothing, so a straggler that wrote behind
  // an earlier step (a signup, an import) is erased too.
  for (let pass = 1; ; pass += 1) {
    const result = await erasePass(purge, keepAlive);
    contactsErased += result.contacts;
    if (result.changed === 0) break;
    if (pass === MAX_PASSES) throw new Error("team_purge_did_not_settle");
  }
  await anonymizeUnmatchedEvents(purge.organizationId, keepAlive);

  const completed = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(teamPurges)
      .set({ completedAt: new Date(), leaseExpiresAt: null })
      .where(and(eq(teamPurges.id, purge.id), isNull(teamPurges.completedAt)))
      .returning({ id: teamPurges.id });
    if (!row) return false;
    await recordOrganizationAuditEvent(tx, {
      organizationId: purge.organizationId,
      actor: { type: "system" },
      action: "team.purged",
      teamId: purge.teamId,
      metadata: { externalId: purge.externalId },
    });
    return true;
  });
  if (!completed) return;
  captureEvent({
    event: "team_purged",
    source: "team.purge",
    teamId: purge.teamId,
    properties: {
      organization_id: purge.organizationId,
      contacts_erased_count: contactsErased,
    },
  });
}

async function leaseDuePurge(): Promise<TeamPurge | null> {
  return db.transaction(async (tx) => {
    const now = new Date();
    const [due] = await tx
      .select()
      .from(teamPurges)
      .where(
        and(
          isNull(teamPurges.completedAt),
          lte(teamPurges.nextAttemptAt, now),
          or(isNull(teamPurges.leaseExpiresAt), lte(teamPurges.leaseExpiresAt, now)),
        ),
      )
      .orderBy(teamPurges.nextAttemptAt)
      .limit(1)
      .for("update", { skipLocked: true });
    if (!due) return null;
    const [leased] = await tx
      .update(teamPurges)
      .set({
        leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
        attempts: due.attempts + 1,
      })
      .where(eq(teamPurges.id, due.id))
      .returning();
    return leased;
  });
}

let timer: NodeJS.Timeout | null = null;
let current: Promise<void> | null = null;
let stopping = false;

/** Runs every purge that is due, one at a time. A failure is reported and
 * retried with backoff until it succeeds, never given up on. */
export async function runDueTeamPurges(): Promise<void> {
  while (!stopping) {
    const purge = await leaseDuePurge();
    if (!purge) return;
    let renewedAt = Date.now();
    const keepAlive = async () => {
      if (stopping) throw new PurgeInterruptedError("shutting_down");
      if (Date.now() - renewedAt < LEASE_RENEW_MS) return;
      renewedAt = Date.now();
      await db
        .update(teamPurges)
        .set({ leaseExpiresAt: new Date(renewedAt + LEASE_MS) })
        .where(eq(teamPurges.id, purge.id));
    };
    try {
      await runTeamPurge(purge, keepAlive);
    } catch (error) {
      const interrupted = error instanceof PurgeInterruptedError;
      const delay = interrupted
        ? 0
        : Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(purge.attempts - 1, 10));
      await db
        .update(teamPurges)
        .set({ leaseExpiresAt: null, nextAttemptAt: new Date(Date.now() + delay) })
        .where(eq(teamPurges.id, purge.id));
      if (interrupted) return;
      captureError({
        error,
        source: "team.purge",
        severity: "critical",
        teamId: purge.teamId,
        context: {
          organization_id: purge.organizationId,
          attempts_made: purge.attempts,
        },
      });
    }
  }
}

/** Clears the recipient hashes a purge left on recent ledger rows, once no
 * webhook can be matched by address any more. One batch per call. */
export async function clearPurgedRecipientHashes(now = new Date()): Promise<number> {
  const [purge] = await db
    .select({ id: teamPurges.id, teamId: teamPurges.teamId })
    .from(teamPurges)
    .where(
      and(
        isNull(teamPurges.recipientHashesClearedAt),
        lt(teamPurges.completedAt, new Date(now.getTime() - CORRELATION_WINDOW_MS)),
      ),
    )
    .limit(1);
  if (!purge) return 0;
  const batch = db
    .select({ id: outboundMessages.id })
    .from(outboundMessages)
    .where(
      and(
        eq(outboundMessages.teamId, purge.teamId),
        gt(outboundMessages.normalizedRecipient, ""),
      ),
    )
    .limit(BATCH_SIZE);
  const cleared = await db
    .update(outboundMessages)
    .set({ normalizedRecipient: "" })
    .where(inArray(outboundMessages.id, batch))
    .returning({ id: outboundMessages.id });
  if (cleared.length === 0) {
    await db
      .update(teamPurges)
      .set({ recipientHashesClearedAt: now })
      .where(eq(teamPurges.id, purge.id));
  }
  return Math.max(cleared.length, 1);
}

function poll() {
  if (current || stopping) return;
  current = runDueTeamPurges()
    .catch((error) => {
      logger.error({ error: error?.message }, "team purge poll failed");
      captureError({ error, source: "team.purge.poll" });
    })
    .finally(() => {
      current = null;
    });
}

export function startTeamPurges(): void {
  if (timer) return;
  stopping = false;
  poll();
  timer = setInterval(poll, POLL_INTERVAL_MS);
  timer.unref();
}

/** Stops after the batch in progress; another process, or the next start,
 * carries on from there. */
export async function stopTeamPurges(): Promise<void> {
  stopping = true;
  if (timer) clearInterval(timer);
  timer = null;
  await current;
}
