import { z } from "zod";
import { consentInputSchema } from "./consent";
import { customFieldsSchema } from "./custom-fields";
import { deliveryOutcome } from "./delivery-events";
import { contactFilterSchema } from "./sequences";

export function parseContactFilterQueryParam(value: string) {
  try {
    return contactFilterSchema.safeParse(JSON.parse(value));
  } catch {
    return { success: false } as const;
  }
}

export const contactSchema = z.object({
  contactId: z.string(),
  email: z.string(),
  name: z.string().nullable().optional(),
  subscribed: z.boolean(),
  customFields: customFieldsSchema,
  tags: z.array(z.string()),
  unsubscribeToken: z.string(),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
});

export const createContactBodySchema = z.object({
  email: z.string().email(),
  name: z.string().optional(),
  subscribed: z
    .boolean()
    .optional()
    .describe(
      "Whether the new contact receives marketing email (default true). Pass false to keep a record of someone who hasn't opted in, such as a customer or app user; nothing is added to their consent history until they opt in. Ignored when the contact already exists.",
    ),
  tags: z.array(z.string()).optional(),
  customFields: customFieldsSchema.optional(),
  consent: consentInputSchema
    .optional()
    .describe(
      "How the person opted in. Recorded in the contact's consent history when this call creates the contact.",
    ),
});

export const updateContactBodySchema = z.object({
  name: z.string().optional(),
  subscribed: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
  customFields: customFieldsSchema.optional(),
  consent: consentInputSchema
    .optional()
    .describe(
      "How the person opted in or out. Recorded in the consent history when `subscribed` changes, or with `subscribed` set to re-record an unchanged choice (for example a fresh opt-in at checkout).",
    ),
});

export const listContactsQuerySchema = z.object({
  q: z.string().optional().describe("Search term matched against email or name"),
  segmentId: z
    .string()
    .optional()
    .describe(
      "Only return contacts matching this saved segment's filter; combines with q using AND",
    ),
  filter: z
    .string()
    .optional()
    .describe(
      "Serialized ContactFilterWithAggregator JSON; combines with q and segmentId using AND",
    ),
  excludeFilter: z
    .string()
    .optional()
    .describe(
      "Serialized ContactFilterWithAggregator JSON; contacts matching it are left out",
    ),
  offset: z.coerce
    .number()
    .int()
    .min(1)
    .optional()
    .describe("Page number, 1-indexed (default: 1)"),
  rowsPerPage: z.coerce
    .number()
    .int()
    .min(1)
    .optional()
    .describe("Contacts per page (default: 10)"),
});

export const contactDeliverySchema = z.object({
  sequenceId: z.string(),
  sequenceTitle: z.string(),
  sequenceType: z.string(),
  emailId: z.string(),
  createdAt: z.string().nullable(),
  /** Public `msg_...` id of the send; null for sends from before the
   * outbound message log. */
  messageId: z.string().nullable(),
  outcome: z
    .enum(deliveryOutcome)
    .nullable()
    .describe(
      "What happened to the send: sent (accepted by the ESP, no report yet), delivered, bounced, complained (marked as spam) or failed. null for sends from before the outbound message log.",
    ),
});

export const importContactRowSchema = z.object({
  /** Validated per row; an invalid address is reported as skipped. */
  email: z.string(),
  name: z.string().optional(),
  tags: z.array(z.string()).optional(),
  status: z
    .string()
    .optional()
    .describe(
      "The source platform's status, e.g. beehiiv's Active/Paused/Inactive/Pending or Mailchimp's subscribed/unsubscribed/cleaned. Empty means subscribed.",
    ),
  createdAt: z
    .string()
    .optional()
    .describe("Original signup date; kept as the contact's createdAt"),
  optedInAt: z
    .string()
    .optional()
    .describe(
      "When the person opted in on the source platform (e.g. Mailchimp's OPTIN_TIME, a subscribed_at column). Kept in the consent history as a claimed time, marked as imported.",
    ),
  customFields: customFieldsSchema.optional(),
  /** Echoed back in `skipped` so callers can point at the CSV line. */
  row: z.number().int().optional(),
});

