import { beforeEach, describe, expect, it, mock, vi } from "bun:test";
import express from "express";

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

const { db } = await import("../db/client");
const { organizationMembers, user } = await import("../db/schema");
const { seedTeamAndContact, truncateAll } = await import("../test/db");
const {
  activateFakeCatalog,
  fakeProvider,
  seedPaidSubscription,
  useCloudFakeBillingEnv,
} = await import("../test/billing");
const { requestApp } = await import("../test/http");
const { getBillingEngine } = await import("./engine");
type TestDb = import("../test/db").TestDb;
const { default: billingRoutes } = await import("./routes");

const tdb = db as unknown as TestDb;

function app() {
  const server = express();
  server.use(express.json());
  server.use(billingRoutes);
  return server;
}

const browser = {
  origin: "http://localhost:3000",
  cookie: "sendlit_csrf=csrf-value",
  "x-sendlit-csrf": "csrf-value",
  "content-type": "application/json",
};

async function seed() {
  const { account, organization } = await seedTeamAndContact(tdb, {
    account: { id: "owner-1" },
  });
  const paid = await seedPaidSubscription(tdb, {
    organizationId: organization.id,
    payerId: account.id,
  });
  return { account, organization, publicId: organization.organizationId, ...paid };
}

async function token(target: string) {
  const response = await requestApp(app(), "/billing/action-token", {
    method: "POST",
    headers: browser,
    body: JSON.stringify({ action: "plan_change", target }),
  });
  if (response.status !== 201)
    throw new Error(`token ${response.status} ${response.body}`);
  return response.json<{ token: string }>().token;
}

