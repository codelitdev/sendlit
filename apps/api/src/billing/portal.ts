import type { BillingActionGrant } from "@codelitdev/billing/workflows";
import { eq } from "drizzle-orm";
import { db } from "../db/client";
import { organizations } from "../db/schema";
import { assertCloud, payerFor } from "./cancellation";
import { BillingCheckoutError, mapCheckoutWorkflowError } from "./checkout";
import { getBillingEngine } from "./engine";

export async function createOrganizationPortal(input: {
  organizationId: string;
  userId: string;
  grant: BillingActionGrant;
}) {
  assertCloud();
  const [organization] = await db
    .select({ publicId: organizations.organizationId })
    .from(organizations)
    .where(eq(organizations.id, input.organizationId))
    .limit(1);
  if (!organization)
    throw new BillingCheckoutError("billing_provider_unavailable", 503);
  const payer = await payerFor(input.userId);
  const webClient = process.env.WEB_CLIENT;
  if (!webClient) throw new BillingCheckoutError("billing_provider_unavailable", 503);
  const billing = getBillingEngine();
  // Check before startPortal so the single-use grant is not spent when there
  // is no paid subscription to manage.
  const commercial = await billing.commercialState(input.organizationId);
  if (!commercial.activePaidPlan) {
    throw new BillingCheckoutError("payment_required", 402);
  }
  try {
    const session = await billing.startPortal({
      grant: input.grant,
      entity: { kind: "organization", id: input.organizationId },
      payer,
      returnUrl: `${new URL(webClient).origin}/organizations?tab=plan&organization=${encodeURIComponent(organization.publicId)}`,
    });
    return { portalUrl: session.portalUrl };
  } catch (error) {
    throw mapCheckoutWorkflowError(error);
  }
}