export const importContactsBodySchema = z.object({
  contacts: z.array(importContactRowSchema).min(1).max(1000),
  tags: z
    .array(z.string().min(1))
    .max(20)
    .optional()
    .describe("Added to every imported contact"),
  pending: z
    .enum(["skip", "unsubscribed"])
    .optional()
    .describe(
      "Contacts who never confirmed (Pending / Needs approval): skip them (default) or import them unsubscribed with the `pending` tag",
    ),
  source: z
    .string()
    .max(200)
    .optional()
    .describe(
      "Where the rows came from, e.g. the CSV file name; kept in the audit log",
    ),
  consentConfirmed: z
    .boolean()
    .optional()
    .describe(
      "Required (true) when any row would be imported subscribed: you confirm that these people agreed to receive marketing email from you. Stored on each imported contact's consent record. Without it the import fails with 400 `consent_confirmation_required`.",
    ),
  consent: consentInputSchema
    .pick({ source: true, wording: true })
    .optional()
    .describe(
      "Where and with what wording the imported people opted in, if known; stored on each imported opt-in",
    ),
});

export const importContactsResultSchema = z.object({
  importId: z
    .string()
    .describe("Identifies this import in the imported contacts' consent history"),
  contacts: z
    .array(
      z.object({
        row: z.number().int().optional(),
        email: z.string().describe("Normalized (trimmed, lowercase) address"),
        contactId: z.string(),
      }),
    )
    .describe(
      "Every row that wasn't skipped, with the contact it created, updated or left unchanged",
    ),
  created: z.number().int(),
  updated: z.number().int(),
  unchanged: z.number().int(),
  /** Imported as bounced/complained and added to the suppression list. */
  suppressed: z.number().int(),
  skipped: z.array(
    z.object({
      row: z.number().int().optional(),
      email: z.string(),
      reason: z.enum([
        "invalid_email",
        "duplicate",
        "pending_confirmation",
        "unknown_status",
        "plan_limit_reached",
      ]),
    }),
  ),
});

export const exportContactsQuerySchema = z.object({
  segmentId: z.string().optional().describe("Only export this saved segment"),
  filter: z
    .string()
    .optional()
    .describe("Serialized ContactFilterWithAggregator JSON; combines with segmentId"),
});

export type ImportContactRow = z.infer<typeof importContactRowSchema>;
export type ImportContactsResult = z.infer<typeof importContactsResultSchema>;

/** Which contacts a bulk delete targets: an explicit list, or every
 * contact matching a search, saved segment and/or filter (combined with AND;
 * an empty `match` means every contact in the team). */
export const contactSelectionObjectSchema = z.object({
  contactIds: z
    .array(z.string().min(1))
    .min(1)
    .max(1000)
    .optional()
    .describe("Contact IDs, up to 1000. Unknown IDs are ignored."),
  match: z
    .object({
      q: z.string().optional().describe("Search term matched against email or name"),
      segmentId: z.string().optional().describe("Only contacts in this saved segment"),
      filter: contactFilterSchema
        .optional()
        .describe("Inline ContactFilterWithAggregator; combines with q and segmentId"),
    })
    .optional()
    .describe(
      "Every contact matching q, segmentId and filter (AND). `{}` selects every contact in the team.",
    ),
});

const exactlyOneSelection = (body: { contactIds?: unknown; match?: unknown }) =>
  Boolean(body.contactIds) !== Boolean(body.match);
const exactlyOneSelectionMessage = {
  message: "Pass exactly one of contactIds or match",
};

export const contactSelectionSchema = contactSelectionObjectSchema.refine(
  exactlyOneSelection,
  exactlyOneSelectionMessage,
);

export const previewContactDeletionResultSchema = z.object({
  count: z.number().int().describe("Contacts that would be deleted right now"),
  unsubscribed: z
    .number()
    .int()
    .describe(
      "How many of them are unsubscribed; their addresses are added to the suppression list",
    ),
});

export const deleteContactsObjectSchema = contactSelectionObjectSchema.extend({
  expectedCount: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      "The count from the preview. Required with match: if the live count differs, nothing is deleted and the response is 409 count_changed.",
    ),
});

export const deleteContactsBodySchema = deleteContactsObjectSchema
  .refine(exactlyOneSelection, exactlyOneSelectionMessage)
  .refine((body) => !body.match || body.expectedCount !== undefined, {
    message: "expectedCount is required with match",
    path: ["expectedCount"],
  });

export const contactDeletionSchema = z.object({
  deletionId: z
    .string()
    .nullable()
    .describe("Background job id for large deletions; null when it ran inline"),
  status: z.enum(["queued", "running", "completed", "failed"]),
  count: z.number().int().describe("Contacts selected for deletion"),
  deleted: z.number().int().describe("Contacts deleted so far"),
  suppressed: z
    .number()
    .int()
    .describe("Unsubscribed addresses newly added to the suppression list"),
});

export type ContactSelection = z.infer<typeof contactSelectionSchema>;
export type DeleteContactsBody = z.infer<typeof deleteContactsBodySchema>;
export type ContactDeletion = z.infer<typeof contactDeletionSchema>;