function post(path: string, body?: unknown, headers: Record<string, string> = {}) {
  return requestApp(app(), path, {
    method: "POST",
    headers: { ...browser, ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function preview(publicId: string, body: Record<string, unknown> = {}) {
  return post(`/organizations/${publicId}/billing/plan-change/preview`, {
    plan: "business",
    interval: "month",
    catalogRevision: 1,
    ...body,
  });
}

async function change(publicId: string, body: Record<string, unknown> = {}) {
  return post(
    `/organizations/${publicId}/billing/plan-change`,
    { plan: "business", interval: "month", catalogRevision: 1, ...body },
    { "x-sendlit-billing-action-token": await token(publicId) },
  );
}

async function billing(publicId: string) {
  return (await requestApp(app(), `/organizations/${publicId}/billing`)).json<any>();
}

beforeEach(async () => {
  useCloudFakeBillingEnv();
  authMocks.getSession.mockReset();
  authMocks.getSession.mockImplementation(
    async ({ headers }: { headers: Headers }) => ({
      user: { id: headers.get("x-test-user") ?? "owner-1" },
      session: { id: "session-1", createdAt: new Date(), updatedAt: new Date() },
    }),
  );
  await truncateAll(tdb);
  await activateFakeCatalog();
  const fake = await fakeProvider();
  fake.controls = {};
});

describe("plan change preview", () => {
  it("prices the change without making it", async () => {
    const { publicId } = await seed();
    const response = await preview(publicId);
    expect(response.status).toBe(200);
    expect(response.json<unknown>()).toEqual({
      targetPlan: "business",
      targetInterval: "month",
      effectiveAt: "immediately",
      currency: "USD",
      amountDueNowMinor: 19900 - 4900,
      taxDueNowMinor: null,
      recurringAmountMinor: 19900,
      nextBillingAt: expect.any(String),
      currentDiscounts: [],
      newDiscounts: [],
      discountsRemoved: false,
    });
    expect((await billing(publicId)).plan).toBe("pro");
    expect((await billing(publicId)).pendingPlanChange).toBeNull();
  });

  it("warns when the current discount won't carry over, and applies a code", async () => {
    const { publicId, subscription } = await seed();
    const fake = await fakeProvider();
    fake.seedDiscount("PROCOMP", { amount: 10_000, restrictedTo: ["pdt_pro_month"] });
    fake.seedDiscount("COMP100", { amount: 10_000 });
    fake.setSubscriptionDiscounts(subscription.providerSubscriptionId, ["PROCOMP"]);

    const lost = (await preview(publicId)).json<any>();
    expect(lost).toMatchObject({
      amountDueNowMinor: 19900,
      discountsRemoved: true,
      newDiscounts: [],
    });
    expect(lost.currentDiscounts.map((row: { code: string }) => row.code)).toEqual([
      "PROCOMP",
    ]);

    const kept = (await preview(publicId, { discountCodes: ["COMP100"] })).json<any>();
    expect(kept).toMatchObject({ amountDueNowMinor: 0, recurringAmountMinor: 0 });
    expect(kept.newDiscounts).toEqual([
      { code: "COMP100", type: "percentage", amount: 10_000, cyclesRemaining: null },
    ]);
  });

  it("rejects a code the provider doesn't know", async () => {
    const { publicId } = await seed();
    const response = await preview(publicId, { discountCodes: ["NOPE"] });
    expect(response.status).toBe(400);
    expect(response.json<unknown>()).toEqual({ error: "billing_discount_invalid" });
  });

  it("is for the owner only", async () => {
    const { organization, publicId } = await seed();
    await tdb.insert(user).values({
      id: "member-1",
      name: "Member",
      email: "member@example.com",
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await tdb.insert(organizationMembers).values({
      organizationId: organization.id,
      userId: "member-1",
      role: "admin",
    });
    const response = await post(
      `/organizations/${publicId}/billing/plan-change/preview`,
      { plan: "business", interval: "month", catalogRevision: 1 },
      { "x-test-user": "member-1" },
    );
    expect(response.status).toBe(403);
    expect(response.json<unknown>()).toEqual({ error: "billing_owner_required" });
  });
});

describe("plan change with the previewed amount", () => {
  it("refuses when the price moved since the preview", async () => {
    const { publicId } = await seed();
    const response = await change(publicId, { expectedAmountDueMinor: 1 });
    expect(response.status).toBe(409);
    expect(response.json<any>()).toMatchObject({
      error: "billing_plan_change_quote_changed",
      quote: { amountDueNowMinor: 15000, discountsRemoved: false },
    });
    expect((await billing(publicId)).pendingPlanChange).toBeNull();
  });

  it("changes the plan with the previewed amount and a discount code", async () => {
    const { publicId, subscription } = await seed();
    const fake = await fakeProvider();
    fake.seedDiscount("COMP100", { amount: 10_000 });
    const quote = (await preview(publicId, { discountCodes: ["COMP100"] })).json<any>();
    const response = await change(publicId, {
      discountCodes: ["COMP100"],
      expectedAmountDueMinor: quote.amountDueNowMinor,
    });
    expect([200, 202]).toContain(response.status);
    expect(response.json<any>()).toMatchObject({ failureReason: null });
    expect(fake.subscriptionDiscountCodes(subscription.providerSubscriptionId)).toEqual(
      ["COMP100"],
    );
    expect((await billing(publicId)).plan).toBe("business");
  });
});

describe("plan change payments and cancelling", () => {
  it("shows a failed payment and lets the owner try again", async () => {
    const { publicId, organization } = await seed();
    const fake = await fakeProvider();
    fake.controls.planChangePayment = "pending";
    const started = await change(publicId);
    expect(started.status).toBe(202);
    const pending = started.json<any>();
    expect(pending.status).toBe("pending");

    let state = await billing(publicId);
    expect(state.plan).toBe("pro");
    expect(state.pendingPlanChange).toMatchObject({ changeId: pending.changeId });

    // Its payment is still being collected: it can't be cancelled.
    const early = await post(
      `/organizations/${publicId}/billing/plan-change/cancel`,
      undefined,
      {
        "x-sendlit-billing-action-token": await token(publicId),
      },
    );
    expect(early.status).toBe(409);
    expect(early.json<unknown>()).toEqual({
      error: "billing_plan_change_payment_in_progress",
    });

    const [attempt] = await getBillingEngine().store.listStuckPlanChanges(
      new Date(Date.now() + 2 * 60 * 60 * 1000),
      10,
    );
    fake.settlePlanChangePayment(attempt!.providerPaymentId!, "failed");
    await getBillingEngine().settlePlanChange(organization.id);

    state = await billing(publicId);
    expect(state.plan).toBe("pro");
    expect(state.pendingPlanChange).toBeNull();
    expect(state.failedPlanChange).toMatchObject({
      changeId: pending.changeId,
      targetPlan: "business",
      targetInterval: "month",
    });
    const read = await requestApp(
      app(),
      `/organizations/${publicId}/billing/plan-changes/${pending.changeId}`,
    );
    expect(read.json<any>()).toMatchObject({
      status: "failed",
      failureReason: "payment_failed",
    });

    // Nothing blocks a new attempt, and it clears the notice.
    fake.controls.planChangePayment = "succeeded";
    expect([200, 202]).toContain((await change(publicId)).status);
    state = await billing(publicId);
    expect(state.failedPlanChange).toBeNull();
    expect(state.plan).toBe("business");
  });

  it("cancels a downgrade scheduled for the next billing date", async () => {
    const { publicId, subscription } = await seed();
    const fake = await fakeProvider();
    const scheduled = await change(publicId, { plan: "starter" });
    expect(scheduled.json<any>()).toMatchObject({
      status: "pending",
      effectiveAt: "next_billing_date",
    });
    expect(fake.scheduledPlanChange(subscription.providerSubscriptionId)).toBe(
      "pdt_starter_month",
    );
    const cancelled = await post(
      `/organizations/${publicId}/billing/plan-change/cancel`,
      undefined,
      { "x-sendlit-billing-action-token": await token(publicId) },
    );
    expect(cancelled.status).toBe(200);
    expect(cancelled.json<any>()).toMatchObject({
      status: "failed",
      failureReason: "cancelled",
    });
    expect(fake.scheduledPlanChange(subscription.providerSubscriptionId)).toBeNull();
    const state = await billing(publicId);
    expect(state.pendingPlanChange).toBeNull();
    // A cancelled change is not a failed payment.
    expect(state.failedPlanChange).toBeNull();
  });

  it("needs an action token to cancel", async () => {
    const { publicId } = await seed();
    const response = await post(
      `/organizations/${publicId}/billing/plan-change/cancel`,
    );
    expect(response.status).not.toBe(200);
  });
});
