import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test";
import type { ReputationConfig } from "./reputation-config";

mock.module("../db/client", async () => {
  const { makeTestDb } = await import("../test/db");
  return { db: await makeTestDb() };
});

const { eq } = await import("drizzle-orm");
const { db } = await import("../db/client");
const { espConfigs, outboundMessages, teamSendingControls } = await import(
  "../db/schema"
);
const { seedTeamAndContact, truncateAll } = await import("../test/db");
const {
  activateFakeCatalog,
  clearCloudFakeBillingEnv,
  seedPaidSubscription,
  useCloudFakeBillingEnv,
} = await import("../test/billing");
const { evaluateTeamReputation, releaseTeamSendingControl } = await import(
  "./reputation"
);
const { reputationDecision } = await import("./reputation-policy");
type TestDb = import("../test/db").TestDb;

const tdb = db as unknown as TestDb;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const config: ReputationConfig = {
  minimumAccepted: 500,
  bounceWarnBps: 200,
  complaintWarnBps: 5,
  bouncePauseBps: 500,
  complaintPauseBps: 10,
  complaintStopBps: 30,
  complaintStopAbsolute: 10,
  transactionalDailyLimit: 100,
  minimumHoldHours: 72,
  recoveryCleanDays: 7,
};

describe("fair-use reputation decisions", () => {
  it("does not percentage-pause statistically small samples", () => {
    expect(
      reputationDecision({ accepted: 20, bounced: 3, complained: 0 }, config, false),
    ).toEqual({ status: "normal", reason: "reputation_clean" });
  });

  it("stops an absolute complaint burst even below the rate sample floor", () => {
    expect(
      reputationDecision({ accepted: 20, bounced: 0, complained: 10 }, config, false),
    ).toEqual({ status: "all_paused", reason: "complaint_stop" });
  });

  it("applies percentage thresholds once enough mail was accepted", () => {
    expect(
      reputationDecision({ accepted: 500, bounced: 25, complained: 0 }, config, true),
    ).toEqual({ status: "marketing_paused", reason: "reputation_pause" });
  });
});

describe("team reputation evaluation", () => {
  beforeEach(async () => {
    useCloudFakeBillingEnv();
    await truncateAll(tdb);
    await activateFakeCatalog();
  });
  afterAll(clearCloudFakeBillingEnv);

  async function paidTeam() {
    const { organization, team, account } = await seedTeamAndContact(tdb);
    await seedPaidSubscription(tdb, {
      organizationId: organization.id,
      payerId: account.id,
      paidThroughAt: new Date(Date.now() + 60 * DAY),
    });
    const [esp] = await tdb
      .select()
      .from(espConfigs)
      .where(eq(espConfigs.teamId, team.id));
    const sent = (
      count: number,
      acceptedAt: Date,
      fields: Partial<typeof outboundMessages.$inferInsert> = {},
    ) =>
      tdb.insert(outboundMessages).values(
        Array.from({ length: count }, () => ({
          teamId: team.id,
          deliverySourceType: "team",
          espConfigId: esp!.id,
          sourceType: "transactional",
          recipientEmail: "a@example.com",
          normalizedRecipient: "a@example.com",
          deliveryStatus: "accepted",
          acceptedAt,
          ...fields,
        })),
      );
    const control = async () =>
      (
        await tdb
          .select()
          .from(teamSendingControls)
          .where(eq(teamSendingControls.teamId, team.id))
      )[0];
    return { team, account, sent, control };
  }

  const complained = (complainedAt: Date) => ({
    feedbackStatus: "complained",
    complainedAt,
  });

  it("keeps an operator release until new complaints come in", async () => {
    const { team, account, sent, control } = await paidTeam();
    const yesterday = new Date(Date.now() - DAY);
    await sent(600, yesterday);
    await sent(10, yesterday, complained(yesterday));
    await evaluateTeamReputation(team.id);
    expect((await control())?.status).toBe("all_paused");

    await releaseTeamSendingControl(team.id, account.id, "list reviewed");
    const later = new Date(Date.now() + HOUR);
    await evaluateTeamReputation(team.id, later);
    expect((await control())?.status).toBe("warned");

    // Late complaints about mail from before the release are new evidence.
    await sent(4, yesterday, complained(later));
    await sent(5, later, complained(later));
    await evaluateTeamReputation(team.id, new Date(later.getTime() + HOUR));
    expect((await control())?.status).toBe("warned");
    await sent(1, later, complained(later));
    await evaluateTeamReputation(team.id, new Date(later.getTime() + HOUR));
    expect((await control())?.status).toBe("all_paused");
  });

  it("pauses again on a bad bounce rate after the release", async () => {
    const { team, account, sent, control } = await paidTeam();
    await tdb
      .insert(teamSendingControls)
      .values({ teamId: team.id, status: "all_paused" });
    await releaseTeamSendingControl(team.id, account.id, "list reviewed");
    const later = new Date(Date.now() + HOUR);
    // Clean mail from before the release doesn't dilute the new rate.
    await sent(2_000, new Date(Date.now() - DAY));
    await sent(475, later);
    await sent(25, later, { deliveryStatus: "bounced", bouncedAt: later });

    await evaluateTeamReputation(team.id, new Date(later.getTime() + HOUR));

    expect((await control())?.status).toBe("marketing_paused");
  });

  it.each(["marketing_paused", "warned"])(
    "lets a %s team with little volume recover after seven clean days",
    async (status) => {
      const { team, control } = await paidTeam();
      const start = Date.now();
      await tdb.insert(teamSendingControls).values({
        teamId: team.id,
        status,
        evaluatedAt: new Date(start),
        minimumHoldUntil: new Date(start + 72 * HOUR),
      });

      for (let day = 1; day <= 6; day++) {
        await evaluateTeamReputation(team.id, new Date(start + day * DAY));
      }
      expect(await control()).toMatchObject({ status, cleanEvaluationDays: 6 });
      await evaluateTeamReputation(team.id, new Date(start + 7 * DAY));
      expect((await control())?.status).toBe("normal");
    },
  );

  it("creates no control for a small team without problems", async () => {
    const { team, sent, control } = await paidTeam();
    await sent(20, new Date(Date.now() - DAY));
    await evaluateTeamReputation(team.id);
    expect(await control()).toBeUndefined();
  });
});
