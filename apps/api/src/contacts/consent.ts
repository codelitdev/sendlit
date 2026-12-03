import type { ConsentAction, ConsentEvent } from "@sendlit/api-contract";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "../db/client";
import { contactConsentEvents } from "../db/schema";
import type { ConsentContext } from "./consent-context";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = Pick<typeof db, "insert" | "select">;

const MAX_TEXT = { wording: 2_000, userAgent: 512, ip: 64, source: 64, actor: 200 };

const clip = (value: string | null | undefined, max: number) =>
  value ? value.trim().slice(0, max) || null : null;

/** Appends consent events inside the caller's transaction. */
export async function recordConsentEvents(
  tx: Tx | Executor,
  events: {
    teamId: string;
    contactId: string;
    action: ConsentAction;
    context: ConsentContext;
  }[],
): Promise<void> {
  if (events.length === 0) return;
  await tx.insert(contactConsentEvents).values(
    events.map(({ teamId, contactId, action, context }) => ({
      teamId,
      contactId,
      action,
      channel: context.channel,
      source: clip(context.source, MAX_TEXT.source),
      wording: clip(context.wording, MAX_TEXT.wording),
      consentedAt: context.consentedAt ?? null,
      actorType: context.actorType,
      actorUserId:
        context.actorType === "member" ? (context.actorUserId ?? null) : null,
      apiKeyId: context.apiKeyId ?? null,
      externalActorId: clip(context.externalActorId, MAX_TEXT.actor),
      ipAddress: clip(context.ipAddress, MAX_TEXT.ip),
      userAgent: clip(context.userAgent, MAX_TEXT.userAgent),
      formId: context.formId ?? null,
      doubleOptIn: context.doubleOptIn ?? null,
      importId: context.importId ?? null,
      importConfirmed: context.importConfirmed ?? null,
    })),
  );
}

type ConsentRow = typeof contactConsentEvents.$inferSelect;

export function toPublicConsentEvent(row: ConsentRow): ConsentEvent {
  return {
    consentEventId: row.consentEventId,
    action: row.action as ConsentEvent["action"],
    channel: row.channel as ConsentEvent["channel"],
    source: row.source,
    wording: row.wording,
    recordedAt: row.recordedAt.toISOString(),
    consentedAt: row.consentedAt?.toISOString() ?? null,
    actorType: row.actorType as ConsentEvent["actorType"],
    actorUserId: row.actorUserId,
    apiKeyId: row.apiKeyId,
    externalActorId: row.externalActorId,
    ipAddress: row.ipAddress,
    userAgent: row.userAgent,
    formId: row.formId,
    doubleOptIn: row.doubleOptIn,
    importId: row.importId,
    importConfirmed: row.importConfirmed,
  };
}

/** A contact's consent history, newest first. `contactId` is the contact's
 * internal id; `teamId` keeps one team from reading another's history. */
export async function listConsentEvents(
  teamId: string,
  contactId: string,
): Promise<ConsentEvent[]> {
  const rows = await db
    .select()
    .from(contactConsentEvents)
    .where(
      and(
        eq(contactConsentEvents.teamId, teamId),
        eq(contactConsentEvents.contactId, contactId),
      ),
    )
    .orderBy(desc(contactConsentEvents.recordedAt), desc(contactConsentEvents.id));
  return rows.map(toPublicConsentEvent);
}

/** The latest opt-in of each contact (internal ids), for the CSV export. */
export async function latestOptIns(
  teamId: string,
  contactIds: string[],
): Promise<Map<string, ConsentRow>> {
  const latest = new Map<string, ConsentRow>();
  if (contactIds.length === 0) return latest;
  const rows = await db
    .selectDistinctOn([contactConsentEvents.contactId])
    .from(contactConsentEvents)
    .where(
      and(
        eq(contactConsentEvents.teamId, teamId),
        inArray(contactConsentEvents.contactId, contactIds),
        eq(contactConsentEvents.action, "opt_in"),
      ),
    )
    .orderBy(
      contactConsentEvents.contactId,
      desc(contactConsentEvents.recordedAt),
      desc(contactConsentEvents.id),
    );
  for (const row of rows) latest.set(row.contactId, row);
  return latest;
}
