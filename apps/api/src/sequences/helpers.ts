import { createFooterEmailBlock } from "@sendlit/email-blocks/footer";
import { defaultEmail, type Email, type EmailBlock } from "@sendlit/email-editor";
import { and, eq, gt, sql } from "drizzle-orm";
import { EventType } from "../config/constants";
import { responses } from "../config/strings";
import { db } from "../db/client";
import { rules, sequences } from "../db/schema";
import {
  TemplateValidationError,
  validateTemplateContent,
} from "../templates/validation";

/** Marketing starting content with the required managed footer. */
export const defaultEmailContent: Email = {
  ...defaultEmail,
  content: [
    {
      blockType: "text",
      settings: {
        content: "# Your Company Name\n\nThis is some paragraph text.",
        alignment: "left",
        fontSize: "24px",
      },
    },
    createFooterEmailBlock(),
  ],
};

export function verifyMandatoryTags(emailContent: EmailBlock[]) {
  try {
    validateTemplateContent(
      { ...defaultEmailContent, content: emailContent },
      "marketing",
    );
  } catch (error) {
    if (!(error instanceof TemplateValidationError)) throw error;
    throw new Error(responses.mandatory_tags_missing);
  }
}

type Executor = Pick<typeof db, "insert" | "delete">;

export async function addRule(
  {
    teamId,
    sequenceId,
    triggerType,
    triggerData,
    triggerFilter,
    eventDateInMillis,
  }: {
    teamId: string;
    /** Internal `sequences.id` — `rules.sequenceId` is a uuid FK. */
    sequenceId: string;
    triggerType: string;
    triggerData?: string | null;
    triggerFilter?: unknown;
    eventDateInMillis?: number | null;
  },
  executor: Executor = db,
) {
  await executor.insert(rules).values({
    teamId,
    event: triggerType,
    sequenceId,
    eventDateInMillis: eventDateInMillis ?? null,
    eventData: triggerData ?? null,
    eventFilter: triggerFilter ?? null,
  });
}

/** Epoch millis on the database clock, which the API and the scheduler share. */
export const databaseNow = sql`(extract(epoch from clock_timestamp()) * 1000)`;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Moves a scheduled broadcast's rule to a new send time, in the transaction
 * that saves the time on its email. Throws `mail_already_sent` once the
 * scheduled time has passed, because the scheduler may already be enrolling
 * recipients (see `claimDueRule`). A draft or paused broadcast has no rule;
 * starting it makes one.
 */
export async function rescheduleBroadcast(
  tx: Tx,
  {
    sequenceId,
    savedSendAt,
    sendAt,
  }: {
    /** Internal `sequences.id`. */
    sequenceId: string;
    savedSendAt: number;
    sendAt: number;
  },
) {
  const [current] = await tx
    .select({ status: sequences.status })
    .from(sequences)
    .where(eq(sequences.id, sequenceId))
    .for("update");
  if (!current || ["draft", "paused"].includes(current.status)) return;
  const [rule] = await tx
    .select({ id: rules.id, sendAt: rules.eventDateInMillis })
    .from(rules)
    .where(
      and(eq(rules.sequenceId, sequenceId), eq(rules.event, EventType.DATE_OCCURRED)),
    )
    .for("update");
  if (sendAt === (rule ? rule.sendAt : savedSendAt)) return;
  const [moved] = rule
    ? await tx
        .update(rules)
        .set({ eventDateInMillis: sendAt, updatedAt: new Date() })
        .where(and(eq(rules.id, rule.id), gt(rules.eventDateInMillis, databaseNow)))
        .returning({ id: rules.id })
    : [];
  if (!moved) throw new Error(responses.mail_already_sent);
}

export async function removeRule(
  {
    teamId,
    sequenceId,
  }: {
    teamId: string;
    /** Internal `sequences.id`. */
    sequenceId: string;
  },
  executor: Executor = db,
) {
  await executor
    .delete(rules)
    .where(and(eq(rules.teamId, teamId), eq(rules.sequenceId, sequenceId)));
}
