import { z } from "zod";
import { consentInputSchema } from "./consent";

/** A public signup form. `url` is its hosted page; embedded HTML forms post
 * to the same URL. */
export const signupFormSchema = z.object({
  formId: z.string(),
  name: z.string(),
  tags: z.array(z.string()),
  doubleOptIn: z.boolean(),
  redirectUrl: z.string().nullable(),
  url: z.string(),
  sendingIssue: z
    .string()
    .nullable()
    .describe(
      "Why this double opt-in form can't email confirmation links right now (e.g. the team has no sending mailbox); null when it can. Submissions fail until it's fixed.",
    ),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type SignupForm = z.infer<typeof signupFormSchema>;

/** Double opt-in was requested but the team can't send the confirmation
 * email; `message` says what to fix. */
export const signupFormSenderErrorSchema = z.object({
  error: z.literal("confirmation_sender_unavailable"),
  message: z.string(),
});

export const createSignupFormBodySchema = z.object({
  name: z.string().trim().min(1).max(200),
  tags: z
    .array(z.string().min(1))
    .max(20)
    .optional()
    .describe("Added to everyone who subscribes through the form"),
  doubleOptIn: z
    .boolean()
    .optional()
    .describe(
      "Send a confirmation email and subscribe only once it's clicked (default true)",
    ),
  redirectUrl: z
    .string()
    .url()
    .refine((value) => /^https?:\/\//i.test(value), "Must be an http(s) URL")
    .nullable()
    .optional()
    .describe("Where to send people after they submit the hosted or embedded form"),
});

export const updateSignupFormBodySchema = createSignupFormBodySchema.partial();

export type SignupFormInput = z.infer<typeof createSignupFormBodySchema>;

/** Placeholders the caller's confirmation link and email may contain. */
export const SIGNUP_CONFIRMATION_TOKEN_PLACEHOLDER = "{{token}}";
export const SIGNUP_CONFIRMATION_URL_PLACEHOLDER = "{{confirmUrl}}";

const containsConfirmUrl = (value: string) =>
  value.includes(SIGNUP_CONFIRMATION_URL_PLACEHOLDER);

/** How a double opt-in confirmation reaches the person when the team's own
 * server renders it, for example in the language of its own site. */
export const signupConfirmationOptionsSchema = z.object({
  url: z
    .string()
    .url()
    .max(2_000)
    .refine((value) => /^https?:\/\//i.test(value), "Must be an http(s) URL")
    .refine(
      (value) => value.includes(SIGNUP_CONFIRMATION_TOKEN_PLACEHOLDER),
      "Must contain {{token}}",
    )
    .optional()
    .describe(
      "Where the emailed link points instead of SendLit's confirmation page. `{{token}}` is replaced with the confirmation token; the page there confirms it with POST /forms/{formId}/confirmations.",
    ),
  email: z
    .object({
      subject: z.string().trim().min(1).max(200),
      html: z
        .string()
        .min(1)
        .max(100_000)
        .refine(containsConfirmUrl, "Must contain {{confirmUrl}}"),
      text: z
        .string()
        .min(1)
        .max(50_000)
        .refine(containsConfirmUrl, "Must contain {{confirmUrl}}"),
    })
    .optional()
    .describe(
      "The confirmation email to send instead of SendLit's own. `{{confirmUrl}}` is replaced with the confirmation link in both bodies.",
    ),
});

export type SignupConfirmationOptions = z.infer<typeof signupConfirmationOptionsSchema>;

/** A signup submitted by the team's own server (for example a platform
 * collecting emails on its own pages) instead of the hosted form. */
export const submitSignupFormBodySchema = z.object({
  email: z.string().trim().min(1).max(254),
  name: z.string().trim().max(200).optional(),
  clientIp: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe(
      "IP address of the person signing up. Per-IP rate limits apply to it; without it they apply to the calling server.",
    ),
  confirmation: signupConfirmationOptionsSchema
    .optional()
    .describe("Double opt-in only: your own confirmation link and email"),
  consent: consentInputSchema
    .pick({ source: true, wording: true, userAgent: true })
    .optional()
    .describe(
      "Recorded in the person's consent history: your name for the signup place, the exact text they agreed to, and their browser user agent. `clientIp` is recorded as their IP address.",
    ),
});

export const signupFormSubmissionSchema = z.object({
  status: z
    .enum(["confirmation_sent", "subscribed"])
    .describe(
      "`confirmation_sent` for double opt-in forms, `subscribed` for single opt-in. The same for every address, accepted or quietly dropped.",
    ),
});

export type SubmitSignupFormInput = z.infer<typeof submitSignupFormBodySchema>;
export type SignupFormSubmission = z.infer<typeof signupFormSubmissionSchema>;

/** A confirmation link opened on the team's own page. */
export const confirmSignupBodySchema = z.object({
  token: z.string().trim().min(1).max(200),
  clientIp: z
    .string()
    .trim()
    .ip()
    .optional()
    .describe("IP address of the person confirming; kept in their consent history"),
  userAgent: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .optional()
    .describe(
      "Browser user agent of the person confirming; kept in their consent history",
    ),
});

export const signupConfirmationSchema = z.object({
  status: z
    .literal("confirmed")
    .describe("The person is subscribed. Confirming again is harmless."),
});

export type ConfirmSignupInput = z.infer<typeof confirmSignupBodySchema>;
export type SignupConfirmation = z.infer<typeof signupConfirmationSchema>;
