import { beforeEach, describe, expect, it, mock, vi } from "bun:test";

const authMocks = { getSession: vi.fn() };

mock.module("../auth/better-auth", () => ({
  auth: { api: { getSession: authMocks.getSession } },
}));

mock.module("../auth/middleware", () => ({
  requireAuth: (req: any, _res: any, next: () => void) => {
    req.authKind = req.headers["x-test-auth-kind"] ?? "session";
    req.userId = req.headers["x-test-user"] ?? "owner-1";
    next();
  },
}));

mock.module("../db/client", async () => {
  const { makeTestDb } = await import("../test/db.js");
  return { db: await makeTestDb() };
});

const { eq } = await import("drizzle-orm");
const { db } = await import("../db/client");
const {
  billingReconciliationJobs,
  billingSubscriptions,
  organizationAuditEvents,
  organizationMembers,
} = await import("../db/schema");
const { seedTeamAndContact, seedUser, truncateAll } = await import("../test/db");
const {
  activateFakeCatalog,
  billingClient,
  seedPaidSubscription,
  testBillingSession,
  useCloudFakeBillingEnv,
} = await import("../test/billing");
const { requestApp } = await import("../test/http");
type TestDb = import("../test/db").TestDb;
const { default: billingRoutes } = await import("./routes");

const tdb = db as unknown as TestDb;

const { app, browser, post, token } = billingClient(billingRoutes);

async function seed(options: { cancelAtPeriodEnd?: boolean } = {}) {
  const { account, organization } = await seedTeamAndContact(tdb, {
    account: { id: "owner-1" },
  });
  const paid = await seedPaidSubscription(tdb, {
    organizationId: organization.id,
    payerId: account.id,
    cancelAtPeriodEnd: options.cancelAtPeriodEnd,
  });
  return { account, organization, ...paid };
}

beforeEach(async () => {
  useCloudFakeBillingEnv();
  authMocks.getSession.mockReset();
  authMocks.getSession.mockImplementation(testBillingSession);
  await truncateAll(tdb);
  await activateFakeCatalog();
});

describe("cancel and resume at period end", () => {
  it("schedules cancellation, keeps paid access, and resumes", async () => {
    const { organization, subscription } = await seed();
    const publicId = organization.organizationId;

    const cancelled = await post(
      `/organizations/${publicId}/billing/cancel`,
      undefined,
      {
        "x-sendlit-billing-action-token": await token("cancellation", publicId),
      },
    );
    expect(cancelled.status).toBe(200);
    expect(cancelled.json<unknown>()).toEqual({
      accepted: true,
      subscriptionId: subscription.id,
    });

    let billing = (await requestApp(app, `/organizations/${publicId}/billing`)).json();
    expect(billing).toMatchObject({
      plan: "pro",
      paymentStatus: "cancel_at_period_end",
      cancelAtPeriodEnd: true,
      paidThroughAt: subscription.paidThroughAt!.toISOString(),
    });

    const resumed = await post(`/organizations/${publicId}/billing/resume`, undefined, {
      "x-sendlit-billing-action-token": await token("cancellation", publicId),
    });
    expect(resumed.status).toBe(200);
    billing = (await requestApp(app, `/organizations/${publicId}/billing`)).json();
    expect(billing).toMatchObject({
      plan: "pro",
      paymentStatus: "active",
      cancelAtPeriodEnd: false,
    });
    // Engine audits carry only the subscription ID; they still land in the
    // organization's audit log.
    const actions = (
      await tdb
        .select({ action: organizationAuditEvents.action })
        .from(organizationAuditEvents)
        .where(eq(organizationAuditEvents.organizationId, organization.id))
    ).map((row) => row.action);
    expect(actions).toEqual(expect.arrayContaining(["cancellation", "resumption"]));
  });

  it("asks the caller to retry a resume while the cancellation is being sent", async () => {
    const { organization, subscription } = await seed({ cancelAtPeriodEnd: true });
    await tdb.insert(billingReconciliationJobs).values({
      provider: "fake",
      subscriptionId: subscription.id,
      operation: "cancellation",
      status: "processing",
      workerId: "other-worker",
      lockedAt: new Date(),
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });
    const publicId = organization.organizationId;
    const response = await post(
      `/organizations/${publicId}/billing/resume`,
      undefined,
      {
        "x-sendlit-billing-action-token": await token("cancellation", publicId),
      },
    );
    expect(response.status).toBe(409);
    expect(response.json<unknown>()).toEqual({
      error: "operation_conflicted",
      retryable: true,
    });
    const [row] = await tdb
      .select({ cancelAtPeriodEnd: billingSubscriptions.cancelAtPeriodEnd })
      .from(billingSubscriptions)
      .where(eq(billingSubscriptions.id, subscription.id));
    expect(row?.cancelAtPeriodEnd).toBe(true);
  });

  it("answers billing_subscription_required without a paid subscription", async () => {
    const { organization } = await seedTeamAndContact(tdb, {
      account: { id: "owner-1" },
    });
    const publicId = organization.organizationId;
    const response = await post(
      `/organizations/${publicId}/billing/cancel`,
      undefined,
      {
        "x-sendlit-billing-action-token": await token("cancellation", publicId),
      },
    );
    expect(response.status).toBe(402);
    expect(response.json<unknown>()).toEqual({
      error: "billing_subscription_required",
    });
  });
});

describe("cancel and resume security boundaries", () => {
  it("rejects a mutation without a CSRF token", async () => {
    const { organization } = await seed();
    const noCsrf = await requestApp(
      app,
      `/organizations/${organization.organizationId}/billing/resume`,
      { method: "POST", headers: { origin: browser.origin } },
    );
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.json<unknown>()).toEqual({ error: "csrf_token_invalid" });
  });

  it("requires a human session and a token", async () => {
    const { organization } = await seed();
    const path = `/organizations/${organization.organizationId}/billing/cancel`;
    // Bearer/OAuth callers never pass the browser-origin boundary.
    const oauth = await post(path, undefined, { "x-test-auth-kind": "oauth" });
    expect(oauth.status).toBe(403);
    expect(oauth.json<unknown>()).toEqual({ error: "csrf_origin_invalid" });
    const missing = await post(path);
    expect(missing.status).toBe(401);
    expect(missing.json<unknown>()).toEqual({ error: "billing_action_token_required" });
  });

  it("rejects a token issued for another action, and a non-owner", async () => {
    const { organization } = await seed();
    const publicId = organization.organizationId;
    const wrongAction = await post(
      `/organizations/${publicId}/billing/cancel`,
      undefined,
      {
        "x-sendlit-billing-action-token": await token("portal", publicId),
      },
    );
    expect(wrongAction.status).toBe(403);
    expect(wrongAction.json<unknown>()).toEqual({ error: "billing_owner_required" });

    await seedUser(tdb, { id: "admin-1" });
    await tdb
      .insert(organizationMembers)
      .values({ organizationId: organization.id, userId: "admin-1", role: "admin" });
    const asAdmin = await post(`/organizations/${publicId}/billing/cancel`, undefined, {
      "x-test-user": "admin-1",
      "x-sendlit-billing-action-token": "not-a-real-token",
    });
    expect(asAdmin.status).toBe(403);
    expect(asAdmin.json<unknown>()).toEqual({ error: "billing_owner_required" });
    const adminToken = await post(
      "/billing/action-token",
      { action: "cancellation", target: publicId },
      { "x-test-user": "admin-1" },
    );
    expect(adminToken.status).toBe(403);
  });
});
