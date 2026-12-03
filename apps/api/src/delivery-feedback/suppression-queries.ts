import { and, count, desc, eq, inArray } from "drizzle-orm";
import {
  itemsPerPage as defaultItemsPerPage,
  ownerReleasableSuppressionReasons,
  type SuppressionActorType,
  type SuppressionReason,
  suppressionReasonStrength,
} from "../config/constants";
import { recordConsentEvents } from "../contacts/consent";
import { suppressionConsentContext } from "../contacts/consent-context";
import { db } from "../db/client";
import { contacts, emailSuppressionActions, emailSuppressions } from "../db/schema";
import { normalizeEmail } from "../utils/email";
import { currentHashKeyVersion, hashRecipient } from "./suppression-hash";

export type Suppression = typeof emailSuppressions.$inferSelect;

/** Fast existence check for send-path enforcement — no row hydration. Used
 * at both required checkpoints: before enqueue and immediately before
 * transport (see `docs/bounces-and-complaints.md#8-suppression-model`). */
export async function isRecipientSuppressed(
  teamId: string,
  email: string,
): Promise<boolean> {
  const hash = hashRecipient(normalizeEmail(email));
  const [row] = await db
    .select({ id: emailSuppressions.id })
    .from(emailSuppressions)
    .where(
      and(
        eq(emailSuppressions.teamId, teamId),
        eq(emailSuppressions.recipientHash, hash),
        eq(emailSuppressions.active, true),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** Active suppressions for many recipients at once, keyed by normalized
 * email. Recipients that aren't suppressed are absent. */
export async function getActiveSuppressions(
  teamId: string,
  emails: string[],
  /** Pass the caller's transaction when there is one. */
  executor: Pick<typeof db, "select"> = db,
): Promise<Map<string, { suppressionId: string; reason: SuppressionReason }>> {
  const byHash = new Map(
    emails.map((email) => {
      const normalized = normalizeEmail(email);
      return [hashRecipient(normalized), normalized] as const;
    }),
  );
  const suppressions = new Map<
    string,
    { suppressionId: string; reason: SuppressionReason }
  >();
  if (byHash.size === 0) return suppressions;
  const rows = await executor
    .select({
      hash: emailSuppressions.recipientHash,
      suppressionId: emailSuppressions.suppressionId,
      reason: emailSuppressions.reason,
    })
    .from(emailSuppressions)
    .where(
      and(
        eq(emailSuppressions.teamId, teamId),
        inArray(emailSuppressions.recipientHash, [...byHash.keys()]),
        eq(emailSuppressions.active, true),
      ),
    );
  for (const row of rows) {
    const email = byHash.get(row.hash);
    if (email) {
      suppressions.set(email, {
        suppressionId: row.suppressionId,
        reason: row.reason as SuppressionReason,
      });
    }
  }
  return suppressions;
}

/** Active suppression reasons for many recipients at once, keyed by
 * normalized email. Recipients that aren't suppressed are absent. */
export async function getActiveSuppressionReasons(
  teamId: string,
  emails: string[],
  /** Pass the caller's transaction when there is one. */
  executor: Pick<typeof db, "select"> = db,
): Promise<Map<string, SuppressionReason>> {
  const suppressions = await getActiveSuppressions(teamId, emails, executor);
  return new Map([...suppressions].map(([email, { reason }]) => [email, reason]));
}

export async function getActiveSuppression(
  teamId: string,
  email: string,
): Promise<Suppression | null> {
  const hash = hashRecipient(normalizeEmail(email));
  const [row] = await db
    .select()
    .from(emailSuppressions)
    .where(
      and(
        eq(emailSuppressions.teamId, teamId),
        eq(emailSuppressions.recipientHash, hash),
        eq(emailSuppressions.active, true),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Adds a new suppression or strengthens an existing one — one row per
 * `(teamId, recipientHash)`, enforced by the schema's unique index.
 * Repeated signals bump `lastSuppressedAt` and keep the strongest `reason`
 * (`suppressionReasonStrength`). A fresh signal always clears a prior
 * release — a new hard bounce re-suppresses immediately and can never be
 * hidden by an old release (PRD acceptance criterion). Always appends an
 * immutable audit action.
 */
export async function addOrStrengthenSuppression({
  teamId,
  recipientEmail,
  reason,
  sourceEventId,
  actorType,
  actorUserId,
  explanation,
}: {
  teamId: string;
  recipientEmail: string;
  reason: SuppressionReason;
  sourceEventId?: string | null;
  actorType: SuppressionActorType;
  actorUserId?: string | null;
  explanation?: string | null;
}): Promise<Suppression> {
  const normalized = normalizeEmail(recipientEmail);
  const hash = hashRecipient(normalized);

  return db.transaction(async (tx) => {
    // A spam complaint also unsubscribes the contact, permanently: releasing
    // the suppression later doesn't resubscribe them (Mailchimp/Klaviyo
    // practice). Hard bounces stay a delivery matter only. Either way the
    // contact's consent history says what happened.
    const [contact] = await tx
      .select({ id: contacts.id, subscribed: contacts.subscribed })
      .from(contacts)
      .where(and(eq(contacts.teamId, teamId), eq(contacts.email, normalized)))
      .limit(1)
      .for("update");
    const consent = suppressionConsentContext(
      reason,
      actorType === "workspace_user" ? actorUserId : null,
    );
    let consentRecorded = false;
    if (reason === "complaint" && contact?.subscribed) {
      await tx
        .update(contacts)
        .set({ subscribed: false, updatedAt: new Date() })
        .where(eq(contacts.id, contact.id));
      await recordConsentEvents(tx, [
        { teamId, contactId: contact.id, action: "opt_out", context: consent },
      ]);
      consentRecorded = true;
    }
    /** A new or stronger suppression stops mail to the contact. */
    const recordSuppressed = async () => {
      if (!contact || consentRecorded) return;
      await recordConsentEvents(tx, [
        { teamId, contactId: contact.id, action: "suppressed", context: consent },
      ]);
    };

    const [existing] = await tx
      .select()
      .from(emailSuppressions)
      .where(
        and(
          eq(emailSuppressions.teamId, teamId),
          eq(emailSuppressions.recipientHash, hash),
        ),
      )
      .limit(1)
      .for("update");

    const now = new Date();

    if (!existing) {
      const [row] = await tx
        .insert(emailSuppressions)
        .values({
          teamId,
          recipientEmail,
          normalizedRecipient: normalized,
          recipientHash: hash,
          hashKeyVersion: currentHashKeyVersion(),
          reason,
          sourceEventId: sourceEventId ?? null,
          active: true,
          firstSuppressedAt: now,
          lastSuppressedAt: now,
        })
        .returning();
      await tx.insert(emailSuppressionActions).values({
        teamId,
        suppressionId: row.id,
        sourceEventId: sourceEventId ?? null,
        action: "created",
        actorType,
        actorUserId: actorUserId ?? null,
        explanation: explanation ?? null,
      });
      await recordSuppressed();
      return row;
    }

    const strongerReason =
      suppressionReasonStrength[reason] >
      suppressionReasonStrength[existing.reason as SuppressionReason]
        ? reason
        : (existing.reason as SuppressionReason);
    const reasonChanged = strongerReason !== existing.reason;
    const wasReleased = !existing.active;

    const [row] = await tx
      .update(emailSuppressions)
      .set({
        reason: strongerReason,
        sourceEventId: sourceEventId ?? existing.sourceEventId,
        active: true,
        lastSuppressedAt: now,
        releasedAt: null,
        releasedBy: null,
        releaseReason: null,
        updatedAt: now,
      })
      .where(eq(emailSuppressions.id, existing.id))
      .returning();

    if (reasonChanged || wasReleased) {
      await tx.insert(emailSuppressionActions).values({
        teamId,
        suppressionId: row.id,
        sourceEventId: sourceEventId ?? null,
        action: wasReleased ? "reactivated" : "reason_changed",
        actorType,
        actorUserId: actorUserId ?? null,
        explanation: explanation ?? null,
      });
      await recordSuppressed();
    }

    return row;
  });
}

/**
 * Releases an active suppression, enforcing the reactivation policy:
 * complaint suppressions can never be released by a `workspace_user` — only
 * `sendlit_operator`. Every permitted release is audited.
 *
 * Throws `Error("suppression_not_found")` or
 * `Error("suppression_not_releasable")`.
 */
export async function releaseSuppression({
  teamId,
  suppressionId,
  actorType,
  actorUserId,
  explanation,
}: {
  teamId: string;
  suppressionId: string;
  actorType: SuppressionActorType;
  actorUserId?: string | null;
  explanation?: string | null;
}): Promise<Suppression> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(emailSuppressions)
      .where(
        and(
          eq(emailSuppressions.teamId, teamId),
          eq(emailSuppressions.suppressionId, suppressionId),
        ),
      )
      .limit(1)
      .for("update");
    if (!existing?.active) {
      throw new Error("suppression_not_found");
    }

    const reason = existing.reason as SuppressionReason;
    if (
      actorType === "workspace_user" &&
      !ownerReleasableSuppressionReasons.includes(reason)
    ) {
      throw new Error("suppression_not_releasable");
    }

    const now = new Date();
    const [row] = await tx
      .update(emailSuppressions)
      .set({
        active: false,
        releasedAt: now,
        releasedBy: actorUserId ?? null,
        releaseReason: explanation ?? null,
        updatedAt: now,
      })
      .where(eq(emailSuppressions.id, existing.id))
      .returning();

    await tx.insert(emailSuppressionActions).values({
      teamId,
      suppressionId: row.id,
      action: "released",
      actorType,
      actorUserId: actorUserId ?? null,
      explanation: explanation ?? null,
    });

    return row;
  });
}

export async function getSuppressionBySuppressionId(
  teamId: string,
  suppressionId: string,
): Promise<Suppression | null> {
  const [row] = await db
    .select()
    .from(emailSuppressions)
    .where(
      and(
        eq(emailSuppressions.teamId, teamId),
        eq(emailSuppressions.suppressionId, suppressionId),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function listSuppressions({
  teamId,
  active,
  reason,
  offset = 1,
  rowsPerPage = defaultItemsPerPage,
}: {
  teamId: string;
  active?: boolean;
  reason?: SuppressionReason;
  offset?: number;
  rowsPerPage?: number;
}): Promise<Suppression[]> {
  const conditions = [eq(emailSuppressions.teamId, teamId)];
  if (active !== undefined) conditions.push(eq(emailSuppressions.active, active));
  if (reason) conditions.push(eq(emailSuppressions.reason, reason));

  return db
    .select()
    .from(emailSuppressions)
    .where(and(...conditions))
    .orderBy(desc(emailSuppressions.lastSuppressedAt))
    .limit(rowsPerPage)
    .offset((Math.max(offset, 1) - 1) * rowsPerPage);
}

export async function countSuppressions({
  teamId,
  active,
  reason,
}: {
  teamId: string;
  active?: boolean;
  reason?: SuppressionReason;
}): Promise<number> {
  const conditions = [eq(emailSuppressions.teamId, teamId)];
  if (active !== undefined) conditions.push(eq(emailSuppressions.active, active));
  if (reason) conditions.push(eq(emailSuppressions.reason, reason));

  const [row] = await db
    .select({ value: count() })
    .from(emailSuppressions)
    .where(and(...conditions));
  return row?.value ?? 0;
}
