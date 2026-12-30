import { and, eq, inArray, isNull, lt, min, or } from "drizzle-orm";
import { db } from "../db/client";
import {
  billingCatalogRevisions,
  billingCheckoutAttempts,
  billingProviderCustomers,
  billingSubscriptions,
  billingWebhookEvents,
} from "../db/schema";
import { captureError, captureEvent } from "../observability";
import { operatorRecipients } from "../operations/alerts";
import { sendPlatformMail } from "../operations/platform-mail";
import logger from "../services/log";
import { recordBillingMetric } from "./metrics";

export type BillingAlertCode =
  | "webhook_quarantined"
  | "webhook_inbox_lag"
  | "webhook_signature_spike"
  | "checkout_creating_stuck"
  | "customer_creating_stuck"
  | "subscription_unreconciled"
  | "catalog_invalid"
  | "hourly_job_missed";

export type BillingAlert = {
  code: BillingAlertCode;
  message: string;
  details: Record<string, string | number | null>;
};

const PAGE_COOLDOWN_MS = 30 * 60 * 1000;
const INBOX_LAG_MS = 5 * 60 * 1000;
const STUCK_CREATING_MS = 15 * 60 * 1000;
const UNRECONCILED_MS = 6 * 60 * 60 * 1000;
const HOURLY_MISS_MS = 2 * 60 * 60 * 1000;
const SIGNATURE_WINDOW_MS = 5 * 60 * 1000;
const SIGNATURE_SPIKE = 10;

const lastPagedAt = new Map<string, number>();
const signatureFailures: number[] = [];
let lastHourlySuccessAt = Date.now();

export function resetBillingAlertsForTests(): void {
  lastPagedAt.clear();
  signatureFailures.length = 0;
  lastHourlySuccessAt = Date.now();
}

export function recordBillingHourlySuccess(now = new Date()): void {
  lastHourlySuccessAt = now.getTime();
}

export function recordWebhookSignatureFailure(now = new Date()): number {
  signatureFailures.push(now.getTime());
  const cutoff = now.getTime() - SIGNATURE_WINDOW_MS;
  while (signatureFailures[0] !== undefined && signatureFailures[0] < cutoff) {
    signatureFailures.shift();
  }
  return signatureFailures.length;
}

export async function pageBillingAlert(
  alert: BillingAlert,
  now = new Date(),
): Promise<void> {
  const last = lastPagedAt.get(alert.code) ?? 0;
  if (now.getTime() - last < PAGE_COOLDOWN_MS && alert.code !== "webhook_quarantined") {
    return;
  }
  lastPagedAt.set(alert.code, now.getTime());
  logger.error({ billing_alert: alert.code, ...alert.details }, alert.message);
  recordBillingMetric("billing.page", { code: alert.code, ...alert.details });
  captureEvent({
    event: "billing.page",
    source: "billing.slo",
    properties: { alert_code: alert.code, ...alert.details },
  });
  captureError({
    error: new Error(alert.message),
    source: "billing.slo",
    severity: "critical",
    context: { alert_code: alert.code, error_code: alert.code },
  });
  await sendPlatformMail(
    operatorRecipients("BILLING_ALERT_EMAIL"),
    `[SendLit billing] ${alert.code}`,
    `${alert.message}\n${JSON.stringify(alert.details)}`,
  );
}

export async function collectBillingSloAlerts(
  now = new Date(),
): Promise<BillingAlert[]> {
  const alerts: BillingAlert[] = [];
  const [oldestPending] = await db
    .select({ receivedAt: min(billingWebhookEvents.receivedAt) })
    .from(billingWebhookEvents)
    .where(inArray(billingWebhookEvents.status, ["pending", "failed", "processing"]));
  if (oldestPending?.receivedAt) {
    const ageMs = now.getTime() - oldestPending.receivedAt.getTime();
    if (ageMs >= INBOX_LAG_MS) {
      alerts.push({
        code: "webhook_inbox_lag",
        message: "Billing webhook inbox has a pending event older than five minutes.",
        details: { age_ms: ageMs },
      });
    }
  }

  const quarantinedCount = await db.$count(
    billingWebhookEvents,
    eq(billingWebhookEvents.status, "quarantined"),
  );
  if (quarantinedCount > 0) {
    alerts.push({
      code: "webhook_quarantined",
      message: "A billing webhook event is quarantined and needs operator review.",
      details: { count: quarantinedCount },
    });
  }

  const cutoff = now.getTime() - SIGNATURE_WINDOW_MS;
  const spike = signatureFailures.filter((stamp) => stamp >= cutoff).length;
  if (spike >= SIGNATURE_SPIKE) {
    alerts.push({
      code: "webhook_signature_spike",
      message: "Billing webhook signature failures are spiking.",
      details: { count: spike },
    });
  }

  const stuckSince = new Date(now.getTime() - STUCK_CREATING_MS);
  const stuckCheckouts = await db.$count(
    billingCheckoutAttempts,
    and(
      eq(billingCheckoutAttempts.status, "creating"),
      lt(billingCheckoutAttempts.updatedAt, stuckSince),
    ),
  );
  if (stuckCheckouts > 0) {
    alerts.push({
      code: "checkout_creating_stuck",
      message: "A billing checkout attempt has been creating for more than 15 minutes.",
      details: { count: stuckCheckouts },
    });
  }
  const stuckCustomers = await db.$count(
    billingProviderCustomers,
    and(
      eq(billingProviderCustomers.status, "creating"),
      lt(billingProviderCustomers.updatedAt, stuckSince),
    ),
  );
  if (stuckCustomers > 0) {
    alerts.push({
      code: "customer_creating_stuck",
      message:
        "A billing provider customer has been creating for more than 15 minutes.",
      details: { count: stuckCustomers },
    });
  }

  const unreconciledSince = new Date(now.getTime() - UNRECONCILED_MS);
  const unreconciledSubscriptions = await db.$count(
    billingSubscriptions,
    and(
      inArray(billingSubscriptions.status, [
        "pending",
        "trialing",
        "active",
        "past_due",
        "cancelled",
      ]),
      or(
        isNull(billingSubscriptions.lastReconciledAt),
        lt(billingSubscriptions.lastReconciledAt, unreconciledSince),
      ),
    ),
  );
  if (unreconciledSubscriptions > 0) {
    alerts.push({
      code: "subscription_unreconciled",
      message: "A nonterminal subscription has not reconciled in six hours.",
      details: { count: unreconciledSubscriptions },
    });
  }

  const invalidCatalogs = await db.$count(
    billingCatalogRevisions,
    eq(billingCatalogRevisions.status, "invalid"),
  );
  if (invalidCatalogs > 0) {
    alerts.push({
      code: "catalog_invalid",
      message: "The billing catalog revision is invalid; checkout is frozen.",
      details: { count: invalidCatalogs },
    });
  }

  if (now.getTime() - lastHourlySuccessAt >= HOURLY_MISS_MS) {
    alerts.push({
      code: "hourly_job_missed",
      message: "The hourly billing reconciliation job has missed two scheduled runs.",
      details: { age_ms: now.getTime() - lastHourlySuccessAt },
    });
  }

  return alerts;
}

export async function evaluateBillingSloAlerts(
  now = new Date(),
): Promise<BillingAlert[]> {
  const alerts = await collectBillingSloAlerts(now);
  for (const alert of alerts) await pageBillingAlert(alert, now);
  return alerts;
}
