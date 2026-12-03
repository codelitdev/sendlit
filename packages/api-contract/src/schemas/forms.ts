import { z } from "zod";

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
