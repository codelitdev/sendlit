import { z } from "zod";

/** Hosted paid plans, cheapest first. Limits live in the API's plan
 * policies; prices live in the billing catalog. */
export const paidPlans = ["starter", "pro", "business"] as const;
export type PaidPlan = (typeof paidPlans)[number];
export const billingPlans = ["oss", "free", ...paidPlans] as const;
export type BillingPlan = (typeof billingPlans)[number];
export const billingCatalogKeys = paidPlans.flatMap(
  (plan) => [`${plan}_month`, `${plan}_year`] as const,
);
export type BillingCatalogKey = `${PaidPlan}_${"month" | "year"}`;

export const billingPlanSchema = z.enum(billingPlans);
export const paidPlanSchema = z.enum(paidPlans);
export const billingIntervalSchema = z.enum(["month", "year"]);
export const paymentStatusSchema = z.enum([
  "free",
  "checkout_pending",
  "trialing",
  "active",
  "past_due",
  "cancel_at_period_end",
  "cancelled",
  "expired",
]);

export const billingOfferSchema = z.object({
  catalogKey: z.enum(billingCatalogKeys as [BillingCatalogKey, ...BillingCatalogKey[]]),
  plan: paidPlanSchema,
  interval: billingIntervalSchema,
  currency: z.string().regex(/^[A-Z]{3}$/),
  amountMinor: z.number().int().positive(),
  trialDays: z.number().int().nonnegative(),
});

/** What each paid plan includes, from the API's plan policies, so clients
 * never hard-code limits. */
export const billingPlanFeaturesSchema = z.object({
  plan: paidPlanSchema,
  teamsLimit: z.number().int().positive().nullable(),
  monthlySendsLimit: z.number().int().positive().nullable(),
  marketingBranding: z.boolean(),
  sharedOrganizationMailbox: z.boolean(),
  provisioning: z.boolean(),
  organizationApiKeys: z.boolean(),
});

