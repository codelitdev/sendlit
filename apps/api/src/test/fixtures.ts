import { createFooterEmailBlock } from "@sendlit/email-blocks/footer";
import { defaultEmail } from "@sendlit/email-editor";
import { eq } from "drizzle-orm";
import * as schema from "../db/schema";
import { type makeTestDb, seedTeamAndContact, type TestDb } from "./db";

/**
 * A renderable marketing email body: a text block carrying subscriber data, a
 * link that click tracking should pick up, and the final managed footer
 * (`renderEmailToHtml` runs first, then Liquid, then link rewriting — see
 * `automation/process-ongoing-sequence.ts#attemptMailSending`).
 */
export function emailContent({
  text = "Hello {{ subscriber.name }}!",
  includeFooter = true,
}: {
  text?: string;
  includeFooter?: boolean;
} = {}) {
  return {
    ...defaultEmail,
    content: [
      { blockType: "text", settings: { content: text } },
      {
        blockType: "link",
        settings: { text: "Click me", url: "https://example.com/offer" },
      },
      ...(includeFooter ? [createFooterEmailBlock()] : []),
    ],
  };
}

/**
 * Inserts a sequence plus its emails (all published unless overridden),
 * wiring `emailsOrder` in the given order.
 */
export async function seedSequence(
  db: Awaited<ReturnType<typeof makeTestDb>>,
  {
    teamId,
    type = "sequence",
    status = "active",
    report,
    outboxId,
    emails,
  }: {
    teamId: string;
    type?: "sequence" | "broadcast";
    status?: string;
    report?: Record<string, unknown>;
    /** Use a specific team-owned ESP for pin-sensitive tests. When
     * omitted, use the seeded team's first ESP. */
    outboxId?: string;
    emails: Array<{
      emailId: string;
      subject?: string;
      delayInMillis?: number;
      published?: boolean;
      actionType?: string;
      actionData?: Record<string, unknown>;
    }>;
  },
) {
  const [outbox] = await db
    .select({ id: schema.espConfigs.id })
    .from(schema.espConfigs)
    .where(eq(schema.espConfigs.teamId, teamId));
  const [sequenceRow] = await db
    .insert(schema.sequences)
    .values({
      teamId,
      type,
      status,
      deliverySourceType: (outboxId ?? outbox?.id) ? "team" : null,
      outboxId: outboxId ?? outbox?.id ?? null,
      // Broadcasts reach ongoing_sequences via `processRule`, which runs
      // `lockBroadcast` and thus guarantees `report.broadcast` exists
      // before any delivery — `markBroadcastSent`'s jsonb_set relies on
      // that. Mirror it here for `type: "broadcast"` fixtures.
      report:
        report ??
        (type === "broadcast"
          ? { broadcast: { lockedAt: Date.now(), sentAt: null } }
          : {}),
      title: "Test sequence",
      emailsOrder: emails.map((e) => e.emailId),
    })
    .returning();

  const emailRows = await db
    .insert(schema.sequenceEmails)
    .values(
      emails.map((e) => ({
        sequenceId: sequenceRow.id,
        emailId: e.emailId,
        subject: e.subject ?? `Subject for ${e.emailId}`,
        content: emailContent(),
        delayInMillis: e.delayInMillis ?? 86400000,
        published: e.published ?? true,
        actionType: e.actionType,
        actionData: e.actionData,
      })),
    )
    .returning();

  return { sequenceRow, emailRows };
}

/** Inserts a contact on a real domain: `example.com` addresses are reserved
 * test addresses, which never reach the ESP. */
export async function seedContact(
  db: Awaited<ReturnType<typeof makeTestDb>>,
  teamId: string,
  values: Partial<typeof schema.contacts.$inferInsert> = {},
) {
  const [row] = await db
    .insert(schema.contacts)
    .values({
      teamId,
      email: `reader-${crypto.randomUUID()}@inbox.sendlit.app`,
      unsubscribeToken: crypto.randomUUID(),
      ...values,
    })
    .returning();
  return row;
}

/** Inserts one ongoing_sequences row (due now unless overridden). */
export async function seedOngoingSequence(
  db: Awaited<ReturnType<typeof makeTestDb>>,
  values: {
    teamId: string;
    sequenceId: string;
    contactId: string;
    nextEmailScheduledTime?: number;
    sentEmailIds?: string[];
    retryCount?: number;
  },
) {
  const [row] = await db
    .insert(schema.ongoingSequences)
    .values({
      nextEmailScheduledTime: Date.now() - 1000,
      ...values,
    })
    .returning();
  return row;
}

/** A consent context for tests that change a contact's subscription
 * without caring how it is recorded. */
export const testConsent: import("../contacts/consent-context").ConsentContext = {
  channel: "api",
  actorType: "system",
};

type FeedbackConnectionInput = Parameters<
  typeof import("../delivery-feedback/feedback-connection-queries").upsertFeedbackConnection
>[0];

/** Seeds a team and connects its default ESP to provider feedback. */
export async function seedFeedbackConnection(
  db: TestDb,
  input: Partial<FeedbackConnectionInput>,
) {
  // Loaded here because it imports `db/client`, which tests mock first.
  const { upsertFeedbackConnection } = await import(
    "../delivery-feedback/feedback-connection-queries"
  );
  const { team, esp } = await seedTeamAndContact(db);
  const connection = await upsertFeedbackConnection({
    teamId: team.id,
    espConfigId: esp.id,
    provider: "postmark",
    ...input,
  });
  return { team, esp, connection };
}
