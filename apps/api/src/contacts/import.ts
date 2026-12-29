import {
  type ContactImportStatus,
  type CustomFields,
  normalizeImportStatus,
} from "@sendlit/api-contract";
import { and, count, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { recordContactImport } from "../abuse/imports";
import { getOrganizationEntitlements } from "../billing/entitlements";
import { db } from "../db/client";
import { genPublicId } from "../db/id";
import { contacts, teams } from "../db/schema";
import {
  addOrStrengthenSuppression,
  getActiveSuppressionReasons,
} from "../delivery-feedback/suppression-queries";
import { captureEvent } from "../observability";
import { generateUniqueId } from "../utils/id";
import { recordConsentEvents } from "./consent";
import type { ConsentContext } from "./consent-context";
import {
  type Contact,
  mergeCustomFields,
  replaceContactCustomFieldValues,
} from "./queries";

/** An import refused as a whole; `message` is the REST error code. */
export class ImportError extends Error {
  constructor(
    code: "consent_confirmation_required",
    readonly detail: string,
  ) {
    super(code);
  }
}

export interface ImportContactRow {
  email: string;
  name?: string;
  tags?: string[];
  status?: string;
  createdAt?: string;
  optedInAt?: string;
  customFields?: CustomFields;
  row?: number;
}

export type ImportSkipReason =
  | "invalid_email"
  | "duplicate"
  | "pending_confirmation"
  | "unknown_status"
  | "plan_limit_reached";

export interface ImportContactsResult {
  importId: string;
  /** Every row that wasn't skipped, with the contact it created or matched. */
  contacts: { row?: number; email: string; contactId: string }[];
  created: number;
  updated: number;
  unchanged: number;
  suppressed: number;
  skipped: { row?: number; email: string; reason: ImportSkipReason }[];
}

interface PreparedRow {
  row?: number;
  email: string;
  name?: string;
  tags: string[];
  status: ContactImportStatus;
  createdAt?: Date;
  optedInAt?: Date;
  customFields?: CustomFields;
}

const emailSchema = z.string().email();

function signupDate(value: string | undefined): Date | undefined {
  if (!value?.trim()) return undefined;
  const date = new Date(value.trim());
  const time = date.getTime();
  // Ignore unparseable dates and ones in the future; the contact then gets
  // the import time like any new contact.
  return Number.isFinite(time) && time <= Date.now() ? date : undefined;
}

function cleanTags(tags: (string | undefined)[]): string[] {
  return [
    ...new Set(tags.map((tag) => tag?.trim()).filter((tag): tag is string => !!tag)),
  ];
}

/**
 * Creates or updates contacts from another platform's export, matched by
 * email. A status can only get stricter (subscribed < unsubscribed <
 * bounced < complained): an import never re-subscribes an unsubscribed or
 * suppressed contact, and bounced or complained rows are imported
 * unsubscribed and added to the suppression list. Imports don't fire
 * sequence triggers, like Mailchimp's default for imported contacts.
 */
export async function importContacts({
  teamId,
  contacts: rows,
  tags: tagsForAll = [],
  pending = "skip",
  source,
  userId,
  consentConfirmed,
  consent,
  actor,
}: {
  teamId: string;
  contacts: ImportContactRow[];
  tags?: string[];
  pending?: "skip" | "unsubscribed";
  /** Where the rows came from, e.g. the CSV file name; kept in the audit log. */
  source?: string;
  /** The signed-in user who imported, if any. */
  userId?: string | null;
  /** The importer confirmed these people agreed to marketing email.
   * Required when any row would be imported subscribed. */
  consentConfirmed?: boolean;
  /** Where and with what wording they opted in, if known. */
  consent?: { source?: string; wording?: string };
  /** Who is importing (member, API key), for the consent records. */
  actor: ConsentContext;
}): Promise<ImportContactsResult> {
  const importId = genPublicId("imp");
  const result: ImportContactsResult = {
    importId,
    contacts: [],
    created: 0,
    updated: 0,
    unchanged: 0,
    suppressed: 0,
    skipped: [],
  };
  const skip = (row: { row?: number }, email: string, reason: ImportSkipReason) =>
    result.skipped.push({
      ...(row.row !== undefined && { row: row.row }),
      email,
      reason,
    });

  const prepared = new Map<string, PreparedRow>();
  for (const row of rows) {
    const email = row.email.trim().toLowerCase();
    if (!emailSchema.safeParse(email).success) {
      skip(row, row.email, "invalid_email");
      continue;
    }
    if (prepared.has(email)) {
      skip(row, email, "duplicate");
      continue;
    }
    let interpreted = normalizeImportStatus(row.status);
    if ("skip" in interpreted) {
      if (interpreted.skip === "pending_confirmation" && pending === "unsubscribed") {
        interpreted = { status: "unsubscribed", tag: "pending" };
      } else {
        skip(row, email, interpreted.skip);
        continue;
      }
    }
    prepared.set(email, {
      row: row.row,
      email,
      name: row.name?.trim() || undefined,
      tags: cleanTags([...(row.tags ?? []), ...tagsForAll, interpreted.tag]),
      status: interpreted.status,
      createdAt: signupDate(row.createdAt) ?? signupDate(row.optedInAt),
      optedInAt: signupDate(row.optedInAt),
      customFields:
        row.customFields && Object.keys(row.customFields).length > 0
          ? row.customFields
          : undefined,
    });
  }
  if (
    !consentConfirmed &&
    [...prepared.values()].some((row) => row.status === "subscribed")
  ) {
    throw new ImportError(
      "consent_confirmation_required",
      "Confirm that these people agreed to receive marketing email from you (consentConfirmed: true) to import them as subscribed.",
    );
  }
  const consentFor = (row: PreparedRow, subscribed: boolean): ConsentContext => ({
    ...actor,
    channel: "import",
    importId,
    source: consent?.source ?? null,
    wording: subscribed ? (consent?.wording ?? null) : null,
    consentedAt: subscribed ? (row.optedInAt ?? null) : null,
    importConfirmed: subscribed ? true : null,
  });

  if (prepared.size === 0) {
    await recordContactImport({
      teamId,
      userId,
      createdEmails: [],
      updated: 0,
      skipped: result.skipped.length,
      suppressed: 0,
      source,
      importId,
      consentConfirmed: !!consentConfirmed,
    });
    return result;
  }

  const [team] = await db
    .select({ organizationId: teams.organizationId })
    .from(teams)
    .where(eq(teams.id, teamId))
    .limit(1);
  if (!team) throw new Error("team_not_found");

  const emails = [...prepared.keys()];
  const suppressedReasons = await getActiveSuppressionReasons(teamId, emails);
  const existingRows = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.teamId, teamId), inArray(contacts.email, emails)));
  const existing = new Map(existingRows.map((contact) => [contact.email, contact]));

  // New subscribed contacts count against the plan, so work out how many
  // still fit once instead of per row.
  const { subscribedContactsLimit } = await getOrganizationEntitlements(
    team.organizationId,
  );
  let remainingSlots = Number.POSITIVE_INFINITY;
  if (subscribedContactsLimit !== null) {
    const [{ value }] = await db
      .select({ value: count() })
      .from(contacts)
      .innerJoin(teams, eq(teams.id, contacts.teamId))
      .where(
        and(
          eq(teams.organizationId, team.organizationId),
          eq(contacts.subscribed, true),
        ),
      );
    remainingSlots = Math.max(0, subscribedContactsLimit - Number(value));
  }

  const contactIds = new Map<string, string>();
  const customFieldUpdates: { contactId: string; customFields: CustomFields }[] = [];
  const createdEmails: string[] = [];
  const toInsert: (typeof contacts.$inferInsert)[] = [];
  for (const row of prepared.values()) {
    const subscribed = row.status === "subscribed" && !suppressedReasons.has(row.email);
    const current = existing.get(row.email);
    if (current) {
      contactIds.set(row.email, current.contactId);
      const patch = updatePatch(current, row, subscribed);
      if (!patch) {
        result.unchanged++;
        continue;
      }
      await db.transaction(async (tx) => {
        await tx
          .update(contacts)
          .set({ ...patch, updatedAt: new Date() })
          .where(eq(contacts.id, current.id));
        if (patch.subscribed === false) {
          await recordConsentEvents(tx, [
            {
              teamId,
              contactId: current.id,
              action: "opt_out",
              context: consentFor(row, false),
            },
          ]);
        }
      });
      if (patch.customFields) {
        customFieldUpdates.push({
          contactId: current.id,
          customFields: patch.customFields,
        });
      }
      result.updated++;
      continue;
    }
    if (subscribed) {
      if (remainingSlots <= 0) {
        skip(row, row.email, "plan_limit_reached");
        continue;
      }
      remainingSlots--;
    }
    toInsert.push({
      teamId,
      email: row.email,
      name: row.name,
      tags: row.tags,
      customFields: row.customFields ?? {},
      subscribed,
      unsubscribeToken: generateUniqueId(),
      ...(row.createdAt && { createdAt: row.createdAt }),
    });
  }

  if (toInsert.length > 0) {
    const created = await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(contacts)
        .values(toInsert)
        .onConflictDoNothing({ target: [contacts.teamId, contacts.email] })
        .returning({
          id: contacts.id,
          contactId: contacts.contactId,
          email: contacts.email,
          subscribed: contacts.subscribed,
          customFields: contacts.customFields,
        });
      await recordConsentEvents(
        tx,
        inserted.map((contact) => ({
          teamId,
          contactId: contact.id,
          action: contact.subscribed ? ("opt_in" as const) : ("opt_out" as const),
          context: consentFor(prepared.get(contact.email)!, contact.subscribed),
        })),
      );
      return inserted;
    });
    createdEmails.push(...created.map((contact) => contact.email));
    for (const contact of created) contactIds.set(contact.email, contact.contactId);
    result.created += created.length;
    // Created concurrently by someone else between our read and insert.
    const raced = toInsert
      .map((row) => row.email)
      .filter((email) => !contactIds.has(email));
    result.unchanged += raced.length;
    if (raced.length > 0) {
      const racedRows = await db
        .select({ contactId: contacts.contactId, email: contacts.email })
        .from(contacts)
        .where(and(eq(contacts.teamId, teamId), inArray(contacts.email, raced)));
      for (const contact of racedRows) contactIds.set(contact.email, contact.contactId);
    }
    for (const contact of created) {
      const customFields = contact.customFields as CustomFields;
      if (Object.keys(customFields).length > 0) {
        customFieldUpdates.push({ contactId: contact.id, customFields });
      }
    }
  }
  for (const row of prepared.values()) {
    const contactId = contactIds.get(row.email);
    if (!contactId) continue;
    result.contacts.push({
      ...(row.row !== undefined && { row: row.row }),
      email: row.email,
      contactId,
    });
  }

  for (const row of prepared.values()) {
    if (row.status !== "bounced" && row.status !== "complained") continue;
    await addOrStrengthenSuppression({
      teamId,
      recipientEmail: row.email,
      reason: row.status === "bounced" ? "hard_bounce" : "complaint",
      actorType: "system",
      explanation: `Imported as ${row.status}`,
    });
    result.suppressed++;
  }

  await recordContactImport({
    teamId,
    userId,
    createdEmails,
    updated: result.updated,
    skipped: result.skipped.length,
    suppressed: result.suppressed,
    source,
    importId,
    consentConfirmed: !!consentConfirmed,
  });
  // After the suppressions and the audit entry, so a failure can't skip them.
  await replaceContactCustomFieldValues(teamId, customFieldUpdates);
  captureEvent({
    event: "contacts_imported",
    source: "contacts.import",
    teamId,
    properties: {
      rows: rows.length,
      created: result.created,
      updated: result.updated,
      suppressed: result.suppressed,
      skipped: result.skipped.length,
    },
  });
  return result;
}

/** What an import row changes on an existing contact, or `null` for
 * nothing. Tags and custom fields merge; the name is replaced when given;
 * subscription only ever turns off; an earlier signup date wins. */
function updatePatch(
  current: Contact,
  row: PreparedRow,
  subscribed: boolean,
): Partial<
  Pick<Contact, "name" | "tags" | "customFields" | "subscribed" | "createdAt">
> | null {
  const patch: Partial<
    Pick<Contact, "name" | "tags" | "customFields" | "subscribed" | "createdAt">
  > = {};
  if (row.name && row.name !== current.name) patch.name = row.name;
  const tags = cleanTags([...current.tags, ...row.tags]);
  if (tags.length !== current.tags.length) patch.tags = tags;
  if (row.customFields) {
    const merged = mergeCustomFields(
      current.customFields as CustomFields,
      row.customFields,
    );
    if (merged) patch.customFields = merged;
  }
  if (current.subscribed && !subscribed) patch.subscribed = false;
  if (row.createdAt && (!current.createdAt || row.createdAt < current.createdAt)) {
    patch.createdAt = row.createdAt;
  }
  return Object.keys(patch).length > 0 ? patch : null;
}