export const billingCatalogSchema = z.object({
  catalogRevision: z.number().int().positive().nullable(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable(),
  offers: z.array(billingOfferSchema),
  plans: z.array(billingPlanFeaturesSchema).optional(),
  checkoutAvailable: z.boolean(),
});

export const organizationPlanUsageSchema = z.object({
  plan: billingPlanSchema,
  paymentStatus: paymentStatusSchema,
  teams: z.number().int().nonnegative(),
  subscribedContacts: z.number().int().nonnegative(),
  monthlySends: z.number().int().nonnegative(),
  monthlySendsReserved: z.number().int().nonnegative(),
  bucketStartsAt: z.string(),
  bucketEndsAt: z.string(),
  teamsLimit: z.number().int().positive().nullable(),
  subscribedContactsLimit: z.number().int().positive().nullable(),
  monthlySendsLimit: z.number().int().positive().nullable(),
});

export const billingPlanChangeSummarySchema = z.object({
  changeId: z.string(),
  targetPlan: paidPlanSchema,
  targetInterval: billingIntervalSchema,
  effectiveAt: z.enum(["immediately", "next_billing_date"]),
});

/** The organization's latest plan change, when it failed because its
 * payment did not go through (the provider kept the current plan). */
export const billingFailedPlanChangeSchema = z.object({
  changeId: z.string(),
  targetPlan: paidPlanSchema,
  targetInterval: billingIntervalSchema,
  failedAt: z.string(),
});

export const organizationBillingSchema = z.object({
  plan: billingPlanSchema,
  billingInterval: billingIntervalSchema.nullable(),
  paymentStatus: paymentStatusSchema,
  trialEndsAt: z.string().nullable(),
  currentPeriodEndsAt: z.string().nullable(),
  /** When paid access ends if the subscription is not renewed. With
   * `cancelAtPeriodEnd`, this is the "access until" date. */
  paidThroughAt: z.string().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  graceEndsAt: z.string().nullable(),
  canManageBilling: z.boolean(),
  entitlements: z.object({
    teamsLimit: z.number().int().positive().nullable(),
    subscribedContactsLimit: z.number().int().positive().nullable(),
    monthlySendsLimit: z.number().int().positive().nullable(),
    sharedOrganizationMailbox: z.boolean(),
    provisioning: z.boolean(),
    organizationApiKeys: z.boolean(),
    marketingBranding: z.boolean(),
  }),
  usage: organizationPlanUsageSchema,
  pendingPlanChange: billingPlanChangeSummarySchema.nullable(),
  failedPlanChange: billingFailedPlanChangeSchema.nullable(),
});

export const billingCheckoutBodySchema = z.object({
  plan: paidPlanSchema,
  interval: billingIntervalSchema,
  catalogRevision: z.number().int().positive(),
});

export const billingCheckoutResponseSchema = z.object({
  checkoutUrl: z.string().url(),
  expiresAt: z.string(),
});

export const billingPortalResponseSchema = z.object({
  portalUrl: z.string().url(),
});

export const billingActionSchema = z.enum([
  "organization_checkout",
  "checkout",
  "portal",
  "plan_change",
  "cancellation",
  "organization_close",
  "pending_hide",
]);

export const billingActionTokenBodySchema = z.object({
  action: billingActionSchema,
  target: z.string().trim().min(1).max(300),
});

export const billingActionTokenResponseSchema = z.object({
  token: z.string().min(32),
  expiresAt: z.string().datetime(),
});

export const billingCancellationResponseSchema = z.object({
  accepted: z.literal(true),
  subscriptionId: z.string(),
});

/** Discount codes for the new plan. Leave out to keep the payment
 * provider's own rules for carrying discounts over; a list replaces the
 * subscription's discounts, and an empty list removes them. */
const discountCodesSchema = z
  .array(z.string().trim().min(1).max(64).regex(/^\S+$/))
  .max(20);

export const billingPlanChangePreviewBodySchema = billingCheckoutBodySchema.extend({
  discountCodes: discountCodesSchema.optional(),
});

export const billingDiscountSchema = z.object({
  code: z.string(),
  type: z.enum(["percentage", "flat"]),
  /** Basis points for `percentage` (1000 = 10%), minor currency units for `flat`. */
  amount: z.number(),
  /** Billing cycles left, or null when it does not run out. */
  cyclesRemaining: z.number().int().nullable(),
});

/** What a plan change costs, priced by the payment provider. */
export const billingPlanChangeQuoteSchema = z.object({
  currency: z.string(),
  /** Charged when the change is made, tax included. */
  amountDueNowMinor: z.number().int().nonnegative(),
  taxDueNowMinor: z.number().int().nullable(),
  /** The new plan's price each period after discounts, before tax. */
  recurringAmountMinor: z.number().int().nullable(),
  nextBillingAt: z.string().nullable(),
  currentDiscounts: z.array(billingDiscountSchema),
  newDiscounts: z.array(billingDiscountSchema),
  /** True when the change drops one of the subscription's current discounts. */
  discountsRemoved: z.boolean(),
});

export const billingPlanChangePreviewResponseSchema =
  billingPlanChangeQuoteSchema.extend({
    targetPlan: paidPlanSchema,
    targetInterval: billingIntervalSchema,
    effectiveAt: z.enum(["immediately", "next_billing_date"]),
  });

export const billingPlanChangeBodySchema = billingPlanChangePreviewBodySchema.extend({
  idempotencyKey: z.string().trim().min(1).max(256).optional(),
  /** The `amountDueNowMinor` the payer was shown. If the price changed since,
   * the request fails with 409 `billing_plan_change_quote_changed` and the new
   * quote. */
  expectedAmountDueMinor: z.number().int().nonnegative().optional(),
});

export const billingPlanChangeResponseSchema = z.object({
  changeId: z.string(),
  status: z.enum(["pending", "succeeded", "failed", "conflicted"]),
  targetPlan: paidPlanSchema,
  targetInterval: billingIntervalSchema,
  effectiveAt: z.enum(["immediately", "next_billing_date"]),
  paymentUrl: z.string().url().nullable(),
  completedAt: z.string().nullable(),
  /** Why a `failed` change failed: its payment didn't go through, it was
   * cancelled, or the payment provider refused it. */
  failureReason: z.enum(["payment_failed", "cancelled", "rejected"]).nullable(),
});

export const organizationCheckoutBodySchema = billingCheckoutBodySchema.extend({
  organizationName: z.string().trim().min(1).max(120),
  teamName: z.string().trim().min(1).max(120),
});

export const organizationCheckoutResponseSchema = billingCheckoutResponseSchema.extend({
  organizationId: z.string(),
});

export const sendingDomainSchema = z.object({
  domainId: z.string(),
  domain: z.string(),
  status: z.enum(["pending", "verified", "revoked", "failed"]),
  verifiedAt: z.string().nullable(),
  lastCheckedAt: z.string().nullable(),
  nextCheckAt: z.string().nullable(),
  challengeToken: z.string().nullable(),
  challengeRecordName: z.string().nullable(),
  challengeRecordValue: z.string().nullable(),
});

export const createSendingDomainBodySchema = z.object({
  domain: z.string().trim().min(1).max(253),
});

export type BillingCatalog = z.infer<typeof billingCatalogSchema>;
export type OrganizationBilling = z.infer<typeof organizationBillingSchema>;
export type BillingAction = z.infer<typeof billingActionSchema>;
export type OrganizationCancellationResult = z.infer<
  typeof billingCancellationResponseSchema
>;
export type OrganizationPlanChangeQuote = z.infer<
  typeof billingPlanChangePreviewResponseSchema
>;
export type OrganizationPlanChange = z.infer<typeof billingPlanChangeResponseSchema>;
export type SendingDomain = z.infer<typeof sendingDomainSchema>;
