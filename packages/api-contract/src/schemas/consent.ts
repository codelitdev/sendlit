import { z } from "zod";

/**
 * Consent records: an append-only history of how and when each contact
 * opted in to (or out of) marketing email, kept as proof of consent (GDPR
 * Art. 7(1)). `contacts.subscribed` stays the current state; every change
 * to it adds one event in the same transaction.
 */

export const consentActions = ["opt_in", "opt_out", "suppressed"] as const;
export type ConsentAction = (typeof consentActions)[number];

/** How the change reached SendLit. Set by SendLit, never by the caller. */
export const consentChannels = [
  /** A signup form: the hosted page, an embedded form, or `forms.submit`. */
  "form",
  /** A contact import (CSV in the dashboard, or `contacts.import`). */
  "import",
  /** The REST API with an API key or OAuth token. */
  "api",
  /** An MCP tool. */
  "mcp",
  /** A team member in the SendLit dashboard. */
  "dashboard",
  /** The unsubscribe link in an email. */
  "unsubscribe_link",
  /** A mailbox provider's one-click unsubscribe (RFC 8058 List-Unsubscribe). */
  "list_unsubscribe",
  /** A suppression: hard bounce, spam complaint, provider or manual. */
  "suppression",
  /** The contact existed before SendLit kept consent records. */
  "pre_tracking",
] as const;
export type ConsentChannel = (typeof consentChannels)[number];

export const consentActorTypes = ["contact", "member", "api_key", "system"] as const;
export type ConsentActorType = (typeof consentActorTypes)[number];

const consentSource = z
  .string()
  .trim()
  .regex(
    /^[a-z0-9][a-z0-9_.:-]{0,63}$/,
    "Lowercase letters, digits and _ . : - (up to 64 characters)",
  );

/** Consent details a client app passes along with a change, e.g. CourseLit
 * passing `{ source: "checkout", wording: "Send me product news" }`. */
export const consentInputSchema = z.object({
  source: consentSource
    .optional()
    .describe(
      "Your own name for where consent was collected, e.g. `storefront_signup`, `checkout`, `admin_import`. Lowercase letters, digits and _ . : -.",
    ),
  wording: z
    .string()
    .trim()
    .min(1)
    .max(2_000)
    .optional()
    .describe("The exact text the person agreed to, e.g. the checkbox label"),
  consentedAt: z
    .string()
    .datetime({ offset: true })
    .refine((value) => Date.parse(value) <= Date.now() + 5 * 60_000, {
      message: "Can't be in the future",
    })
    .optional()
    .describe(
      "When the person gave consent, if earlier than this call (ISO 8601). Kept as a claimed time next to the time SendLit recorded it.",
    ),
  actor: z
    .enum(["contact", "app"])
    .optional()
    .describe(
      "Who made the change: `contact` when the person did it themself (ticked the box, clicked unsubscribe in your app), `app` when your app or its admin did (default).",
    ),
  externalActorId: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe("Your own id for whoever made the change, e.g. your admin's user id"),
  ipAddress: z
    .string()
    .trim()
    .ip()
    .optional()
    .describe("IP address of the person giving consent, if your app saw it"),
  userAgent: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .optional()
    .describe("Browser user agent of the person giving consent"),
});

export type ConsentInput = z.infer<typeof consentInputSchema>;

export const consentEventSchema = z.object({
  consentEventId: z.string(),
  action: z
    .enum(consentActions)
    .describe(
      "`opt_in`, `opt_out`, or `suppressed` (mail stopped by a bounce or suppression without the person opting out)",
    ),
  channel: z.enum(consentChannels).describe("How the change reached SendLit"),
  source: z
    .string()
    .nullable()
    .describe(
      "Where consent was collected, as the client app named it, or the suppression reason for `suppression` events",
    ),
  wording: z.string().nullable().describe("The exact text the person agreed to"),
  recordedAt: z.string().describe("When SendLit recorded the change"),
  consentedAt: z
    .string()
    .nullable()
    .describe(
      "When the change happened according to the caller or the imported file, if earlier than recordedAt. A claim, not verified by SendLit.",
    ),
  actorType: z
    .enum(consentActorTypes)
    .describe(
      "`contact` (the person themself), `member` (a team member), `api_key` (an app using an API key) or `system`",
    ),
  actorUserId: z.string().nullable().describe("The team member, for `member`"),
  apiKeyId: z.string().nullable().describe("The API key the change came through"),
  externalActorId: z
    .string()
    .nullable()
    .describe("The client app's own id for whoever made the change"),
  ipAddress: z.string().nullable(),
  userAgent: z.string().nullable(),
  formId: z.string().nullable().describe("The signup form, for `form` events"),
  doubleOptIn: z
    .boolean()
    .nullable()
    .describe("For `form` opt-ins: whether the person confirmed by email"),
  importId: z.string().nullable().describe("The import, for `import` events"),
  importConfirmed: z
    .boolean()
    .nullable()
    .describe(
      "For `import` opt-ins: the importer confirmed these people agreed to receive marketing email",
    ),
});

export type ConsentEvent = z.infer<typeof consentEventSchema>;

export const consentHistorySchema = z.object({
  items: z.array(consentEventSchema).describe("Newest first"),
});
